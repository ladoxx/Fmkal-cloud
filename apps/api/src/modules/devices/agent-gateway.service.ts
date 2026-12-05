import * as fs from 'fs';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import {
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
  type KeyObject,
} from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import { PassThrough, type Duplex } from 'stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
  DeviceStatus,
  type DeviceAllowedRootDto,
  type E2EEncryptedChunkDto,
  type IceServerConfigDto,
  type P2PDeviceStatusDto,
} from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';

const AGENT_WS_PATH = '/agent-ws';
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 15_000;
const RPC_TIMEOUT_MS = 30_000;
const P2P_OFFER_TIMEOUT_MS = 15_000;
const STREAM_TIMEOUT_MS = 120_000;
const STREAM_CHUNK_SIZE = 524_288;
const MAX_E2E_READ_PAYLOAD_BYTES = 64 * 1024 * 1024;
const MAX_SNAPSHOT_ENTRIES = 10_000;
const MAX_UNAUTH_CONNECTIONS_GLOBAL = 100;
const MAX_UNAUTH_CONNECTIONS_PER_IP = 5;
const MAX_PENDING_READ_STREAMS = 16;
const MAX_STREAM_BUFFER_BYTES = 8 * 1024 * 1024;
const MAX_WS_WRITE_BUFFERED_BYTES = 4 * 1024 * 1024;
const MAX_MESSAGES_PER_SECOND = 60;
const MIN_HEARTBEAT_INTERVAL_MS = 5_000;
const MIN_SNAPSHOT_INTERVAL_MS = 10_000;
const ED25519_SPKI_DER_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface AgentFsListEntry {
  relativePath: string;
  name: string;
  isDir: boolean;
  sizeBytes: string;
  mtimeMs: string;
  sha256: string | null;
}

export interface AgentWriteResult {
  sizeBytes: string;
  sha256: string | null;
  mtimeMs: string;
}

export interface AgentHashResult {
  sha256: string;
  sizeBytes: string;
  mtimeMs: string;
}

export interface AgentReadStreamResult {
  stream: PassThrough;
  totalBytes?: number;
  sha256?: string;
}

export interface AgentP2POfferResult {
  ok: boolean;
  directSupported: boolean;
  sdp?: string;
  iceCandidates: string[];
  agentEphemeralPubKey?: string;
  stunEndpoint?: string | null;
  reason?: string;
  error?: string;
}

export interface AgentE2EReadResult {
  sessionId: string;
  agentEphemeralPubKey: string;
  totalBytes: number;
  sha256: string;
  chunks: E2EEncryptedChunkDto[];
}

export interface AgentE2EWriteStartResult {
  uploadId: string;
  agentEphemeralPubKey: string;
}

export interface AgentE2EWriteChunkResult {
  ok: boolean;
  done: boolean;
  sizeBytes?: string;
  sha256?: string | null;
  mtimeMs?: string;
}

type RpcResponseType =
  | 'fs.list.res'
  | 'fs.op.res'
  | 'fs.write.res'
  | 'fs.hash.res'
  | 'fs.write.e2e.ready'
  | 'fs.write.e2e.ack'
  | 'p2p.answer';

interface PendingRpcEntry {
  deviceId: string;
  expectedType: RpcResponseType;
  resolve: (msg: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface PendingReadStreamEntry {
  deviceId: string;
  stream: PassThrough;
  expectedSeq: number;
  timer: NodeJS.Timeout;
  started: boolean;
  resolveStart: (result: AgentReadStreamResult) => void;
  rejectStart: (err: Error) => void;
}

interface PendingE2EReadEntry {
  deviceId: string;
  expectedSeq: number;
  agentEphemeralPubKey: string | null;
  totalBytes: number | null;
  sha256: string;
  totalEncryptedBytes: number;
  chunks: E2EEncryptedChunkDto[];
  timer: NodeJS.Timeout;
  resolve: (result: AgentE2EReadResult) => void;
  reject: (err: Error) => void;
}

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
  stunEndpoint?: unknown;
  localIps?: unknown;
  e2eSupported?: unknown;
}

interface P2PStatusMessage extends AgentMessageBase {
  type: 'p2p.status';
  stunEndpoint?: unknown;
  localIps?: unknown;
  e2eSupported?: unknown;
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
  remoteIp: string;
  authenticatedDeviceId: string | null;
  authInFlight: boolean;
  authTimer: NodeJS.Timeout | null;
  stunEndpoint: string | null;
  localIps: string[];
  e2eSupported: boolean;
  msgWindowStartMs: number;
  msgWindowCount: number;
  lastHeartbeatAtMs: number;
  lastSnapshotAtMs: number;
  snapshotInFlight: boolean;
}

@Injectable()
export class AgentGatewayService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(AgentGatewayService.name);
  private readonly liveConnections = new Map<string, WebSocket>();
  private readonly deviceContexts = new Map<string, ConnectionContext>();
  private readonly pendingAuthTimers = new Set<NodeJS.Timeout>();
  private unauthTotal = 0;
  private readonly unauthByIp = new Map<string, number>();
  private readonly pendingRpc = new Map<string, PendingRpcEntry>();
  private readonly pendingReadStreams = new Map<
    string,
    PendingReadStreamEntry
  >();
  private readonly pendingE2EReads = new Map<string, PendingE2EReadEntry>();
  private readonly onAuthenticatedCallbacks: Array<(deviceId: string) => void> =
    [];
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

    this.wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
      const xff = req.headers['x-forwarded-for'];
      const forwardedIp =
        typeof xff === 'string'
          ? xff.split(',')[0]?.trim()
          : Array.isArray(xff)
            ? xff[0]?.trim()
            : '';
      const remoteIp = forwardedIp || req.socket?.remoteAddress || 'unknown';
      this.handleConnection(socket, remoteIp);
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

    this.rejectAllPending('SERVER_SHUTDOWN');

