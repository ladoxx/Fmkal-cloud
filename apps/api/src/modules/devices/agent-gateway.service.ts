import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { createPublicKey, randomBytes, verify, type KeyObject } from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import type { Duplex } from 'stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { DeviceStatus, type DeviceAllowedRootDto } from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';

const AGENT_WS_PATH = '/agent-ws';
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 15_000;
const MAX_SNAPSHOT_ENTRIES = 10_000;
const ED25519_SPKI_DER_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

interface AgentMessageBase {
  type: string;
}

interface AuthResponseMessage extends AgentMessageBase {
  type: 'auth.response';
  deviceId?: unknown;
  signature?: unknown;
  agentVersion?: unknown;
  os?: unknown;
  arch?: unknown;
}

interface HeartbeatMessage extends AgentMessageBase {
  type: 'heartbeat';
  totalBytes?: unknown;
  freeBytes?: unknown;
}

interface IndexSnapshotEntryInput {
  relativePath?: unknown;
  name?: unknown;
  isDir?: unknown;
  sizeBytes?: unknown;
  mtimeMs?: unknown;
  sha256?: unknown;
}

interface IndexSnapshotMessage extends AgentMessageBase {
  type: 'index.snapshot';
  rootId?: unknown;
  entries?: unknown;
}

interface NormalizedFileEntry {
  relativePath: string;
  name: string;
  isDir: boolean;
  sizeBytes: bigint;
  mtimeMs: bigint;
  sha256: string | null;
}

interface ConnectionContext {
  nonce: string;
  authenticatedDeviceId: string | null;
  authInFlight: boolean;
  authTimer: NodeJS.Timeout | null;
}