    for (const [, socket] of this.liveConnections) {
      try {
        socket.close(1001, 'SERVER_SHUTDOWN');
      } catch {
        // Ignore close errors during shutdown
      }
    }
    this.liveConnections.clear();
    this.deviceContexts.clear();

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }

  registerOnAuthenticated(cb: (deviceId: string) => void): void {
    this.onAuthenticatedCallbacks.push(cb);
  }

  disconnectDevice(deviceId: string, reason = 'REVOKED'): void {
    this.rejectPendingForDevice(deviceId, reason);
    const socket = this.liveConnections.get(deviceId);
    if (!socket) {
      this.deviceContexts.delete(deviceId);
      return;
    }
    this.liveConnections.delete(deviceId);
    this.deviceContexts.delete(deviceId);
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

  getDeviceP2PStatus(deviceId: string): P2PDeviceStatusDto {
    const isOnline = this.isDeviceConnected(deviceId);
    if (!isOnline) {
      return {
        deviceId,
        isOnline: false,
        stunEndpoint: null,
        localIps: [],
        p2pReady: false,
        e2eSupported: false,
      };
    }

    const ctx = this.deviceContexts.get(deviceId);
    const stunEndpoint = ctx?.stunEndpoint ?? null;
    const localIps = ctx ? [...ctx.localIps] : [];
    const e2eSupported = ctx?.e2eSupported ?? false;
    const p2pReady = Boolean(stunEndpoint || localIps.length > 0);

    return {
      deviceId,
      isOnline: true,
      stunEndpoint,
      localIps,
      p2pReady,
      e2eSupported,
    };
  }

  async requestP2POffer(
    deviceId: string,
    payload: {
      sessionId: string;
      sdp: string;
      iceCandidates: string[];
      iceServers: IceServerConfigDto[];
      clientEphemeralPubKey?: string;
    },
  ): Promise<AgentP2POfferResult> {
    const res = await this.sendRpcRequest(
      deviceId,
      'p2p.answer',
      P2P_OFFER_TIMEOUT_MS,
      (reqId) => ({
        type: 'p2p.offer',
        reqId,
        sessionId: payload.sessionId,
        sdp: payload.sdp,
        iceCandidates: payload.iceCandidates,
        iceServers: payload.iceServers,
        ...(payload.clientEphemeralPubKey
          ? { clientEphemeralPubKey: payload.clientEphemeralPubKey }
          : {}),
      }),
    );

    const iceCandidates = Array.isArray(res.iceCandidates)
      ? res.iceCandidates
          .map((c) => {
            if (typeof c === 'string') {
              return c.trim();
            }
            if (c && typeof c === 'object' && 'candidate' in c) {
              const cand = (c as { candidate?: unknown }).candidate;
              return typeof cand === 'string' ? cand.trim() : '';
            }
            return '';
          })
          .filter((c) => c.length > 0)
          .slice(0, 64)
      : [];
    const sdp =
      typeof res.sdp === 'string' && res.sdp.trim().length > 0
        ? res.sdp
        : undefined;
    const agentEphemeralPubKey =
      typeof res.agentEphemeralPubKey === 'string' &&
      res.agentEphemeralPubKey.trim().length > 0
        ? res.agentEphemeralPubKey.trim().slice(0, 512)
        : undefined;
    const stunEndpoint =
      typeof res.stunEndpoint === 'string' && res.stunEndpoint.trim().length > 0
        ? res.stunEndpoint.trim().slice(0, 128)
        : res.stunEndpoint === null
          ? null
          : undefined;
    const reason =
      typeof res.reason === 'string' && res.reason.trim().length > 0
        ? res.reason.trim().slice(0, 256)
        : undefined;
    const error =
      typeof res.error === 'string' && res.error.trim().length > 0
        ? res.error.trim().slice(0, 256)
        : undefined;

    if (stunEndpoint !== undefined) {
      const ctx = this.deviceContexts.get(deviceId);
      if (ctx) {
        ctx.stunEndpoint = stunEndpoint;
      }
    }

    return {
      ok: res.ok === true,
      directSupported: res.directSupported === true,
      ...(sdp !== undefined ? { sdp } : {}),
      iceCandidates,
      ...(agentEphemeralPubKey !== undefined ? { agentEphemeralPubKey } : {}),
      ...(stunEndpoint !== undefined ? { stunEndpoint } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  }

  forwardP2PIceCandidate(
    deviceId: string,
    sessionId: string,
    candidate: string,
  ): void {
    const socket = this.liveConnections.get(deviceId);
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.sendJson(socket, {
      type: 'p2p.ice',
      sessionId,
      candidate,
    });
  }

  async requestList(
    deviceId: string,
    rootId: string,
    relativePath: string,
  ): Promise<AgentFsListEntry[]> {
    const res = await this.sendRpcRequest(
      deviceId,
      'fs.list.res',
      RPC_TIMEOUT_MS,
      (reqId) => ({
        type: 'fs.list',
        reqId,
        rootId,
        relativePath,
      }),
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }

    const rawEntries = Array.isArray(res.entries)
      ? (res.entries as IndexSnapshotEntryInput[])
      : [];
    const results: AgentFsListEntry[] = [];

    for (const raw of rawEntries) {
      const normalized = this.normalizeSnapshotEntry(raw);
      if (!normalized) {
        continue;
      }
      results.push({
        relativePath: normalized.relativePath,
        name: normalized.name,
        isDir: normalized.isDir,
        sizeBytes: normalized.sizeBytes.toString(),
        mtimeMs: normalized.mtimeMs.toString(),
        sha256: normalized.sha256,
      });
    }

    results.sort((a, b) => {
      if (a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    return results;
  }

  async requestMkdir(
    deviceId: string,
    rootId: string,
    relativePath: string,
  ): Promise<void> {
    const res = await this.sendRpcRequest(
      deviceId,
      'fs.op.res',
      RPC_TIMEOUT_MS,
      (reqId) => ({
        type: 'fs.mkdir',
        reqId,
        rootId,
        relativePath,
      }),
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }
  }

  async requestDelete(
    deviceId: string,
    rootId: string,
    relativePath: string,
  ): Promise<void> {
    const res = await this.sendRpcRequest(
      deviceId,
      'fs.op.res',
      RPC_TIMEOUT_MS,
      (reqId) => ({
        type: 'fs.delete',
        reqId,
        rootId,
        relativePath,
      }),
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }
  }

  async requestMove(
    deviceId: string,
    rootId: string,
    fromPath: string,
    toPath: string,
  ): Promise<void> {
    const res = await this.sendRpcRequest(
      deviceId,
      'fs.op.res',
      RPC_TIMEOUT_MS,
      (reqId) => ({
        type: 'fs.move',
        reqId,
        rootId,
        fromPath,
        toPath,
      }),
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }
  }

  async requestHash(
    deviceId: string,
    rootId: string,
    relativePath: string,
  ): Promise<AgentHashResult> {
    const res = await this.sendRpcRequest(
      deviceId,
      'fs.hash.res',
      RPC_TIMEOUT_MS,
      (reqId) => ({
        type: 'fs.hash',
        reqId,
        rootId,
        relativePath,
      }),
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }

    const sha256 =
      typeof res.sha256 === 'string' && res.sha256.trim()
        ? res.sha256.trim().slice(0, 128)
        : '';

    if (!sha256) {
      throw new BadGatewayException({
        code: 'INVALID_AGENT_RESPONSE',
        messageKey: 'devices.errors.agentError',
      });
    }

    const sizeBytes = this.parseNonNegativeBigInt(res.sizeBytes) ?? 0n;
    const mtimeMs = this.parseNonNegativeBigInt(res.mtimeMs) ?? 0n;

    return {
      sha256,
      sizeBytes: sizeBytes.toString(),
      mtimeMs: mtimeMs.toString(),
    };
  }

  openReadStream(
    deviceId: string,
    rootId: string,
    relativePath: string,
  ): Promise<AgentReadStreamResult> {
    if (this.pendingReadStreams.size >= MAX_PENDING_READ_STREAMS) {
      return Promise.reject(
        new ServiceUnavailableException({
          code: 'DEVICE_STREAM_BUSY',
          messageKey: 'errors.serviceUnavailable',
        }),
      );
    }
    const socket = this.getLiveSocketOrThrow(deviceId);
    const reqId = randomUUID();
    const stream = new PassThrough();
    // Prevent unhandled stream error if destroyed before NestJS attaches a listener
    stream.on('error', () => undefined);

    return new Promise<AgentReadStreamResult>((resolveStart, rejectStart) => {
      const cleanup = () => {
        const existing = this.pendingReadStreams.get(reqId);
        if (existing) {
          clearTimeout(existing.timer);
          this.pendingReadStreams.delete(reqId);
        }
      };

      const onTimeout = () => {
        const existing = this.pendingReadStreams.get(reqId);
        if (!existing) {
          return;
        }
        cleanup();
        const err = new GatewayTimeoutException({
          code: 'DEVICE_RPC_TIMEOUT',
          messageKey: 'devices.errors.rpcTimeout',
        });
        if (!existing.started) {
          existing.rejectStart(err);
          existing.stream.destroy();
        } else {
          existing.stream.destroy(err);
        }
      };

      const entry: PendingReadStreamEntry = {
        deviceId,
        stream,
        expectedSeq: 0,
        timer: setTimeout(onTimeout, STREAM_TIMEOUT_MS),
        started: false,
        resolveStart,
        rejectStart,
      };

      this.pendingReadStreams.set(reqId, entry);

      stream.on('close', () => {
        cleanup();
      });

      try {
        socket.send(
          JSON.stringify({
            type: 'fs.read.start',
            reqId,
            rootId,
            relativePath,
            chunkSize: STREAM_CHUNK_SIZE,
          }),
        );
      } catch {
        cleanup();
        stream.destroy();
        rejectStart(this.createDeviceOfflineException());
      }
    });
  }

  async writeBufferToAgent(
    deviceId: string,
    rootId: string,
    relativePath: string,
    buffer: Buffer,
  ): Promise<AgentWriteResult> {
    const socket = this.getLiveSocketOrThrow(deviceId);
    const reqId = randomUUID();

    const responsePromise = new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingRpc.delete(reqId);
          reject(
            new GatewayTimeoutException({
              code: 'DEVICE_RPC_TIMEOUT',
              messageKey: 'devices.errors.rpcTimeout',
            }),
          );
        }, STREAM_TIMEOUT_MS);

        this.pendingRpc.set(reqId, {
          deviceId,
          expectedType: 'fs.write.res',
          resolve,
          reject,
          timer,
        });
      },
    );

    const abortWrite = (err: Error) => {
      const pending = this.pendingRpc.get(reqId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRpc.delete(reqId);
        pending.reject(err);
      }
    };

    try {
      if (socket.readyState !== WebSocket.OPEN) {
        throw this.createDeviceOfflineException();
      }

      socket.send(
        JSON.stringify({
          type: 'fs.write.start',
          reqId,
          rootId,
          relativePath,
          totalBytes: buffer.length,
        }),
      );

      if (buffer.length === 0) {
        socket.send(
          JSON.stringify({
            type: 'fs.write.chunk',
            reqId,
            seq: 0,
            dataB64: '',
            done: true,
          }),
        );
      } else {
        let seq = 0;
        for (let offset = 0; offset < buffer.length; offset += STREAM_CHUNK_SIZE) {
          if (socket.readyState !== WebSocket.OPEN) {
            throw this.createDeviceOfflineException();
          }
          await this.waitForSocketDrain(socket);
          const end = Math.min(offset + STREAM_CHUNK_SIZE, buffer.length);
          const done = end >= buffer.length;
          socket.send(
            JSON.stringify({
              type: 'fs.write.chunk',
              reqId,
              seq,
              dataB64: buffer.subarray(offset, end).toString('base64'),
              done,
            }),
          );
          seq += 1;
        }
      }
    } catch (err) {
      const offlineErr =
        err instanceof ServiceUnavailableException
          ? err
          : this.createDeviceOfflineException();
      abortWrite(offlineErr);
      return responsePromise.then(() => {
        throw offlineErr;
      });
    }

    const res = await responsePromise;
    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }

    const sizeBytes =
      this.parseNonNegativeBigInt(res.sizeBytes) ?? BigInt(buffer.length);
    const mtimeMs =
      this.parseNonNegativeBigInt(res.mtimeMs) ?? BigInt(Date.now());
    const sha256 =
      typeof res.sha256 === 'string' && res.sha256.trim()
        ? res.sha256.trim().slice(0, 128)
        : null;

    return {
      sizeBytes: sizeBytes.toString(),
      sha256,
      mtimeMs: mtimeMs.toString(),
    };
  }

  /**
   * Streams a Multer diskStorage temp file to the Go agent in chunks with
   * WebSocket backpressure so large uploads never exhaust Node.js heap (OOM).
   */
  async writeFileToAgent(
    deviceId: string,
    rootId: string,
    relativePath: string,
    tempFilePath: string,
    totalBytes: number,
  ): Promise<AgentWriteResult> {
    const socket = this.getLiveSocketOrThrow(deviceId);
    const reqId = randomUUID();

    const responsePromise = new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingRpc.delete(reqId);
          reject(
            new GatewayTimeoutException({
              code: 'DEVICE_RPC_TIMEOUT',
              messageKey: 'devices.errors.rpcTimeout',
            }),
          );
        }, STREAM_TIMEOUT_MS);

        this.pendingRpc.set(reqId, {
          deviceId,
          expectedType: 'fs.write.res',
          resolve,
          reject,
          timer,
        });
      },
    );

    const abortWrite = (err: Error) => {
      const pending = this.pendingRpc.get(reqId);
      if (pending) {
        clearTimeout(pending.timer);
        this.pendingRpc.delete(reqId);
        pending.reject(err);
      }
    };

    try {
      if (socket.readyState !== WebSocket.OPEN) {
        throw this.createDeviceOfflineException();
      }

      socket.send(
        JSON.stringify({
          type: 'fs.write.start',
          reqId,
          rootId,
          relativePath,
          totalBytes,
        }),
      );

      if (totalBytes === 0) {
        socket.send(
          JSON.stringify({
            type: 'fs.write.chunk',
            reqId,
            seq: 0,
            dataB64: '',
            done: true,
          }),
        );
      } else {
        const readStream = fs.createReadStream(tempFilePath, {
          highWaterMark: STREAM_CHUNK_SIZE,
        });
        let seq = 0;
        let sentBytes = 0;

        for await (const rawChunk of readStream) {
          if (socket.readyState !== WebSocket.OPEN) {
            readStream.destroy();
            throw this.createDeviceOfflineException();
          }
          await this.waitForSocketDrain(socket);
          const buf = Buffer.isBuffer(rawChunk)
            ? rawChunk
            : Buffer.from(rawChunk as Uint8Array);
          sentBytes += buf.length;
          const done = sentBytes >= totalBytes;
          socket.send(
            JSON.stringify({
              type: 'fs.write.chunk',
              reqId,
              seq,
              dataB64: buf.toString('base64'),
              done,
            }),
          );
          seq += 1;
        }

        if (sentBytes < totalBytes) {
          socket.send(
            JSON.stringify({
              type: 'fs.write.chunk',
              reqId,
              seq,
              dataB64: '',
              done: true,
            }),
          );
        }
      }
    } catch (err) {
      const offlineErr =
        err instanceof ServiceUnavailableException
          ? err
          : this.createDeviceOfflineException();
      abortWrite(offlineErr);
      return responsePromise.then(() => {
        throw offlineErr;
      });
    }

    const res = await responsePromise;
    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }

    const sizeBytes =
      this.parseNonNegativeBigInt(res.sizeBytes) ?? BigInt(totalBytes);
    const mtimeMs =
      this.parseNonNegativeBigInt(res.mtimeMs) ?? BigInt(Date.now());
    const sha256 =
      typeof res.sha256 === 'string' && res.sha256.trim()
        ? res.sha256.trim().slice(0, 128)
        : null;

    return {
      sizeBytes: sizeBytes.toString(),
      sha256,
      mtimeMs: mtimeMs.toString(),
    };
  }

  private async waitForSocketDrain(socket: WebSocket): Promise<void> {
    let waited = 0;
    while (
      socket.readyState === WebSocket.OPEN &&
      socket.bufferedAmount > MAX_WS_WRITE_BUFFERED_BYTES &&
      waited < 15_000
    ) {
      await new Promise((r) => setTimeout(r, 25));
      waited += 25;
    }
  }

  requestE2ERead(
    deviceId: string,
    rootId: string,
    relativePath: string,
    clientEphemeralPubKey: string,
  ): Promise<AgentE2EReadResult> {
    if (this.pendingE2EReads.size >= 8) {
      return Promise.reject(
        new ServiceUnavailableException({
          code: 'E2E_READ_BUSY',
          messageKey: 'devices.errors.agentError',
        }),
      );
    }
    const socket = this.getLiveSocketOrThrow(deviceId);
    const reqId = randomUUID();

    return new Promise<AgentE2EReadResult>((resolve, reject) => {
      const onTimeout = () => {
        const existing = this.pendingE2EReads.get(reqId);
        if (!existing) {
          return;
        }
        clearTimeout(existing.timer);
        this.pendingE2EReads.delete(reqId);
        existing.reject(
          new GatewayTimeoutException({
            code: 'DEVICE_RPC_TIMEOUT',
            messageKey: 'devices.errors.rpcTimeout',
          }),
        );
      };

      const entry: PendingE2EReadEntry = {
        deviceId,
        expectedSeq: 0,
        agentEphemeralPubKey: null,
        totalBytes: null,
        sha256: '',
        totalEncryptedBytes: 0,
        chunks: [],
        timer: setTimeout(onTimeout, STREAM_TIMEOUT_MS),
        resolve,
        reject,
      };

      this.pendingE2EReads.set(reqId, entry);

      try {
        socket.send(
          JSON.stringify({
            type: 'fs.read.e2e.start',
            reqId,
            rootId,
            relativePath,
            clientEphemeralPubKey,
            chunkSize: STREAM_CHUNK_SIZE,
          }),
        );
      } catch {
        clearTimeout(entry.timer);
        this.pendingE2EReads.delete(reqId);
        reject(this.createDeviceOfflineException());
      }
    });
  }

  async requestE2EWriteStart(
    deviceId: string,
    rootId: string,
    relativePath: string,
    totalBytes: number,
    clientEphemeralPubKey: string,
  ): Promise<AgentE2EWriteStartResult> {
    let uploadId = '';
    const res = await this.sendRpcRequest(
      deviceId,
      'fs.write.e2e.ready',
      RPC_TIMEOUT_MS,
      (reqId) => {
        uploadId = reqId;
        return {
          type: 'fs.write.e2e.start',
          reqId,
          rootId,
          relativePath,
          totalBytes,
          clientEphemeralPubKey,
        };
      },
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }

    const agentEphemeralPubKey =
      typeof res.agentEphemeralPubKey === 'string'
        ? res.agentEphemeralPubKey.trim().slice(0, 512)
        : '';
    if (!agentEphemeralPubKey) {
      throw new BadGatewayException({
        code: 'DEVICE_AGENT_ERROR',
        messageKey: 'devices.errors.agentError',
        details: { agentError: 'Missing agentEphemeralPubKey in E2E write ready response' },
      });
    }

    return {
      uploadId,
      agentEphemeralPubKey,
    };
  }

  async requestE2EWriteChunk(
    deviceId: string,
    uploadId: string,
    seq: number,
    nonceB64: string,
    ciphertextB64: string,
    done: boolean,
  ): Promise<AgentE2EWriteChunkResult> {
    const socket = this.getLiveSocketOrThrow(deviceId);
    if (this.pendingRpc.has(uploadId)) {
      throw new ConflictException({
        code: 'E2E_UPLOAD_CHUNK_IN_FLIGHT',
        messageKey: 'devices.errors.uploadChunkInFlight',
      });
    }

    const timeoutMs = done ? STREAM_TIMEOUT_MS : RPC_TIMEOUT_MS;
    const res = await new Promise<Record<string, unknown>>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          this.pendingRpc.delete(uploadId);
          reject(
            new GatewayTimeoutException({
              code: 'DEVICE_RPC_TIMEOUT',
              messageKey: 'devices.errors.rpcTimeout',
            }),
          );
        }, timeoutMs);

        this.pendingRpc.set(uploadId, {
          deviceId,
          expectedType: 'fs.write.e2e.ack',
          resolve,
          reject,
          timer,
        });

        try {
          socket.send(
            JSON.stringify({
              type: 'fs.write.e2e.chunk',
              reqId: uploadId,
              seq,
              nonceB64,
              ciphertextB64,
              done,
            }),
          );
        } catch {
          clearTimeout(timer);
          this.pendingRpc.delete(uploadId);
          reject(this.createDeviceOfflineException());
        }
      },
    );

    if (res.ok !== true) {
      throw this.mapAgentError(res.error);
    }

    const sizeBytes = this.parseNonNegativeBigInt(res.sizeBytes);
    const mtimeMs = this.parseNonNegativeBigInt(res.mtimeMs);
    const sha256 =
      typeof res.sha256 === 'string' && res.sha256.trim()
        ? res.sha256.trim().slice(0, 128)
        : res.sha256 === null
          ? null
          : undefined;

    return {
      ok: true,
      done: res.done === true || done,
      ...(sizeBytes !== null ? { sizeBytes: sizeBytes.toString() } : {}),
      ...(sha256 !== undefined ? { sha256 } : {}),
      ...(mtimeMs !== null ? { mtimeMs: mtimeMs.toString() } : {}),
    };
  }

  private releaseUnauthSlot(remoteIp: string): void {
    this.unauthTotal = Math.max(0, this.unauthTotal - 1);
    const prev = this.unauthByIp.get(remoteIp) ?? 0;
    if (prev <= 1) {
      this.unauthByIp.delete(remoteIp);
    } else {
      this.unauthByIp.set(remoteIp, prev - 1);
    }
  }

  private handleConnection(socket: WebSocket, remoteIp: string): void {
    const ipCount = this.unauthByIp.get(remoteIp) ?? 0;
    if (
      this.unauthTotal >= MAX_UNAUTH_CONNECTIONS_GLOBAL ||
      ipCount >= MAX_UNAUTH_CONNECTIONS_PER_IP
    ) {
      this.closeSocket(socket, 4008, 'TOO_MANY_UNAUTH_CONNECTIONS');
      return;
    }

    this.unauthTotal += 1;
    this.unauthByIp.set(remoteIp, ipCount + 1);
    let releasedUnauth = false;
    const ensureUnauthReleased = () => {
      if (!releasedUnauth) {
        releasedUnauth = true;
        this.releaseUnauthSlot(remoteIp);
      }
    };

    const nonce = randomBytes(32).toString('hex');
    const ctx: ConnectionContext = {
      nonce,
      remoteIp,
      authenticatedDeviceId: null,
      authInFlight: false,
      authTimer: null,
      stunEndpoint: null,
      localIps: [],
      e2eSupported: false,
      msgWindowStartMs: Date.now(),
      msgWindowCount: 0,
      lastHeartbeatAtMs: 0,
      lastSnapshotAtMs: 0,
      snapshotInFlight: false,
    };

    const timer = setTimeout(() => {
      this.pendingAuthTimers.delete(timer);
      if (!ctx.authenticatedDeviceId) {
        ensureUnauthReleased();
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
      void this.handleMessage(socket, ctx, raw).then(() => {
        if (ctx.authenticatedDeviceId) {
          ensureUnauthReleased();
        }
      });
    });

    socket.on('close', () => {
      ensureUnauthReleased();
      this.clearAuthTimer(ctx);
      if (
        ctx.authenticatedDeviceId &&
        this.liveConnections.get(ctx.authenticatedDeviceId) === socket
      ) {
        const deviceId = ctx.authenticatedDeviceId;
        this.liveConnections.delete(deviceId);
        this.deviceContexts.delete(deviceId);
        this.rejectPendingForDevice(deviceId, 'SOCKET_CLOSED');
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
    const now = Date.now();
    if (now - ctx.msgWindowStartMs >= 1_000) {
      ctx.msgWindowStartMs = now;
      ctx.msgWindowCount = 1;
    } else {
      ctx.msgWindowCount += 1;
      if (ctx.msgWindowCount > MAX_MESSAGES_PER_SECOND) {
        this.closeSocket(socket, 4008, 'RATE_LIMITED');
        return;
      }
    }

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
      if (!ctx.authenticatedDeviceId) {
        this.closeSocket(socket, 4001, 'INVALID_JSON');
        return;
      }
      this.sendJson(socket, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'Malformed JSON payload',
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (!ctx.authenticatedDeviceId) {
        this.closeSocket(socket, 4001, 'INVALID_MESSAGE');
        return;
      }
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
        if (now - ctx.lastHeartbeatAtMs < MIN_HEARTBEAT_INTERVAL_MS) {
          return;
        }
        ctx.lastHeartbeatAtMs = now;
        await this.handleHeartbeat(
          socket,
          ctx,
          ctx.authenticatedDeviceId,
          msg as unknown as HeartbeatMessage,
        );
        break;
      case 'p2p.status':
        this.updateConnectionP2PState(ctx, msg as unknown as P2PStatusMessage);
        this.sendJson(socket, {
          type: 'p2p.status.ack',
          serverTime: new Date().toISOString(),
        });
        break;
      case 'index.snapshot':
        if (
          ctx.snapshotInFlight ||
          now - ctx.lastSnapshotAtMs < MIN_SNAPSHOT_INTERVAL_MS
        ) {
          this.sendJson(socket, {
            type: 'error',
            code: 'SNAPSHOT_RATE_LIMITED',
            message: 'Snapshot rate limit exceeded',
          });
          return;
        }
        ctx.snapshotInFlight = true;
        ctx.lastSnapshotAtMs = now;
        try {
          await this.handleIndexSnapshot(
            socket,
            ctx.authenticatedDeviceId,
            msg as unknown as IndexSnapshotMessage,
          );
        } finally {
          ctx.snapshotInFlight = false;
        }
        break;
      case 'fs.list.res':
      case 'fs.op.res':
      case 'fs.write.res':
      case 'fs.hash.res':
      case 'fs.write.e2e.ready':
      case 'fs.write.e2e.ack':
      case 'p2p.answer':
        this.handleRpcResponse(ctx.authenticatedDeviceId, type, msg);
        break;
      case 'fs.read.chunk':
        this.handleReadChunk(ctx.authenticatedDeviceId, msg);
        break;
      case 'fs.read.e2e.chunk':
        this.handleE2EReadChunk(ctx.authenticatedDeviceId, msg);
        break;
      case 'fs.read.error':
        this.handleReadError(ctx.authenticatedDeviceId, msg);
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
        this.rejectPendingForDevice(device.id, 'REPLACED_BY_NEW_CONNECTION');
        this.closeSocket(previousSocket, 4000, 'REPLACED_BY_NEW_CONNECTION');
      }

      this.liveConnections.set(device.id, socket);
      this.deviceContexts.set(device.id, ctx);
      ctx.authenticatedDeviceId = device.id;

      this.sendJson(socket, {
        type: 'auth.ok',
        deviceId: device.id,
        allowedRoots: device.allowedRoots.map((root) =>
          this.serializeAllowedRoot(root),
        ),
      });

      this.logger.log(`Agent authenticated for device ${device.id}`);

      for (const cb of this.onAuthenticatedCallbacks) {
        try {
          cb(device.id);
        } catch (err) {
          this.logger.warn(
            `onAuthenticated callback failed for device ${device.id}: ${String(err)}`,
          );
        }
      }
    } finally {
      ctx.authInFlight = false;
    }
  }

  private async handleHeartbeat(
    socket: WebSocket,
    ctx: ConnectionContext,
    deviceId: string,
    msg: HeartbeatMessage,
  ): Promise<void> {
    this.updateConnectionP2PState(ctx, msg);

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

  private getLiveSocketOrThrow(deviceId: string): WebSocket {
    const socket = this.liveConnections.get(deviceId);
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      throw this.createDeviceOfflineException();
    }
    return socket;
  }

  private createDeviceOfflineException(): ServiceUnavailableException {
    return new ServiceUnavailableException({
      code: 'DEVICE_OFFLINE',
      messageKey: 'devices.errors.deviceOffline',
    });
  }

  private sendRpcRequest(
    deviceId: string,
    expectedType: RpcResponseType,
    timeoutMs: number,
    buildPayload: (reqId: string) => Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const socket = this.getLiveSocketOrThrow(deviceId);
    const reqId = randomUUID();

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(reqId);
        reject(
          new GatewayTimeoutException({
            code: 'DEVICE_RPC_TIMEOUT',
            messageKey: 'devices.errors.rpcTimeout',
          }),
        );
      }, timeoutMs);

      this.pendingRpc.set(reqId, {
        deviceId,
        expectedType,
        resolve,
        reject,
        timer,
      });

      try {
        socket.send(JSON.stringify(buildPayload(reqId)));
      } catch {
        clearTimeout(timer);
        this.pendingRpc.delete(reqId);
        reject(this.createDeviceOfflineException());
      }
    });
  }

  private handleRpcResponse(
    deviceId: string,
    type: RpcResponseType,
    msg: Record<string, unknown>,
  ): void {
    const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
    if (!reqId) {
      return;
    }

    const pending = this.pendingRpc.get(reqId);
    if (!pending) {
      return;
    }
    if (pending.deviceId !== deviceId || pending.expectedType !== type) {
      return;
    }

    clearTimeout(pending.timer);
    this.pendingRpc.delete(reqId);
    pending.resolve(msg);
  }

  private handleReadChunk(
    deviceId: string,
    msg: Record<string, unknown>,
  ): void {
    const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
    if (!reqId) {
      return;
    }

    const entry = this.pendingReadStreams.get(reqId);
    if (!entry || entry.deviceId !== deviceId) {
      return;
    }

    const seq = typeof msg.seq === 'number' ? msg.seq : -1;
    if (seq !== entry.expectedSeq) {
      clearTimeout(entry.timer);
      this.pendingReadStreams.delete(reqId);
      const err = new BadGatewayException({
        code: 'DEVICE_STREAM_PROTOCOL_ERROR',
        messageKey: 'devices.errors.streamProtocolError',
      });
      if (!entry.started) {
        entry.rejectStart(err);
        entry.stream.destroy();
      } else {
        entry.stream.destroy(err);
      }
      return;
    }
    entry.expectedSeq += 1;

    // Reset inactivity timeout on each received chunk
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      const existing = this.pendingReadStreams.get(reqId);
      if (!existing) {
        return;
      }
      this.pendingReadStreams.delete(reqId);
      const err = new GatewayTimeoutException({
        code: 'DEVICE_RPC_TIMEOUT',
        messageKey: 'devices.errors.rpcTimeout',
      });
      if (!existing.started) {
        existing.rejectStart(err);
        existing.stream.destroy();
      } else {
        existing.stream.destroy(err);
      }
    }, STREAM_TIMEOUT_MS);

    if (typeof msg.dataB64 === 'string' && msg.dataB64.length > 0) {
      try {
        const chunk = Buffer.from(msg.dataB64, 'base64');
        if (!entry.stream.destroyed) {
          if (
            entry.stream.writableLength + chunk.length >
            MAX_STREAM_BUFFER_BYTES
          ) {
            clearTimeout(entry.timer);
            this.pendingReadStreams.delete(reqId);
            const err = new PayloadTooLargeException({
              code: 'DEVICE_STREAM_BACKPRESSURE',
              messageKey: 'errors.serviceUnavailable',
            });
            if (!entry.started) {
              entry.rejectStart(err);
              entry.stream.destroy();
            } else {
              entry.stream.destroy(err);
            }
            return;
          }
          entry.stream.write(chunk);
        }
      } catch {
        clearTimeout(entry.timer);
        this.pendingReadStreams.delete(reqId);
        const err = new BadGatewayException({
          code: 'DEVICE_STREAM_DECODE_ERROR',
          messageKey: 'devices.errors.streamProtocolError',
        });
        if (!entry.started) {
          entry.rejectStart(err);
          entry.stream.destroy();
        } else {
          entry.stream.destroy(err);
        }
        return;
      }
    }

    const totalBytes =
      typeof msg.totalBytes === 'number' &&
      Number.isInteger(msg.totalBytes) &&
      msg.totalBytes >= 0
        ? msg.totalBytes
        : undefined;
    const sha256 =
      typeof msg.sha256 === 'string' && msg.sha256.trim()
        ? msg.sha256.trim()
        : undefined;

    if (msg.done === true) {
      clearTimeout(entry.timer);
      this.pendingReadStreams.delete(reqId);
      if (!entry.stream.destroyed) {
        entry.stream.end();
      }
    }

    if (!entry.started) {
      entry.started = true;
      entry.resolveStart({
        stream: entry.stream,
        totalBytes,
        sha256,
      });
    }
  }

  private handleE2EReadChunk(
    deviceId: string,
    msg: Record<string, unknown>,
  ): void {
    const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
    if (!reqId) {
      return;
    }

    const entry = this.pendingE2EReads.get(reqId);
    if (!entry || entry.deviceId !== deviceId) {
      return;
    }

    const seq = typeof msg.seq === 'number' ? msg.seq : -1;
    if (seq !== entry.expectedSeq) {
      clearTimeout(entry.timer);
      this.pendingE2EReads.delete(reqId);
      entry.reject(
        new BadGatewayException({
          code: 'DEVICE_STREAM_PROTOCOL_ERROR',
          messageKey: 'devices.errors.streamProtocolError',
        }),
      );
      return;
    }
    entry.expectedSeq += 1;

    // Reset inactivity timeout on each received encrypted chunk
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      const existing = this.pendingE2EReads.get(reqId);
      if (!existing) {
        return;
      }
      this.pendingE2EReads.delete(reqId);
      existing.reject(
        new GatewayTimeoutException({
          code: 'DEVICE_RPC_TIMEOUT',
          messageKey: 'devices.errors.rpcTimeout',
        }),
      );
    }, STREAM_TIMEOUT_MS);

    if (
      typeof msg.agentEphemeralPubKey === 'string' &&
      msg.agentEphemeralPubKey.trim().length > 0
    ) {
      entry.agentEphemeralPubKey = msg.agentEphemeralPubKey.trim().slice(0, 512);
    }

    if (
      typeof msg.nonceB64 !== 'string' ||
      typeof msg.ciphertextB64 !== 'string'
    ) {
      clearTimeout(entry.timer);
      this.pendingE2EReads.delete(reqId);
      entry.reject(
        new BadGatewayException({
          code: 'DEVICE_STREAM_PROTOCOL_ERROR',
          messageKey: 'devices.errors.streamProtocolError',
        }),
      );
      return;
    }

    // Zero-knowledge relay: NEVER decrypt ciphertext; bound accumulated encrypted payload at 64 MiB
    const approxEncryptedBytes =
      Math.ceil((msg.ciphertextB64.length * 3) / 4) +
      Math.ceil((msg.nonceB64.length * 3) / 4);
    entry.totalEncryptedBytes += approxEncryptedBytes;
    if (entry.totalEncryptedBytes > MAX_E2E_READ_PAYLOAD_BYTES) {
      clearTimeout(entry.timer);
      this.pendingE2EReads.delete(reqId);
      entry.reject(
        new PayloadTooLargeException({
          code: 'E2E_PAYLOAD_TOO_LARGE',
          messageKey: 'devices.errors.e2ePayloadTooLarge',
        }),
      );
      return;
    }

    entry.chunks.push({
      seq,
      nonceB64: msg.nonceB64,
      ciphertextB64: msg.ciphertextB64,
    });

    if (
      typeof msg.totalBytes === 'number' &&
      Number.isInteger(msg.totalBytes) &&
      msg.totalBytes >= 0
    ) {
      entry.totalBytes = msg.totalBytes;
    }

    if (typeof msg.sha256 === 'string' && msg.sha256.trim()) {
      entry.sha256 = msg.sha256.trim().slice(0, 128);
    }

    if (msg.done === true) {
      clearTimeout(entry.timer);
      this.pendingE2EReads.delete(reqId);

      if (!entry.agentEphemeralPubKey) {
        entry.reject(
          new BadGatewayException({
            code: 'DEVICE_STREAM_PROTOCOL_ERROR',
            messageKey: 'devices.errors.streamProtocolError',
          }),
        );
        return;
      }

      entry.resolve({
        sessionId: reqId,
        agentEphemeralPubKey: entry.agentEphemeralPubKey,
        totalBytes: entry.totalBytes ?? 0,
        sha256: entry.sha256,
        chunks: entry.chunks,
      });
    }
  }

  private handleReadError(
    deviceId: string,
    msg: Record<string, unknown>,
  ): void {
    const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
    if (!reqId) {
      return;
    }

    const e2eEntry = this.pendingE2EReads.get(reqId);
    if (e2eEntry && e2eEntry.deviceId === deviceId) {
      clearTimeout(e2eEntry.timer);
      this.pendingE2EReads.delete(reqId);
      e2eEntry.reject(this.mapAgentError(msg.error));
      return;
    }

    const entry = this.pendingReadStreams.get(reqId);
    if (!entry || entry.deviceId !== deviceId) {
      return;
    }

    clearTimeout(entry.timer);
    this.pendingReadStreams.delete(reqId);
    const err = this.mapAgentError(msg.error);

    if (!entry.started) {
      entry.rejectStart(err);
      entry.stream.destroy();
    } else {
      entry.stream.destroy(err);
    }
  }

  private rejectPendingForDevice(deviceId: string, reason: string): void {
    const offlineErr = new ServiceUnavailableException({
      code: 'DEVICE_OFFLINE',
      messageKey: 'devices.errors.deviceOffline',
      details: { reason },
    });

    for (const [reqId, pending] of this.pendingRpc.entries()) {
      if (pending.deviceId === deviceId) {
        clearTimeout(pending.timer);
        this.pendingRpc.delete(reqId);
        pending.reject(offlineErr);
      }
    }

    for (const [reqId, streamEntry] of this.pendingReadStreams.entries()) {
      if (streamEntry.deviceId === deviceId) {
        clearTimeout(streamEntry.timer);
        this.pendingReadStreams.delete(reqId);
        if (!streamEntry.started) {
          streamEntry.rejectStart(offlineErr);
          streamEntry.stream.destroy();
        } else {
          streamEntry.stream.destroy(offlineErr);
        }
      }
    }

    for (const [reqId, e2eEntry] of this.pendingE2EReads.entries()) {
      if (e2eEntry.deviceId === deviceId) {
        clearTimeout(e2eEntry.timer);
        this.pendingE2EReads.delete(reqId);
        e2eEntry.reject(offlineErr);
      }
    }
  }

  private rejectAllPending(reason: string): void {
    const offlineErr = new ServiceUnavailableException({
      code: 'DEVICE_OFFLINE',
      messageKey: 'devices.errors.deviceOffline',
      details: { reason },
    });

    for (const [reqId, pending] of this.pendingRpc.entries()) {
      clearTimeout(pending.timer);
      this.pendingRpc.delete(reqId);
      pending.reject(offlineErr);
    }

    for (const [reqId, streamEntry] of this.pendingReadStreams.entries()) {
      clearTimeout(streamEntry.timer);
      this.pendingReadStreams.delete(reqId);
      if (!streamEntry.started) {
        streamEntry.rejectStart(offlineErr);
        streamEntry.stream.destroy();
      } else {
        streamEntry.stream.destroy(offlineErr);
      }
    }

    for (const [reqId, e2eEntry] of this.pendingE2EReads.entries()) {
      clearTimeout(e2eEntry.timer);
      this.pendingE2EReads.delete(reqId);
      e2eEntry.reject(offlineErr);
    }
  }

  private mapAgentError(rawError: unknown): Error {
    const message =
      typeof rawError === 'string' && rawError.trim()
        ? rawError.trim().slice(0, 256)
        : 'Remote agent operation failed';
    const upper = message.toUpperCase();

    if (upper.includes('ENOENT') || upper.includes('NOT FOUND')) {
      return new NotFoundException({
        code: 'DEVICE_ITEM_NOT_FOUND',
        messageKey: 'devices.errors.itemNotFound',
        details: { agentError: message },
      });
    }
    if (
      upper.includes('EACCES') ||
      upper.includes('EPERM') ||
      upper.includes('READ_ONLY') ||
      upper.includes('READ-ONLY')
    ) {
      return new ForbiddenException({
        code: 'DEVICE_PERMISSION_DENIED',
        messageKey: 'devices.errors.permissionDenied',
        details: { agentError: message },
      });
    }
    if (
      upper.includes('EXCEEDS MAX') ||
      upper.includes('TOO LARGE') ||
      upper.includes('PAYLOAD_TOO_LARGE')
    ) {
      return new PayloadTooLargeException({
        code: 'DEVICE_FILE_TOO_LARGE',
        messageKey: 'errors.fileTooLarge',
        details: { agentError: message },
      });
    }
    if (
      upper.includes('EISDIR') ||
      upper.includes('ENOTDIR') ||
      upper.includes('EEXIST') ||
      upper.includes('INVALID')
    ) {
      return new BadRequestException({
        code: 'DEVICE_OPERATION_INVALID',
        messageKey: 'devices.errors.operationInvalid',
        details: { agentError: message },
      });
    }

    return new BadGatewayException({
      code: 'DEVICE_AGENT_ERROR',
      messageKey: 'devices.errors.agentError',
      details: { agentError: message },
    });
  }

  private updateConnectionP2PState(
    ctx: ConnectionContext,
    msg: {
      stunEndpoint?: unknown;
      localIps?: unknown;
      e2eSupported?: unknown;
    },
  ): void {
    if (msg.stunEndpoint !== undefined) {
      if (msg.stunEndpoint === null) {
        ctx.stunEndpoint = null;
      } else if (typeof msg.stunEndpoint === 'string') {
        const trimmed = msg.stunEndpoint.trim().slice(0, 128);
        if (!/[\x00-\x1f\x7f]/.test(trimmed)) {
          ctx.stunEndpoint = trimmed || null;
        }
      }
    }

    if (Array.isArray(msg.localIps)) {
      const seen = new Set<string>();
      const sanitized: string[] = [];
      for (const rawIp of msg.localIps) {
        if (sanitized.length >= 16) {
          break;
        }
        if (typeof rawIp !== 'string') {
          continue;
        }
        const trimmed = rawIp.trim().slice(0, 64);
        if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed) || seen.has(trimmed)) {
          continue;
        }
        seen.add(trimmed);
        sanitized.push(trimmed);
      }
      ctx.localIps = sanitized;
    }

    if (typeof msg.e2eSupported === 'boolean') {
      ctx.e2eSupported = msg.e2eSupported;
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