@Injectable()
export class AgentGatewayService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AgentGatewayService.name);
  private readonly liveConnections = new Map<string, WebSocket>();
  private readonly pendingAuthTimers = new Set<NodeJS.Timeout>();
  private wss: WebSocketServer | null = null;
  private httpServer: HttpServer | null = null;
  private upgradeHandler:
    | ((req: IncomingMessage, socket: Duplex, head: Buffer) => void)
    | null = null;

  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly prisma: PrismaService,
  ) {}

  onApplicationBootstrap(): void {
    const httpAdapter = this.httpAdapterHost?.httpAdapter;
    if (!httpAdapter) {
      this.logger.warn('HttpAdapter not available; Agent WS gateway disabled');
      return;
    }

    const server = httpAdapter.getHttpServer() as HttpServer | undefined;
    if (!server) {
      this.logger.warn('HTTP server not available; Agent WS gateway disabled');
      return;
    }

    this.httpServer = server;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: MAX_PAYLOAD_BYTES,
    });

    this.wss.on('connection', (socket: WebSocket) => {
      this.handleConnection(socket);
    });

    this.upgradeHandler = (
      req: IncomingMessage,
      socket: Duplex,
      head: Buffer,
    ) => {
      let pathname = '';
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        return;
      }

      if (pathname !== AGENT_WS_PATH) {
        return;
      }

      this.wss?.handleUpgrade(req, socket, head, (ws) => {
        this.wss?.emit('connection', ws, req);
      });
    };

    this.httpServer.on('upgrade', this.upgradeHandler);
    this.logger.log(`Agent WebSocket gateway attached on ${AGENT_WS_PATH}`);
  }

  onModuleDestroy(): void {
    if (this.httpServer && this.upgradeHandler) {
      this.httpServer.off('upgrade', this.upgradeHandler);
    }

    for (const timer of this.pendingAuthTimers) {
      clearTimeout(timer);
    }
    this.pendingAuthTimers.clear();

    for (const [, socket] of this.liveConnections) {
      try {
        socket.close(1001, 'SERVER_SHUTDOWN');
      } catch {
        // Ignore close errors during shutdown
      }
    }
    this.liveConnections.clear();

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }

  disconnectDevice(deviceId: string, reason = 'REVOKED'): void {
    const socket = this.liveConnections.get(deviceId);
    if (!socket) {
      return;
    }
    this.liveConnections.delete(deviceId);
    try {
      socket.close(4003, reason);
    } catch {
      // Ignore close errors
    }
  }

  async pushAllowedRoots(deviceId: string): Promise<void> {
    const socket = this.liveConnections.get(deviceId);
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      const roots = await this.prisma.deviceAllowedRoot.findMany({
        where: { deviceId },
        orderBy: { createdAt: 'asc' },
      });

      this.sendJson(socket, {
        type: 'roots.updated',
        allowedRoots: roots.map((root) => this.serializeAllowedRoot(root)),
      });
    } catch (error) {
      this.logger.warn(
        `Failed to push allowedRoots to device ${deviceId}: ${String(error)}`,
      );
    }
  }

  isDeviceConnected(deviceId: string): boolean {
    const socket = this.liveConnections.get(deviceId);
    return Boolean(socket && socket.readyState === WebSocket.OPEN);
  }

  private handleConnection(socket: WebSocket): void {
    const nonce = randomBytes(32).toString('hex');
    const ctx: ConnectionContext = {
      nonce,
      authenticatedDeviceId: null,
      authInFlight: false,
      authTimer: null,
    };

    const timer = setTimeout(() => {
      this.pendingAuthTimers.delete(timer);
      if (!ctx.authenticatedDeviceId) {
        this.closeSocket(socket, 4001, 'AUTH_TIMEOUT');
      }
    }, AUTH_TIMEOUT_MS);
    ctx.authTimer = timer;
    this.pendingAuthTimers.add(timer);

    this.sendJson(socket, {
      type: 'auth.challenge',
      nonce,
      serverTime: new Date().toISOString(),
    });

    socket.on('message', (raw: RawData) => {
      void this.handleMessage(socket, ctx, raw);
    });

    socket.on('close', () => {
      this.clearAuthTimer(ctx);
      if (
        ctx.authenticatedDeviceId &&
        this.liveConnections.get(ctx.authenticatedDeviceId) === socket
      ) {
        const deviceId = ctx.authenticatedDeviceId;
        this.liveConnections.delete(deviceId);
        void this.markDeviceOfflineIfOnline(deviceId);
      }
    });

    socket.on('error', (err) => {
      this.logger.debug(`Agent WS socket error: ${err.message}`);
    });
  }

  private async handleMessage(
    socket: WebSocket,
    ctx: ConnectionContext,
    raw: RawData,
  ): Promise<void> {
    let parsed: unknown;
    try {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : Array.isArray(raw)
              ? Buffer.concat(raw).toString('utf8')
              : Buffer.from(raw).toString('utf8');
      parsed = JSON.parse(text);
    } catch {
      this.sendJson(socket, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'Malformed JSON payload',
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.sendJson(socket, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Message must be a JSON object',
      });
      return;
    }

    const msg = parsed as Record<string, unknown>;
    const type = typeof msg.type === 'string' ? msg.type : '';

    if (type === 'auth.response') {
      await this.handleAuthResponse(
        socket,
        ctx,
        msg as unknown as AuthResponseMessage,
      );
      return;
    }

    if (!ctx.authenticatedDeviceId) {
      this.closeSocket(socket, 4001, 'UNAUTHENTICATED');
      return;
    }

    switch (type) {
      case 'heartbeat':
        await this.handleHeartbeat(
          socket,
          ctx.authenticatedDeviceId,
          msg as unknown as HeartbeatMessage,
        );
        break;
      case 'index.snapshot':
        await this.handleIndexSnapshot(
          socket,
          ctx.authenticatedDeviceId,
          msg as unknown as IndexSnapshotMessage,
        );
        break;
      default:
        this.sendJson(socket, {
          type: 'error',
          code: 'UNKNOWN_MESSAGE_TYPE',
          message: `Unsupported message type: ${type}`,
        });
        break;
    }
  }

  private async handleAuthResponse(
    socket: WebSocket,
    ctx: ConnectionContext,
    msg: AuthResponseMessage,
  ): Promise<void> {
    if (ctx.authenticatedDeviceId || ctx.authInFlight) {
      return;
    }
    ctx.authInFlight = true;

    try {
      const deviceId =
        typeof msg.deviceId === 'string' ? msg.deviceId.trim() : '';
      const signature =
        typeof msg.signature === 'string' ? msg.signature.trim() : '';

      if (!deviceId || !signature) {
        this.closeSocket(socket, 4001, 'INVALID_AUTH_PAYLOAD');
        return;
      }

      const device = await this.prisma.storageDevice.findUnique({
        where: { id: deviceId },
        include: {
          allowedRoots: {
            orderBy: { createdAt: 'asc' },
          },
        },
      });

      if (!device) {
        this.closeSocket(socket, 4001, 'DEVICE_NOT_FOUND');
        return;
      }

      if (device.status === DeviceStatus.REVOKED || device.revokedAt !== null) {
        this.closeSocket(socket, 4003, 'DEVICE_REVOKED');
        return;
      }

      const isValid = this.verifyEd25519Signature(
        device.publicKey,
        `${deviceId}:${ctx.nonce}`,
        signature,
      );

      if (!isValid) {
        this.closeSocket(socket, 4001, 'INVALID_SIGNATURE');
        return;
      }

      this.clearAuthTimer(ctx);

      if (socket.readyState !== WebSocket.OPEN) {
        return;
      }

      const agentVersion =
        typeof msg.agentVersion === 'string' && msg.agentVersion.trim()
          ? msg.agentVersion.trim().slice(0, 64)
          : undefined;
      const os =
        typeof msg.os === 'string' && msg.os.trim()
          ? msg.os.trim().slice(0, 64)
          : undefined;
      const arch =
        typeof msg.arch === 'string' && msg.arch.trim()
          ? msg.arch.trim().slice(0, 64)
          : undefined;

      // Atomic guard: never overwrite a concurrent REVOKED transition back to ONLINE
      const updated = await this.prisma.storageDevice.updateMany({
        where: {
          id: device.id,
          status: { not: DeviceStatus.REVOKED },
          revokedAt: null,
        },
        data: {
          status: DeviceStatus.ONLINE,
          lastSeenAt: new Date(),
          ...(agentVersion !== undefined ? { agentVersion } : {}),
          ...(os !== undefined ? { os } : {}),
          ...(arch !== undefined ? { arch } : {}),
        },
      });

      if (updated.count === 0) {
        this.closeSocket(socket, 4003, 'DEVICE_REVOKED');
        return;
      }

      if (socket.readyState !== WebSocket.OPEN) {
        void this.markDeviceOfflineIfOnline(device.id);
        return;
      }

      const previousSocket = this.liveConnections.get(device.id);
      if (previousSocket && previousSocket !== socket) {
        this.closeSocket(previousSocket, 4000, 'REPLACED_BY_NEW_CONNECTION');
      }

      this.liveConnections.set(device.id, socket);
      ctx.authenticatedDeviceId = device.id;

      this.sendJson(socket, {
        type: 'auth.ok',
        deviceId: device.id,
        allowedRoots: device.allowedRoots.map((root) =>
          this.serializeAllowedRoot(root),
        ),
      });

      this.logger.log(`Agent authenticated for device ${device.id}`);
    } finally {
      ctx.authInFlight = false;
    }
  }

  private async handleHeartbeat(
    socket: WebSocket,
    deviceId: string,
    msg: HeartbeatMessage,
  ): Promise<void> {
    const totalBytes = this.parseNonNegativeBigInt(msg.totalBytes);
    const freeBytes = this.parseNonNegativeBigInt(msg.freeBytes);

    if (
      (msg.totalBytes !== undefined &&
        msg.totalBytes !== null &&
        totalBytes === null) ||
      (msg.freeBytes !== undefined &&
        msg.freeBytes !== null &&
        freeBytes === null)
    ) {
      this.sendJson(socket, {
        type: 'error',
        code: 'INVALID_HEARTBEAT',
        message: 'totalBytes and freeBytes must be non-negative integers',
      });
      return;
    }

    await this.prisma.storageDevice.updateMany({
      where: {
        id: deviceId,
        status: { not: DeviceStatus.REVOKED },
      },
      data: {
        lastSeenAt: new Date(),
        ...(totalBytes !== null ? { totalBytes } : {}),
        ...(freeBytes !== null ? { freeBytes } : {}),
      },
    });

    this.sendJson(socket, {
      type: 'heartbeat.ack',
      serverTime: new Date().toISOString(),
    });
  }

  private async handleIndexSnapshot(
    socket: WebSocket,
    deviceId: string,
    msg: IndexSnapshotMessage,
  ): Promise<void> {
    const rootId = typeof msg.rootId === 'string' ? msg.rootId.trim() : '';
    if (!rootId || !Array.isArray(msg.entries)) {
      this.sendJson(socket, {
        type: 'error',
        code: 'INVALID_SNAPSHOT',
        message: 'rootId and entries array are required',
      });
      return;
    }

    const root = await this.prisma.deviceAllowedRoot.findFirst({
      where: {
        id: rootId,
        deviceId,
        isActive: true,
      },
      select: { id: true },
    });

    if (!root) {
      this.sendJson(socket, {
        type: 'error',
        code: 'INVALID_ROOT',
        message: 'Allowed root not found or inactive',
      });
      return;
    }

    const cappedEntries = msg.entries.slice(
      0,
      MAX_SNAPSHOT_ENTRIES,
    ) as IndexSnapshotEntryInput[];
    const normalizedMap = new Map<string, NormalizedFileEntry>();

    for (const entry of cappedEntries) {
      const normalized = this.normalizeSnapshotEntry(entry);
      if (normalized) {
        normalizedMap.set(normalized.relativePath, normalized);
      }
    }

    const normalizedEntries = Array.from(normalizedMap.values());
    const relativePaths = normalizedEntries.map((entry) => entry.relativePath);

    await this.prisma.$transaction(
      async (tx) => {
        await tx.deviceFileEntry.deleteMany({
          where: {
            rootId: root.id,
            ...(relativePaths.length > 0
              ? { relativePath: { notIn: relativePaths } }
              : {}),
          },
        });

        if (normalizedEntries.length === 0) {
          return;
        }

        const existingRows = await tx.deviceFileEntry.findMany({
          where: { rootId: root.id },
          select: {
            relativePath: true,
            name: true,
            isDir: true,
            sizeBytes: true,
            mtimeMs: true,
            sha256: true,
          },
        });

        const existingMap = new Map(
          existingRows.map((row) => [row.relativePath, row]),
        );

        const toCreate: Array<{
          deviceId: string;
          rootId: string;
          relativePath: string;
          name: string;
          isDir: boolean;
          sizeBytes: bigint;
          mtimeMs: bigint;
          sha256: string | null;
        }> = [];
        const toUpdate: NormalizedFileEntry[] = [];

        for (const entry of normalizedEntries) {
          const existing = existingMap.get(entry.relativePath);
          if (!existing) {
            toCreate.push({
              deviceId,
              rootId: root.id,
              relativePath: entry.relativePath,
              name: entry.name,
              isDir: entry.isDir,
              sizeBytes: entry.sizeBytes,
              mtimeMs: entry.mtimeMs,
              sha256: entry.sha256,
            });
          } else if (
            existing.name !== entry.name ||
            existing.isDir !== entry.isDir ||
            existing.sizeBytes !== entry.sizeBytes ||
            existing.mtimeMs !== entry.mtimeMs ||
            existing.sha256 !== entry.sha256
          ) {
            toUpdate.push(entry);
          }
        }

        const createChunkSize = 1000;
        for (let i = 0; i < toCreate.length; i += createChunkSize) {
          await tx.deviceFileEntry.createMany({
            data: toCreate.slice(i, i + createChunkSize),
            skipDuplicates: true,
          });
        }

        const updateChunkSize = 50;
        for (let i = 0; i < toUpdate.length; i += updateChunkSize) {
          const chunk = toUpdate.slice(i, i + updateChunkSize);
          await Promise.all(
            chunk.map((entry) =>
              tx.deviceFileEntry.update({
                where: {
                  rootId_relativePath: {
                    rootId: root.id,
                    relativePath: entry.relativePath,
                  },
                },
                data: {
                  name: entry.name,
                  isDir: entry.isDir,
                  sizeBytes: entry.sizeBytes,
                  mtimeMs: entry.mtimeMs,
                  sha256: entry.sha256,
                },
              }),
            ),
          );
        }
      },
      { timeout: 30_000 },
    );

    this.sendJson(socket, {
      type: 'index.ack',
      rootId: root.id,
      indexedCount: normalizedEntries.length,
    });
  }

  private normalizeSnapshotEntry(
    raw: IndexSnapshotEntryInput,
  ): NormalizedFileEntry | null {
    if (!raw || typeof raw !== 'object') {
      return null;
    }

    if (typeof raw.relativePath !== 'string') {
      return null;
    }

    const sanitizedPath = this.sanitizeRelativePath(raw.relativePath);
    if (!sanitizedPath) {
      return null;
    }

    const segments = sanitizedPath.split('/');
    const fallbackName = segments[segments.length - 1] ?? '';
    const rawName =
      typeof raw.name === 'string' ? raw.name.trim() : fallbackName;
    if (!rawName || /[\x00-\x1f\x7f]/.test(rawName)) {
      return null;
    }

    const isDir = Boolean(raw.isDir);
    const sizeBytes = this.parseNonNegativeBigInt(raw.sizeBytes) ?? 0n;
    const mtimeMs = this.parseNonNegativeBigInt(raw.mtimeMs) ?? 0n;
    const sha256 =
      typeof raw.sha256 === 'string' && raw.sha256.trim()
        ? raw.sha256.trim().slice(0, 128)
        : null;

    return {
      relativePath: sanitizedPath,
      name: rawName.slice(0, 512),
      isDir,
      sizeBytes,
      mtimeMs,
      sha256,
    };
  }

  private sanitizeRelativePath(rawPath: string): string | null {
    if (/[\x00-\x1f\x7f]/.test(rawPath)) {
      return null;
    }

    const normalized = rawPath
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+/g, '/')
      .replace(/^\/+|\/+$/g, '');

    if (!normalized) {
      return null;
    }

    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      return null;
    }

    return normalized;
  }

  private parseNonNegativeBigInt(value: unknown): bigint | null {
    if (typeof value === 'bigint') {
      return value >= 0n ? value : null;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
        return null;
      }
      return BigInt(value);
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!/^\d+$/.test(trimmed)) {
        return null;
      }
      try {
        return BigInt(trimmed);
      } catch {
        return null;
      }
    }
    return null;
  }

  private verifyEd25519Signature(
    storedPublicKey: string,
    payload: string,
    signatureBase64: string,
  ): boolean {
    try {
      const keyObj = this.parseEd25519PublicKey(storedPublicKey);
      if (!keyObj) {
        return false;
      }
      const sigBuf = Buffer.from(signatureBase64, 'base64');
      if (sigBuf.length !== 64) {
        return false;
      }
      return verify(null, Buffer.from(payload, 'utf8'), keyObj, sigBuf);
    } catch {
      return false;
    }
  }

  private parseEd25519PublicKey(publicKey: string): KeyObject | null {
    const trimmed = publicKey.trim();
    if (!trimmed) {
      return null;
    }

    if (trimmed.includes('BEGIN PUBLIC KEY')) {
      return createPublicKey({
        key: trimmed,
        format: 'pem',
        type: 'spki',
      });
    }

    const rawBytes = Buffer.from(trimmed, 'base64');
    if (rawBytes.length === 32) {
      const spkiDer = Buffer.concat([ED25519_SPKI_DER_PREFIX, rawBytes]);
      return createPublicKey({
        key: spkiDer,
        format: 'der',
        type: 'spki',
      });
    }

    // Fallback: DER SPKI base64 directly (44 bytes for Ed25519 SPKI)
    if (rawBytes.length === 44) {
      return createPublicKey({
        key: rawBytes,
        format: 'der',
        type: 'spki',
      });
    }

    return null;
  }

  private async markDeviceOfflineIfOnline(deviceId: string): Promise<void> {
    try {
      await this.prisma.storageDevice.updateMany({
        where: {
          id: deviceId,
          status: DeviceStatus.ONLINE,
        },
        data: {
          status: DeviceStatus.OFFLINE,
        },
      });
    } catch (error) {
      this.logger.warn(
        `Failed to mark device ${deviceId} OFFLINE: ${String(error)}`,
      );
    }
  }

  private serializeAllowedRoot(root: {
    id: string;
    deviceId: string;
    label: string;
    localPath: string;
    isReadOnly: boolean;
    isActive: boolean;
    quotaBytes: bigint | null;
    createdAt: Date;
    updatedAt: Date;
  }): DeviceAllowedRootDto {
    return {
      id: root.id,
      deviceId: root.deviceId,
      label: root.label,
      localPath: root.localPath,
      isReadOnly: root.isReadOnly,
      isActive: root.isActive,
      quotaBytes: root.quotaBytes !== null ? root.quotaBytes.toString() : null,
      createdAt: root.createdAt.toISOString(),
      updatedAt: root.updatedAt.toISOString(),
    };
  }

  private sendJson(socket: WebSocket, payload: Record<string, unknown>): void {
    if (socket.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing sockets
    }
  }

  private closeSocket(socket: WebSocket, code: number, reason: string): void {
    try {
      socket.close(code, reason);
    } catch {
      // Ignore close errors
    }
  }

  private clearAuthTimer(ctx: ConnectionContext): void {
    if (ctx.authTimer) {
      clearTimeout(ctx.authTimer);
      this.pendingAuthTimers.delete(ctx.authTimer);
      ctx.authTimer = null;
    }
  }
}
