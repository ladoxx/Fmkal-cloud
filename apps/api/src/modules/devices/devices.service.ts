import * as fsp from 'fs/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, createHmac, randomBytes, randomUUID } from 'crypto';
import {
  DeviceOpStatus,
  DeviceOpType,
  DeviceStatus,
  DeviceStorageMode,
  UserRole,
  type CompleteDevicePairingResponse,
  type CreatePairingCodeResponse,
  type DeviceAllowedRootDto,
  type DeviceBrowseResponse,
  type DeviceFileEntryDto,
  type DevicePublicShareDto,
  type E2EDownloadResponse,
  type E2EUploadChunkResponse,
  type E2EUploadInitResponse,
  type IceServerConfigDto,
  type P2PAnswerResponse,
  type P2PDeviceStatusDto,
  type P2PIceConfigResponse,
  type PendingDeviceOperationDto,
  type PlacementPolicy,
  type PublicDeviceShareInfoDto,
  type ResolveUnifiedTargetResponse,
  type StorageDeviceDto,
  type UnifiedDeviceEntryDto,
  type UnifiedFilesResponse,
  type UnifiedPoolSummaryDto,
  type UnifiedUploadResponse,
  type WritableDeviceTargetDto,
} from '@fmkal/shared';
import type { PassThrough } from 'stream';
import { RedisSecurityService } from '../../common/redis-security.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BillingService } from '../billing/billing.service';
import { CryptoService } from '../security/crypto.service';
import { AgentGatewayService } from './agent-gateway.service';
import type {
  AddDeviceRootDto,
  CompleteDevicePairingDto,
  CreateDeviceShareDto,
  DeviceMkdirDto,
  DeviceMoveDto,
  E2EDownloadDto,
  E2EUploadChunkDto,
  E2EUploadInitDto,
  P2PIceCandidateDto,
  P2POfferDto,
  PublicDeviceShareDownloadDto,
  ResolveUnifiedTargetDto,
  UpdateDeviceDto,
  UpdateDeviceRootDto,
} from './dto/devices.dto';

export interface DeviceRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface DeviceDownloadPayload {
  stream: PassThrough;
  contentDisposition: string;
  totalBytes?: number;
}

export interface DeviceStreamPayload {
  stream: PassThrough;
  contentType: string;
  contentDisposition: string;
  totalBytes?: number;
}

const SAFE_INLINE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
};

const PUBLIC_SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

const PAIRING_CODE_TTL_SEC = 300;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const AUTO_PLACEMENT_FREE_MARGIN_BYTES = 100n * 1024n * 1024n; // 100 MiB
const DEFAULT_STUN_URLS =
  'stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302';
const TURN_CREDENTIAL_TTL_SEC = 3600;
const E2E_UPLOAD_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ACTIVE_E2E_UPLOADS = 500;

interface E2EUploadMeta {
  ownerId: string;
  deviceId: string;
  rootId: string;
  targetRelativePath: string;
  fileName: string;
  totalBytes: number;
  createdAt: number;
}

interface SelectedUploadTarget {
  deviceId: string;
  deviceName: string;
  storageMode: DeviceStorageMode;
  rootId: string;
  rootLabel: string;
  isReadOnly: boolean;
}

type StorageDeviceWithRoots = Prisma.StorageDeviceGetPayload<{
  include: { allowedRoots: true };
}>;

type PendingOperationWithMeta = Prisma.PendingDeviceOperationGetPayload<{
  include: {
    device: { select: { name: true } };
    root: { select: { label: true } };
  };
}>;

type DevicePublicShareWithMeta = Prisma.DevicePublicShareGetPayload<{
  include: {
    device: { select: { name: true } };
    root: { select: { label: true } };
  };
}>;

@Injectable()
export class DevicesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DevicesService.name);
  private readonly drainingDevices = new Set<string>();
  private readonly redrainRequested = new Set<string>();
  private readonly e2eUploadMeta = new Map<string, E2EUploadMeta>();
  private e2eReapTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redisSecurity: RedisSecurityService,
    private readonly configService: ConfigService,
    private readonly agentGateway: AgentGatewayService,
    private readonly crypto: CryptoService,
    private readonly billingService: BillingService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Recover any operations left in RUNNING state if the server crashed/restarted mid-drain
    await this.prisma.pendingDeviceOperation
      .updateMany({
        where: { status: DeviceOpStatus.RUNNING },
        data: { status: DeviceOpStatus.PENDING },
      })
      .catch((err) => {
        this.logger.warn(
          `Failed to recover orphaned RUNNING device operations: ${String(err)}`,
        );
      });

    this.agentGateway.registerOnAuthenticated((deviceId) => {
      void this.drainPendingOperations(deviceId);
    });

    this.e2eReapTimer = setInterval(() => {
      this.reapExpiredE2EUploads();
    }, 60_000);
    this.e2eReapTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.e2eReapTimer) {
      clearInterval(this.e2eReapTimer);
      this.e2eReapTimer = null;
    }
    this.e2eUploadMeta.clear();
  }

  async listDevices(
    currentUser: AuthenticatedUser,
  ): Promise<StorageDeviceDto[]> {
    const devices = await this.prisma.storageDevice.findMany({
      where: { ownerId: currentUser.sub },
      include: {
        allowedRoots: {
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return devices.map((device) => this.toDeviceDto(device));
  }

  getP2PIceConfig(currentUser?: AuthenticatedUser): P2PIceConfigResponse {
    const rawStunUrls =
      this.configService.get<string>('FMKAL_STUN_URLS') ?? DEFAULT_STUN_URLS;
    const stunUrls = rawStunUrls
      .split(',')
      .map((url) => url.trim())
      .filter(Boolean);

    const iceServers: IceServerConfigDto[] = [];
    if (stunUrls.length > 0) {
      iceServers.push({
        urls: stunUrls.length === 1 ? stunUrls[0] : stunUrls,
      });
    }

    const rawTurnUrls =
      this.configService.get<string>('FMKAL_TURN_URLS')?.trim() ?? '';
    const turnSecret =
      this.configService.get<string>('FMKAL_TURN_SECRET')?.trim() ?? '';
    const turnUrls = rawTurnUrls
      .split(',')
      .map((url) => url.trim())
      .filter(Boolean);

    let turnEnabled = false;
    if (turnUrls.length > 0 && turnSecret) {
      const expiresAtUnix =
        Math.floor(Date.now() / 1000) + TURN_CREDENTIAL_TTL_SEC;
      const userPart = currentUser?.sub
        ? currentUser.sub.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
        : 'fmkal';
      const username = `${expiresAtUnix}:${userPart || 'fmkal'}`;
      const credential = createHmac('sha1', turnSecret)
        .update(username)
        .digest('base64');

      iceServers.push({
        urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
        username,
        credential,
      });
      turnEnabled = true;
    }

    return {
      iceServers,
      stunEnabled: stunUrls.length > 0,
      turnEnabled,
      relayFallbackAvailable: true,
    };
  }

  async getDeviceP2PStatus(
    currentUser: AuthenticatedUser,
    deviceId: string,
  ): Promise<P2PDeviceStatusDto> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);
    return this.agentGateway.getDeviceP2PStatus(device.id);
  }

  async negotiateP2POffer(
    currentUser: AuthenticatedUser,
    deviceId: string,
    dto: P2POfferDto,
  ): Promise<P2PAnswerResponse> {
    this.assertNotDemo(currentUser);
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    if (device.status === DeviceStatus.REVOKED || device.revokedAt !== null) {
      throw new BadRequestException({
        code: 'DEVICE_REVOKED',
        messageKey: 'devices.errors.deviceRevoked',
      });
    }

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      throw new ServiceUnavailableException({
        code: 'DEVICE_OFFLINE',
        messageKey: 'devices.errors.deviceOffline',
      });
    }

    const sessionId = randomUUID();
    const iceConfig = this.getP2PIceConfig(currentUser);

    try {
      const result = await this.agentGateway.requestP2POffer(device.id, {
        sessionId,
        sdp: dto.sdp,
        iceCandidates: dto.iceCandidates ?? [],
        iceServers: iceConfig.iceServers,
        clientEphemeralPubKey: dto.clientEphemeralPubKey,
      });

      const stunEndpoint =
        result.stunEndpoint !== undefined
          ? result.stunEndpoint
          : this.agentGateway.getDeviceP2PStatus(device.id).stunEndpoint;

      if (result.ok && result.directSupported && result.sdp) {
        return {
          sessionId,
          deviceId: device.id,
          directSupported: true,
          sdp: result.sdp,
          iceCandidates: result.iceCandidates,
          ...(result.agentEphemeralPubKey
            ? { agentEphemeralPubKey: result.agentEphemeralPubKey }
            : {}),
          stunEndpoint,
          transportMode: 'p2p',
        };
      }

      return {
        sessionId,
        deviceId: device.id,
        directSupported: false,
        iceCandidates: result.iceCandidates,
        ...(result.agentEphemeralPubKey
          ? { agentEphemeralPubKey: result.agentEphemeralPubKey }
          : {}),
        stunEndpoint,
        transportMode: 'relay_fallback',
        reason: result.reason ?? result.error ?? 'AGENT_DIRECT_P2P_UNAVAILABLE',
      };
    } catch (err) {
      this.logger.warn(
        `P2P offer negotiation fell back to relay for device ${device.id}: ${String(err)}`,
      );
      return {
        sessionId,
        deviceId: device.id,
        directSupported: false,
        iceCandidates: [],
        stunEndpoint: this.agentGateway.getDeviceP2PStatus(device.id).stunEndpoint,
        transportMode: 'relay_fallback',
        reason: this.extractSafeOperationError(err),
      };
    }
  }

  async sendP2PIceCandidate(
    currentUser: AuthenticatedUser,
    deviceId: string,
    dto: P2PIceCandidateDto,
  ): Promise<{ forwarded: boolean }> {
    this.assertNotDemo(currentUser);
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    if (device.status === DeviceStatus.REVOKED || device.revokedAt !== null) {
      throw new BadRequestException({
        code: 'DEVICE_REVOKED',
        messageKey: 'devices.errors.deviceRevoked',
      });
    }

    this.agentGateway.forwardP2PIceCandidate(
      device.id,
      dto.sessionId.trim(),
      dto.candidate,
    );

    return { forwarded: true };
  }

  async createPairingCode(
    currentUser: AuthenticatedUser,
    meta: DeviceRequestMeta,
  ): Promise<CreatePairingCodeResponse> {
    if (currentUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }

    const sysCfg = await this.prisma.systemConfig.findUnique({
      where: { id: 'default' },
      select: { agentPairingEnabled: true },
    });
    if (sysCfg && sysCfg.agentPairingEnabled === false) {
      throw new ServiceUnavailableException({
        code: 'AGENT_PAIRING_PAUSED',
        messageKey: 'devices.errors.pairingPaused',
      });
    }

    await this.billingService.assertCanAddDevice(currentUser.sub);

    const code = this.generatePairingCode();
    const codeHash = this.sha256(code);
    const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_SEC * 1000);

    await this.redisSecurity.registerDevicePairingCode(
      codeHash,
      currentUser.sub,
      PAIRING_CODE_TTL_SEC,
    );

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'DEVICE_PAIRING_REQUESTED',
        targetType: 'StorageDevice',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return {
      code,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async pairDevice(
    dto: CompleteDevicePairingDto,
    meta: DeviceRequestMeta,
  ): Promise<CompleteDevicePairingResponse> {
    const normalizedCode = dto.pairingCode.trim().toUpperCase();
    const codeHash = this.sha256(normalizedCode);

    const ownerId = await this.redisSecurity.consumeDevicePairingCode(codeHash);
    if (!ownerId) {
      throw new UnauthorizedException({
        code: 'INVALID_PAIRING_CODE',
        messageKey: 'devices.errors.invalidPairingCode',
      });
    }

    const owner = await this.prisma.user.findUnique({
      where: { id: ownerId },
      select: { id: true, role: true, isActive: true },
    });

    if (!owner || !owner.isActive) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    if (owner.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }

    const name = dto.name.trim();
    const os = dto.os.trim();
    const arch = dto.arch.trim();
    const publicKey = dto.publicKey.trim();
    const agentVersion = dto.agentVersion?.trim() || null;

    if (!name || !os || !arch || publicKey.length < 32) {
      throw new BadRequestException({
        code: 'INVALID_PAIRING_PAYLOAD',
        messageKey: 'errors.invalidInput',
      });
    }

    // Re-verify plan device limit right before persisting to prevent pairing-code TOCTOU bypass
    await this.billingService.assertCanAddDevice(owner.id);

    let device: StorageDeviceWithRoots;
    try {
      device = await this.prisma.storageDevice.create({
        data: {
          ownerId: owner.id,
          name,
          os,
          arch,
          agentVersion,
          publicKey,
          status: DeviceStatus.OFFLINE,
          storageMode: DeviceStorageMode.DISTRIBUTED,
        },
        include: {
          allowedRoots: {
            orderBy: { createdAt: 'asc' },
          },
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'DEVICE_PUBLIC_KEY_EXISTS',
          messageKey: 'devices.errors.publicKeyExists',
        });
      }
      throw error;
    }

    await this.prisma.auditLog.create({
      data: {
        actorId: owner.id,
        action: 'DEVICE_PAIRED',
        targetType: 'StorageDevice',
        targetId: device.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          name: device.name,
          os: device.os,
          arch: device.arch,
        },
      },
    });

    return {
      device: this.toDeviceDto(device),
      serverWsUrl: this.resolveServerWsUrl(),
    };
  }

  async updateDevice(
    currentUser: AuthenticatedUser,
    deviceId: string,
    dto: UpdateDeviceDto,
  ): Promise<StorageDeviceDto> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    if (device.status === DeviceStatus.REVOKED) {
      throw new BadRequestException({
        code: 'DEVICE_REVOKED',
        messageKey: 'devices.errors.deviceRevoked',
      });
    }

    const data: Prisma.StorageDeviceUpdateInput = {};
    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) {
        throw new BadRequestException({
          code: 'INVALID_DEVICE_NAME',
          messageKey: 'devices.errors.invalidName',
        });
      }
      data.name = trimmed;
    }
    if (dto.storageMode !== undefined) {
      data.storageMode = dto.storageMode;
    }

    const updated = await this.prisma.storageDevice.update({
      where: { id: device.id },
      data,
      include: {
        allowedRoots: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    return this.toDeviceDto(updated);
  }

  async revokeDevice(
    currentUser: AuthenticatedUser,
    deviceId: string,
    meta: DeviceRequestMeta,
  ): Promise<StorageDeviceDto> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    const updated = await this.prisma.storageDevice.update({
      where: { id: device.id },
      data: {
        status: DeviceStatus.REVOKED,
        revokedAt: device.revokedAt ?? new Date(),
      },
      include: {
        allowedRoots: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    this.agentGateway.disconnectDevice(device.id, 'REVOKED');
    this.clearE2EUploadsForDevice(device.id);

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'DEVICE_REVOKED',
        targetType: 'StorageDevice',
        targetId: updated.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { name: updated.name },
      },
    });

    return this.toDeviceDto(updated);
  }

  async deleteDevice(
    currentUser: AuthenticatedUser,
    deviceId: string,
    meta: DeviceRequestMeta,
  ): Promise<{ deleted: boolean; deviceId: string }> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    this.agentGateway.disconnectDevice(device.id, 'REVOKED');
    this.clearE2EUploadsForDevice(device.id);

    await this.prisma.storageDevice.delete({
      where: { id: device.id },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'DEVICE_DELETED',
        targetType: 'StorageDevice',
        targetId: device.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { name: device.name },
      },
    });

    return { deleted: true, deviceId: device.id };
  }

  async addAllowedRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    dto: AddDeviceRootDto,
  ): Promise<StorageDeviceDto> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    if (device.status === DeviceStatus.REVOKED) {
      throw new BadRequestException({
        code: 'DEVICE_REVOKED',
        messageKey: 'devices.errors.deviceRevoked',
      });
    }

    const label = dto.label.trim();
    if (!label) {
      throw new BadRequestException({
        code: 'INVALID_ROOT_LABEL',
        messageKey: 'devices.errors.invalidRootLabel',
      });
    }

    const localPath = this.validateLocalPath(dto.localPath);
    const quotaBytes = this.parseQuotaBytes(dto.quotaBytes);

    try {
      await this.prisma.deviceAllowedRoot.create({
        data: {
          deviceId: device.id,
          label,
          localPath,
          isReadOnly: dto.isReadOnly ?? false,
          quotaBytes,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'DEVICE_ROOT_EXISTS',
          messageKey: 'devices.errors.rootAlreadyExists',
        });
      }
      throw error;
    }

    void this.agentGateway.pushAllowedRoots(device.id);

    return this.getOwnedDeviceDto(currentUser.sub, device.id);
  }

  async updateAllowedRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: UpdateDeviceRootDto,
  ): Promise<StorageDeviceDto> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    if (device.status === DeviceStatus.REVOKED) {
      throw new BadRequestException({
        code: 'DEVICE_REVOKED',
        messageKey: 'devices.errors.deviceRevoked',
      });
    }

    const root = await this.prisma.deviceAllowedRoot.findFirst({
      where: { id: rootId, deviceId: device.id },
      select: { id: true },
    });

    if (!root) {
      throw new NotFoundException({
        code: 'DEVICE_ROOT_NOT_FOUND',
        messageKey: 'devices.errors.rootNotFound',
      });
    }

    const data: Prisma.DeviceAllowedRootUpdateInput = {};
    if (dto.label !== undefined) {
      const trimmed = dto.label.trim();
      if (!trimmed) {
        throw new BadRequestException({
          code: 'INVALID_ROOT_LABEL',
          messageKey: 'devices.errors.invalidRootLabel',
        });
      }
      data.label = trimmed;
    }
    if (dto.isReadOnly !== undefined) {
      data.isReadOnly = dto.isReadOnly;
    }
    if (dto.isActive !== undefined) {
      data.isActive = dto.isActive;
    }
    if (dto.quotaBytes !== undefined) {
      data.quotaBytes = this.parseQuotaBytes(dto.quotaBytes);
    }

    await this.prisma.deviceAllowedRoot.update({
      where: { id: root.id },
      data,
    });

    void this.agentGateway.pushAllowedRoots(device.id);

    return this.getOwnedDeviceDto(currentUser.sub, device.id);
  }

  async deleteAllowedRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
  ): Promise<StorageDeviceDto> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    const root = await this.prisma.deviceAllowedRoot.findFirst({
      where: { id: rootId, deviceId: device.id },
      select: { id: true },
    });

    if (!root) {
      throw new NotFoundException({
        code: 'DEVICE_ROOT_NOT_FOUND',
        messageKey: 'devices.errors.rootNotFound',
      });
    }

    await this.prisma.deviceAllowedRoot.delete({
      where: { id: root.id },
    });

    void this.agentGateway.pushAllowedRoots(device.id);

    return this.getOwnedDeviceDto(currentUser.sub, device.id);
  }

  async listRootEntries(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    prefix?: string,
  ): Promise<DeviceFileEntryDto[]> {
    const device = await this.findOwnedDeviceOrThrow(currentUser.sub, deviceId);

    const root = await this.prisma.deviceAllowedRoot.findFirst({
      where: { id: rootId, deviceId: device.id },
      select: { id: true },
    });

    if (!root) {
      throw new NotFoundException({
        code: 'DEVICE_ROOT_NOT_FOUND',
        messageKey: 'devices.errors.rootNotFound',
      });
    }

    let sanitizedPrefix: string | undefined;
    if (prefix !== undefined && prefix.trim() !== '') {
      if (/[\x00-\x1f\x7f]/.test(prefix)) {
        throw new BadRequestException({
          code: 'INVALID_PREFIX',
          messageKey: 'errors.invalidInput',
        });
      }
      const normalized = prefix
        .trim()
        .replace(/\\/g, '/')
        .replace(/\/+/g, '/')
        .replace(/^\/+/, '');
      if (normalized.split('/').some((seg) => seg === '..')) {
        throw new BadRequestException({
          code: 'INVALID_PREFIX',
          messageKey: 'errors.invalidInput',
        });
      }
      if (normalized) {
        sanitizedPrefix = normalized;
      }
    }

    const entries = await this.prisma.deviceFileEntry.findMany({
      where: {
        deviceId: device.id,
        rootId: root.id,
        ...(sanitizedPrefix
          ? { relativePath: { startsWith: sanitizedPrefix } }
          : {}),
      },
      orderBy: [{ isDir: 'desc' }, { relativePath: 'asc' }],
      take: 1000,
    });

    return entries.map((entry) => this.toFileEntryDto(entry));
  }

  async browseRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    rawPath?: string,
  ): Promise<DeviceBrowseResponse> {
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
    );
    const normalizedPath = this.normalizeRelativePath(rawPath, {
      allowEmpty: true,
    });

    const isOnline =
      device.status !== DeviceStatus.REVOKED &&
      device.revokedAt === null &&
      this.agentGateway.isDeviceConnected(device.id);

    if (isOnline) {
      const liveEntries = await this.agentGateway.requestList(
        device.id,
        root.id,
        normalizedPath,
      );
      const nowIso = new Date().toISOString();
      const entries: DeviceFileEntryDto[] = liveEntries.map((entry) => ({
        id: `${root.id}:${entry.relativePath}`,
        deviceId: device.id,
        rootId: root.id,
        relativePath: entry.relativePath,
        name: entry.name,
        isDir: entry.isDir,
        sizeBytes: entry.sizeBytes,
        mtimeMs: entry.mtimeMs,
        sha256: entry.sha256,
        updatedAt: nowIso,
      }));

      return {
        deviceId: device.id,
        rootId: root.id,
        rootLabel: root.label,
        isOnline: true,
        isReadOnly: root.isReadOnly,
        path: normalizedPath,
        entries,
      };
    }

    const prefix = normalizedPath ? `${normalizedPath}/` : '';
    const cachedRows = await this.prisma.deviceFileEntry.findMany({
      where: {
        deviceId: device.id,
        rootId: root.id,
        ...(prefix ? { relativePath: { startsWith: prefix } } : {}),
      },
      orderBy: [{ isDir: 'desc' }, { name: 'asc' }],
      take: 5000,
    });

    const directChildren = cachedRows.filter((row) => {
      const remainder = prefix
        ? row.relativePath.slice(prefix.length)
        : row.relativePath;
      return remainder.length > 0 && !remainder.includes('/');
    });

    return {
      deviceId: device.id,
      rootId: root.id,
      rootLabel: root.label,
      isOnline: false,
      isReadOnly: root.isReadOnly,
      path: normalizedPath,
      entries: directChildren.map((entry) => this.toFileEntryDto(entry)),
    };
  }

  async mkdirInRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: DeviceMkdirDto,
  ): Promise<
    DeviceFileEntryDto & {
      queued?: boolean;
      operation?: PendingDeviceOperationDto;
    }
  > {
    this.assertNotDemo(currentUser);
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true, requireWritable: true },
    );

    const normalizedPath = this.normalizeRelativePath(dto.path, {
      allowEmpty: false,
    });
    this.assertNotInternalPath(normalizedPath);

    const segments = normalizedPath.split('/');
    const name = segments[segments.length - 1] ?? normalizedPath;

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      const op = await this.queuePendingOperation({
        ownerId: currentUser.sub,
        deviceId: device.id,
        rootId: root.id,
        opType: DeviceOpType.MKDIR,
        targetPath: normalizedPath,
        destinationPath: null,
      });

      return {
        id: op.id,
        deviceId: device.id,
        rootId: root.id,
        relativePath: normalizedPath,
        name,
        isDir: true,
        sizeBytes: '0',
        mtimeMs: String(Date.now()),
        sha256: null,
        updatedAt: op.createdAt,
        queued: true,
        operation: op,
      };
    }

    await this.agentGateway.requestMkdir(device.id, root.id, normalizedPath);
    const upserted = await this.applyMkdirCache(
      device.id,
      root.id,
      normalizedPath,
    );

    return {
      ...this.toFileEntryDto(upserted),
      queued: false,
    };
  }

  async moveInRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: DeviceMoveDto,
  ): Promise<{
    moved: boolean;
    fromPath: string;
    toPath: string;
    queued?: boolean;
    operation?: PendingDeviceOperationDto;
  }> {
    this.assertNotDemo(currentUser);
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true, requireWritable: true },
    );

    const fromPath = this.normalizeRelativePath(dto.fromPath, {
      allowEmpty: false,
    });
    const toPath = this.normalizeRelativePath(dto.toPath, {
      allowEmpty: false,
    });

    if (fromPath === toPath || toPath.startsWith(`${fromPath}/`)) {
      throw new BadRequestException({
        code: 'INVALID_MOVE_TARGET',
        messageKey: 'errors.invalidInput',
      });
    }

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      const existing = await this.prisma.deviceFileEntry.findUnique({
        where: {
          rootId_relativePath: {
            rootId: root.id,
            relativePath: fromPath,
          },
        },
        select: {
          mtimeMs: true,
          sizeBytes: true,
          sha256: true,
        },
      });

      const op = await this.queuePendingOperation({
        ownerId: currentUser.sub,
        deviceId: device.id,
        rootId: root.id,
        opType: DeviceOpType.MOVE,
        targetPath: fromPath,
        destinationPath: toPath,
        expectedMtimeMs: existing?.mtimeMs ?? null,
        expectedSizeBytes: existing?.sizeBytes ?? null,
        expectedSha256: existing?.sha256 ?? null,
      });

      return {
        moved: false,
        fromPath,
        toPath,
        queued: true,
        operation: op,
      };
    }

    await this.agentGateway.requestMove(device.id, root.id, fromPath, toPath);
    await this.applyMoveCache(device.id, root.id, fromPath, toPath);

    return { moved: true, fromPath, toPath, queued: false };
  }

  async deleteFromRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    rawPath?: string,
  ): Promise<{
    deleted: boolean;
    path: string;
    queued?: boolean;
    operation?: PendingDeviceOperationDto;
  }> {
    this.assertNotDemo(currentUser);
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true, requireWritable: true },
    );

    const normalizedPath = this.normalizeRelativePath(rawPath, {
      allowEmpty: false,
    });

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      const existing = await this.prisma.deviceFileEntry.findUnique({
        where: {
          rootId_relativePath: {
            rootId: root.id,
            relativePath: normalizedPath,
          },
        },
        select: {
          mtimeMs: true,
          sizeBytes: true,
          sha256: true,
        },
      });

      const op = await this.queuePendingOperation({
        ownerId: currentUser.sub,
        deviceId: device.id,
        rootId: root.id,
        opType: DeviceOpType.DELETE,
        targetPath: normalizedPath,
        destinationPath: null,
        expectedMtimeMs: existing?.mtimeMs ?? null,
        expectedSizeBytes: existing?.sizeBytes ?? null,
        expectedSha256: existing?.sha256 ?? null,
      });

      return {
        deleted: false,
        path: normalizedPath,
        queued: true,
        operation: op,
      };
    }

    await this.agentGateway.requestDelete(device.id, root.id, normalizedPath);
    await this.applyDeleteCache(device.id, root.id, normalizedPath);

    return { deleted: true, path: normalizedPath, queued: false };
  }

  async listOperations(
    currentUser: AuthenticatedUser,
    filters?: { deviceId?: string; status?: string },
  ): Promise<PendingDeviceOperationDto[]> {
    let statusFilter: DeviceOpStatus | undefined;
    if (filters?.status !== undefined && filters.status.trim() !== '') {
      const upper = filters.status.trim().toUpperCase();
      if (!Object.values(DeviceOpStatus).includes(upper as DeviceOpStatus)) {
        throw new BadRequestException({
          code: 'INVALID_OPERATION_STATUS',
          messageKey: 'errors.invalidInput',
        });
      }
      statusFilter = upper as DeviceOpStatus;
    }

    const deviceIdFilter = filters?.deviceId?.trim() || undefined;

    const ops = await this.prisma.pendingDeviceOperation.findMany({
      where: {
        ownerId: currentUser.sub,
        ...(deviceIdFilter ? { deviceId: deviceIdFilter } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      },
      include: {
        device: { select: { name: true } },
        root: { select: { label: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return ops.map((op) => this.toOperationDto(op));
  }

  async cancelOperation(
    currentUser: AuthenticatedUser,
    opId: string,
  ): Promise<PendingDeviceOperationDto> {
    const existing = await this.prisma.pendingDeviceOperation.findFirst({
      where: { id: opId, ownerId: currentUser.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'DEVICE_OP_NOT_FOUND',
        messageKey: 'devices.errors.opNotFound',
      });
    }

    const updated = await this.prisma.pendingDeviceOperation.updateMany({
      where: {
        id: opId,
        ownerId: currentUser.sub,
        status: DeviceOpStatus.PENDING,
      },
      data: {
        status: DeviceOpStatus.CANCELLED,
      },
    });

    if (updated.count === 0) {
      throw new ConflictException({
        code: 'DEVICE_OP_NOT_PENDING',
        messageKey: 'devices.errors.opNotPending',
      });
    }

    const refreshed = await this.prisma.pendingDeviceOperation.findUniqueOrThrow(
      {
        where: { id: opId },
        include: {
          device: { select: { name: true } },
          root: { select: { label: true } },
        },
      },
    );

    return this.toOperationDto(refreshed);
  }

  async deleteOperation(
    currentUser: AuthenticatedUser,
    opId: string,
  ): Promise<{ deleted: boolean; opId: string }> {
    const existing = await this.prisma.pendingDeviceOperation.findFirst({
      where: { id: opId, ownerId: currentUser.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'DEVICE_OP_NOT_FOUND',
        messageKey: 'devices.errors.opNotFound',
      });
    }

    const deleted = await this.prisma.pendingDeviceOperation.deleteMany({
      where: {
        id: opId,
        ownerId: currentUser.sub,
        status: { not: DeviceOpStatus.RUNNING },
      },
    });

    if (deleted.count === 0) {
      throw new ConflictException({
        code: 'DEVICE_OP_RUNNING',
        messageKey: 'devices.errors.opRunning',
      });
    }

    return { deleted: true, opId };
  }

  async drainPendingOperations(deviceId: string): Promise<void> {
    if (this.drainingDevices.has(deviceId)) {
      this.redrainRequested.add(deviceId);
      return;
    }

    this.drainingDevices.add(deviceId);
    let stoppedDueToOffline = false;
    let fetchedFullBatch = false;
    try {
      const pendingOps = await this.prisma.pendingDeviceOperation.findMany({
        where: {
          deviceId,
          status: DeviceOpStatus.PENDING,
        },
        orderBy: { createdAt: 'asc' },
        take: 50,
      });

      if (pendingOps.length === 0) {
        return;
      }
      fetchedFullBatch = pendingOps.length === 50;

      for (const op of pendingOps) {
        const claimed = await this.prisma.pendingDeviceOperation.updateMany({
          where: {
            id: op.id,
            status: DeviceOpStatus.PENDING,
          },
          data: {
            status: DeviceOpStatus.RUNNING,
          },
        });

        if (claimed.count === 0) {
          continue;
        }

        const [device, root] = await Promise.all([
          this.prisma.storageDevice.findUnique({
            where: { id: deviceId },
            include: {
              owner: { select: { id: true, isActive: true } },
            },
          }),
          this.prisma.deviceAllowedRoot.findFirst({
            where: { id: op.rootId, deviceId },
          }),
        ]);

        const authValid = Boolean(
          device &&
            device.owner &&
            device.owner.isActive &&
            device.ownerId === op.ownerId &&
            device.revokedAt === null &&
            device.status !== DeviceStatus.REVOKED &&
            root &&
            root.isActive &&
            !root.isReadOnly,
        );

        if (!authValid) {
          await this.prisma.pendingDeviceOperation.update({
            where: { id: op.id },
            data: {
              status: DeviceOpStatus.FAILED,
              errorMessage: 'AUTHORIZATION_REVOKED',
              executedAt: new Date(),
            },
          });
          continue;
        }

        if (
          device?.status !== DeviceStatus.ONLINE ||
          !this.agentGateway.isDeviceConnected(deviceId)
        ) {
          await this.prisma.pendingDeviceOperation.updateMany({
            where: { id: op.id, status: DeviceOpStatus.RUNNING },
            data: { status: DeviceOpStatus.PENDING },
          });
          stoppedDueToOffline = true;
          break;
        }

        try {
          if (
            op.opType === DeviceOpType.MOVE ||
            op.opType === DeviceOpType.DELETE
          ) {
            const targetParent = this.getParentDir(op.targetPath);
            const parentEntries = await this.agentGateway.requestList(
              deviceId,
              op.rootId,
              targetParent,
            );
            const liveEntry = parentEntries.find(
              (entry) => entry.relativePath === op.targetPath,
            );

            if (!liveEntry) {
              await this.prisma.pendingDeviceOperation.update({
                where: { id: op.id },
                data: {
                  status: DeviceOpStatus.CONFLICT,
                  errorMessage: 'TARGET_MISSING_ON_DEVICE',
                  executedAt: new Date(),
                },
              });
              continue;
            }

            if (
              !liveEntry.isDir &&
              ((op.expectedSizeBytes !== null &&
                BigInt(liveEntry.sizeBytes) !== op.expectedSizeBytes) ||
                (op.expectedMtimeMs !== null &&
                  BigInt(liveEntry.mtimeMs) !== op.expectedMtimeMs) ||
                (op.expectedSha256 !== null &&
                  liveEntry.sha256 !== null &&
                  liveEntry.sha256 !== op.expectedSha256))
            ) {
              await this.prisma.pendingDeviceOperation.update({
                where: { id: op.id },
                data: {
                  status: DeviceOpStatus.CONFLICT,
                  errorMessage: 'TARGET_MODIFIED_ON_DEVICE',
                  executedAt: new Date(),
                },
              });
              continue;
            }

            if (op.opType === DeviceOpType.MOVE) {
              if (!op.destinationPath) {
                await this.prisma.pendingDeviceOperation.update({
                  where: { id: op.id },
                  data: {
                    status: DeviceOpStatus.FAILED,
                    errorMessage: 'INVALID_DESTINATION_PATH',
                    executedAt: new Date(),
                  },
                });
                continue;
              }

              const destParent = this.getParentDir(op.destinationPath);
              const destEntries =
                destParent === targetParent
                  ? parentEntries
                  : await this.agentGateway.requestList(
                      deviceId,
                      op.rootId,
                      destParent,
                    );
              const destExists = destEntries.some(
                (entry) => entry.relativePath === op.destinationPath,
              );

              if (destExists) {
                await this.prisma.pendingDeviceOperation.update({
                  where: { id: op.id },
                  data: {
                    status: DeviceOpStatus.CONFLICT,
                    errorMessage: 'DESTINATION_ALREADY_EXISTS',
                    executedAt: new Date(),
                  },
                });
                continue;
              }
            }
          }

          if (op.opType === DeviceOpType.MKDIR) {
            await this.agentGateway.requestMkdir(
              deviceId,
              op.rootId,
              op.targetPath,
            );
            await this.applyMkdirCache(deviceId, op.rootId, op.targetPath);
          } else if (op.opType === DeviceOpType.MOVE) {
            const destPath = op.destinationPath!;
            await this.agentGateway.requestMove(
              deviceId,
              op.rootId,
              op.targetPath,
              destPath,
            );
            await this.applyMoveCache(
              deviceId,
              op.rootId,
              op.targetPath,
              destPath,
            );
          } else if (op.opType === DeviceOpType.DELETE) {
            await this.agentGateway.requestDelete(
              deviceId,
              op.rootId,
              op.targetPath,
            );
            await this.applyDeleteCache(deviceId, op.rootId, op.targetPath);
          }

          await this.prisma.pendingDeviceOperation.update({
            where: { id: op.id },
            data: {
              status: DeviceOpStatus.APPLIED,
              errorMessage: null,
              executedAt: new Date(),
            },
          });

          await this.prisma.auditLog.create({
            data: {
              actorId: op.ownerId,
              action: 'DEVICE_OP_APPLIED',
              targetType: 'PendingDeviceOperation',
              targetId: op.id,
              metadata: {
                deviceId,
                rootId: op.rootId,
                opType: op.opType,
                targetPath: op.targetPath,
                destinationPath: op.destinationPath,
              },
            },
          });
        } catch (err) {
          if (
            this.isDeviceOfflineError(err) ||
            !this.agentGateway.isDeviceConnected(deviceId)
          ) {
            await this.prisma.pendingDeviceOperation.updateMany({
              where: { id: op.id, status: DeviceOpStatus.RUNNING },
              data: { status: DeviceOpStatus.PENDING },
            });
            stoppedDueToOffline = true;
            break;
          }

          const safeMessage = this.extractSafeOperationError(err);
          await this.prisma.pendingDeviceOperation.update({
            where: { id: op.id },
            data: {
              status: DeviceOpStatus.FAILED,
              errorMessage: safeMessage,
              executedAt: new Date(),
            },
          });
        }
      }
    } catch (error) {
      this.logger.warn(
        `drainPendingOperations failed for device ${deviceId}: ${String(error)}`,
      );
    } finally {
      this.drainingDevices.delete(deviceId);
      const shouldRedrain =
        this.redrainRequested.delete(deviceId) ||
        (fetchedFullBatch && !stoppedDueToOffline);
      if (shouldRedrain && this.agentGateway.isDeviceConnected(deviceId)) {
        void this.drainPendingOperations(deviceId);
      }
    }
  }

  async downloadFromRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    rawPath?: string,
  ): Promise<DeviceDownloadPayload> {
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true },
    );

    const normalizedPath = this.normalizeRelativePath(rawPath, {
      allowEmpty: false,
    });
    this.assertNotInternalPath(normalizedPath);

    const { stream, totalBytes } = await this.agentGateway.openReadStream(
      device.id,
      root.id,
      normalizedPath,
    );

    const segments = normalizedPath.split('/');
    const fileName = segments[segments.length - 1] ?? 'download';

    return {
      stream,
      contentDisposition: this.buildContentDisposition(fileName),
      totalBytes,
    };
  }

  async streamFromRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    rawPath?: string,
  ): Promise<DeviceStreamPayload> {
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true },
    );

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      throw new ServiceUnavailableException({
        code: 'DEVICE_OFFLINE',
        messageKey: 'devices.errors.deviceOffline',
      });
    }

    const normalizedPath = this.normalizeRelativePath(rawPath, {
      allowEmpty: false,
    });
    this.assertNotInternalPath(normalizedPath);

    const segments = normalizedPath.split('/');
    const fileName = segments[segments.length - 1] ?? 'file';
    const safeMime = this.detectSafeInlineMimeType(fileName);

    const { stream, totalBytes } = await this.agentGateway.openReadStream(
      device.id,
      root.id,
      normalizedPath,
    );

    if (safeMime) {
      return {
        stream,
        contentType: safeMime,
        contentDisposition: this.buildContentDisposition(fileName, 'inline'),
        totalBytes,
      };
    }

    return {
      stream,
      contentType: 'application/octet-stream',
      contentDisposition: this.buildContentDisposition(fileName, 'attachment'),
      totalBytes,
    };
  }

  async listDeviceShares(
    currentUser: AuthenticatedUser,
  ): Promise<DevicePublicShareDto[]> {
    const shares = await this.prisma.devicePublicShare.findMany({
      where: { ownerId: currentUser.sub },
      include: {
        device: { select: { name: true } },
        root: { select: { label: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    return shares.map((share) => this.toDeviceShareDto(share));
  }

  async createDeviceShare(
    currentUser: AuthenticatedUser,
    dto: CreateDeviceShareDto,
    meta: DeviceRequestMeta,
  ): Promise<DevicePublicShareDto> {
    this.assertNotDemo(currentUser);
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      dto.deviceId,
      dto.rootId,
      { requireNotRevoked: true },
    );

    const normalizedPath = this.normalizeRelativePath(dto.relativePath, {
      allowEmpty: false,
    });
    this.assertNotInternalPath(normalizedPath);

    const segments = normalizedPath.split('/');
    const fileName = segments[segments.length - 1] ?? 'download';

    const rawPassword = dto.password?.trim() ?? '';
    const usesAdvancedShareControls =
      rawPassword.length > 0 ||
      dto.expiresInHours !== undefined ||
      dto.maxDownloads !== undefined;
    if (usesAdvancedShareControls) {
      await this.billingService.assertFeature(
        currentUser.sub,
        'advancedSharing',
        'billing.errors.advancedSharingRequired',
      );
    }

    const passwordHash = rawPassword
      ? await this.crypto.hashSecret(rawPassword)
      : null;

    const expiresAt =
      dto.expiresInHours !== undefined
        ? new Date(Date.now() + dto.expiresInHours * 3_600_000)
        : null;

    const token = randomBytes(24).toString('base64url');

    const created = await this.prisma.devicePublicShare.create({
      data: {
        ownerId: currentUser.sub,
        deviceId: device.id,
        rootId: root.id,
        relativePath: normalizedPath,
        fileName,
        token,
        passwordHash,
        expiresAt,
        maxDownloads: dto.maxDownloads ?? null,
      },
      include: {
        device: { select: { name: true } },
        root: { select: { label: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'DEVICE_SHARE_CREATED',
        targetType: 'DevicePublicShare',
        targetId: created.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          deviceId: device.id,
          rootId: root.id,
          fileName: created.fileName,
          hasPassword: Boolean(passwordHash),
          expiresAt: expiresAt ? expiresAt.toISOString() : null,
          maxDownloads: created.maxDownloads,
        },
      },
    });

    return this.toDeviceShareDto(created);
  }

  async deleteDeviceShare(
    currentUser: AuthenticatedUser,
    shareId: string,
    meta: DeviceRequestMeta,
  ): Promise<{ deleted: boolean; shareId: string }> {
    const existing = await this.prisma.devicePublicShare.findFirst({
      where: { id: shareId, ownerId: currentUser.sub },
      select: {
        id: true,
        deviceId: true,
        rootId: true,
        fileName: true,
      },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'DEVICE_SHARE_NOT_FOUND',
        messageKey: 'devices.errors.shareNotFound',
      });
    }

    await this.prisma.devicePublicShare.delete({
      where: { id: existing.id },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'DEVICE_SHARE_REVOKED',
        targetType: 'DevicePublicShare',
        targetId: existing.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          deviceId: existing.deviceId,
          rootId: existing.rootId,
          fileName: existing.fileName,
        },
      },
    });

    return { deleted: true, shareId: existing.id };
  }

  async getPublicDeviceShareInfo(
    rawToken: string,
  ): Promise<PublicDeviceShareInfoDto> {
    const share = await this.findValidPublicShareOrThrow(rawToken);
    return {
      fileName: share.fileName,
      isOnline: this.agentGateway.isDeviceConnected(share.device.id),
      requiresPassword: share.passwordHash !== null,
      expiresAt: share.expiresAt ? share.expiresAt.toISOString() : null,
      remainingDownloads:
        share.maxDownloads !== null
          ? Math.max(0, share.maxDownloads - share.downloadCount)
          : null,
    };
  }

  async downloadPublicDeviceShare(
    rawToken: string,
    dto?: PublicDeviceShareDownloadDto,
  ): Promise<DeviceDownloadPayload> {
    const share = await this.findValidPublicShareOrThrow(rawToken);
    this.assertNotInternalPath(share.relativePath);

    if (share.passwordHash !== null) {
      const providedPassword = dto?.password ?? '';
      const valid = await this.crypto.verifySecret(
        share.passwordHash,
        providedPassword,
      );
      if (!valid) {
        throw new UnauthorizedException({
          code: 'INVALID_SHARE_PASSWORD',
          messageKey: 'devices.errors.invalidSharePassword',
        });
      }
    }

    if (!this.agentGateway.isDeviceConnected(share.device.id)) {
      throw new ServiceUnavailableException({
        code: 'DEVICE_OFFLINE',
        messageKey: 'devices.errors.deviceOffline',
      });
    }

    const now = new Date();
    const updated = await this.prisma.devicePublicShare.updateMany({
      where: {
        id: share.id,
        isActive: true,
        AND: [
          { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
          ...(share.maxDownloads !== null
            ? [{ downloadCount: { lt: share.maxDownloads } }]
            : []),
        ],
      },
      data: {
        downloadCount: { increment: 1 },
      },
    });

    if (updated.count === 0) {
      throw new GoneException({
        code: 'DEVICE_SHARE_EXPIRED',
        messageKey: 'devices.errors.shareExpired',
      });
    }

    try {
      const { stream, totalBytes } = await this.agentGateway.openReadStream(
        share.device.id,
        share.root.id,
        share.relativePath,
      );

      return {
        stream,
        contentDisposition: this.buildContentDisposition(
          share.fileName,
          'attachment',
        ),
        totalBytes,
      };
    } catch (err) {
      await this.prisma.devicePublicShare
        .updateMany({
          where: { id: share.id, downloadCount: { gt: 0 } },
          data: { downloadCount: { decrement: 1 } },
        })
        .catch(() => undefined);
      throw err;
    }
  }

  async uploadToRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    rawFolderPath: string | undefined,
    file: Express.Multer.File | undefined,
  ): Promise<DeviceFileEntryDto> {
    this.assertNotDemo(currentUser);
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true, requireWritable: true },
    );

    const hasTempFile = Boolean(file?.path);
    const hasMemoryBuf = Boolean(file && Buffer.isBuffer(file.buffer));
    if (!file || (!hasTempFile && !hasMemoryBuf)) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        messageKey: 'errors.invalidInput',
      });
    }

    const folderPath = this.normalizeRelativePath(rawFolderPath, {
      allowEmpty: true,
    });
    const safeFileName = this.sanitizeUploadFileName(file.originalname);
    const targetPath = this.normalizeRelativePath(
      folderPath ? `${folderPath}/${safeFileName}` : safeFileName,
      { allowEmpty: false },
    );

    let writeResult;
    try {
      writeResult = file.path
        ? await this.agentGateway.writeFileToAgent(
            device.id,
            root.id,
            targetPath,
            file.path,
            file.size,
          )
        : await this.agentGateway.writeBufferToAgent(
            device.id,
            root.id,
            targetPath,
            file.buffer,
          );
    } finally {
      if (file.path) {
        await fsp.unlink(file.path).catch(() => undefined);
      }
    }

    const upserted = await this.prisma.deviceFileEntry.upsert({
      where: {
        rootId_relativePath: {
          rootId: root.id,
          relativePath: targetPath,
        },
      },
      create: {
        deviceId: device.id,
        rootId: root.id,
        relativePath: targetPath,
        name: safeFileName,
        isDir: false,
        sizeBytes: BigInt(writeResult.sizeBytes),
        mtimeMs: BigInt(writeResult.mtimeMs),
        sha256: writeResult.sha256,
      },
      update: {
        name: safeFileName,
        isDir: false,
        sizeBytes: BigInt(writeResult.sizeBytes),
        mtimeMs: BigInt(writeResult.mtimeMs),
        sha256: writeResult.sha256,
      },
    });

    return this.toFileEntryDto(upserted);
  }

  async e2eDownloadFromRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: E2EDownloadDto,
  ): Promise<E2EDownloadResponse> {
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true },
    );

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      throw new ServiceUnavailableException({
        code: 'DEVICE_OFFLINE',
        messageKey: 'devices.errors.deviceOffline',
      });
    }

    const normalizedPath = this.normalizeRelativePath(dto.path, {
      allowEmpty: false,
    });
    this.assertNotInternalPath(normalizedPath);

    const result = await this.agentGateway.requestE2ERead(
      device.id,
      root.id,
      normalizedPath,
      dto.clientEphemeralPubKey.trim(),
    );

    const segments = normalizedPath.split('/');
    const fileName = segments[segments.length - 1] ?? 'download';

    return {
      sessionId: result.sessionId,
      fileName,
      agentEphemeralPubKey: result.agentEphemeralPubKey,
      totalBytes: result.totalBytes,
      sha256: result.sha256,
      chunks: result.chunks,
    };
  }

  async e2eUploadInit(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: E2EUploadInitDto,
  ): Promise<E2EUploadInitResponse> {
    this.assertNotDemo(currentUser);
    const { device, root } = await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true, requireWritable: true },
    );

    if (!this.agentGateway.isDeviceConnected(device.id)) {
      throw new ServiceUnavailableException({
        code: 'DEVICE_OFFLINE',
        messageKey: 'devices.errors.deviceOffline',
      });
    }

    this.reapExpiredE2EUploads();
    if (this.e2eUploadMeta.size >= MAX_ACTIVE_E2E_UPLOADS) {
      throw new ServiceUnavailableException({
        code: 'TOO_MANY_E2E_UPLOADS',
        messageKey: 'devices.errors.tooManyUploads',
      });
    }

    const folderPath = this.normalizeRelativePath(dto.path, {
      allowEmpty: true,
    });
    const safeFileName = this.sanitizeUploadFileName(dto.fileName);
    const targetRelativePath = this.normalizeRelativePath(
      folderPath ? `${folderPath}/${safeFileName}` : safeFileName,
      { allowEmpty: false },
    );

    const started = await this.agentGateway.requestE2EWriteStart(
      device.id,
      root.id,
      targetRelativePath,
      dto.totalBytes,
      dto.clientEphemeralPubKey.trim(),
    );

    this.e2eUploadMeta.set(started.uploadId, {
      ownerId: currentUser.sub,
      deviceId: device.id,
      rootId: root.id,
      targetRelativePath,
      fileName: safeFileName,
      totalBytes: dto.totalBytes,
      createdAt: Date.now(),
    });

    return {
      uploadId: started.uploadId,
      agentEphemeralPubKey: started.agentEphemeralPubKey,
      targetRelativePath,
    };
  }

  async e2eUploadChunk(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: E2EUploadChunkDto,
  ): Promise<E2EUploadChunkResponse> {
    this.assertNotDemo(currentUser);
    this.reapExpiredE2EUploads();

    const meta = this.e2eUploadMeta.get(dto.uploadId);
    if (
      !meta ||
      meta.ownerId !== currentUser.sub ||
      meta.deviceId !== deviceId ||
      meta.rootId !== rootId
    ) {
      throw new NotFoundException({
        code: 'E2E_UPLOAD_NOT_FOUND',
        messageKey: 'devices.errors.e2eUploadNotFound',
      });
    }

    await this.findOwnedDeviceAndActiveRoot(
      currentUser.sub,
      deviceId,
      rootId,
      { requireNotRevoked: true, requireWritable: true },
    );

    const ack = await this.agentGateway.requestE2EWriteChunk(
      deviceId,
      dto.uploadId,
      dto.seq,
      dto.nonceB64,
      dto.ciphertextB64,
      dto.done,
    );

    if (dto.done) {
      this.e2eUploadMeta.delete(dto.uploadId);

      const sizeBytes =
        ack.sizeBytes !== undefined
          ? BigInt(ack.sizeBytes)
          : BigInt(meta.totalBytes);
      const mtimeMs =
        ack.mtimeMs !== undefined
          ? BigInt(ack.mtimeMs)
          : BigInt(Date.now());
      const sha256 = ack.sha256 ?? null;

      const upserted = await this.prisma.deviceFileEntry.upsert({
        where: {
          rootId_relativePath: {
            rootId,
            relativePath: meta.targetRelativePath,
          },
        },
        create: {
          deviceId,
          rootId,
          relativePath: meta.targetRelativePath,
          name: meta.fileName,
          isDir: false,
          sizeBytes,
          mtimeMs,
          sha256,
        },
        update: {
          name: meta.fileName,
          isDir: false,
          sizeBytes,
          mtimeMs,
          sha256,
        },
      });

      return {
        ok: true,
        done: true,
        entry: this.toFileEntryDto(upserted),
      };
    }

    meta.createdAt = Date.now();
    return {
      ok: true,
      done: false,
    };
  }

  private reapExpiredE2EUploads(): void {
    const now = Date.now();
    for (const [uploadId, meta] of this.e2eUploadMeta.entries()) {
      if (now - meta.createdAt > E2E_UPLOAD_TTL_MS) {
        this.e2eUploadMeta.delete(uploadId);
      }
    }
  }

  private clearE2EUploadsForDevice(deviceId: string): void {
    for (const [uploadId, meta] of this.e2eUploadMeta.entries()) {
      if (meta.deviceId === deviceId) {
        this.e2eUploadMeta.delete(uploadId);
      }
    }
  }

  async listUnifiedFiles(
    currentUser: AuthenticatedUser,
    query: {
      search?: string;
      deviceId?: string;
      kind?: 'all' | 'files' | 'folders';
    },
  ): Promise<UnifiedFilesResponse> {
    const devices = await this.prisma.storageDevice.findMany({
      where: {
        ownerId: currentUser.sub,
        status: { not: DeviceStatus.REVOKED },
        revokedAt: null,
      },
      include: {
        allowedRoots: {
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    let onlineDevices = 0;
    let totalBytesSum = 0n;
    let freeBytesSum = 0n;

    const deviceMap = new Map<
      string,
      {
        device: StorageDeviceWithRoots;
        isOnline: boolean;
      }
    >();
    const rootMap = new Map<
      string,
      {
        id: string;
        deviceId: string;
        label: string;
        isReadOnly: boolean;
      }
    >();
    const writableCandidates: Array<{
      target: WritableDeviceTargetDto;
      storageMode: DeviceStorageMode;
      freeBytes: bigint | null;
    }> = [];

    for (const device of devices) {
      const isOnline = this.agentGateway.isDeviceConnected(device.id);
      if (isOnline) {
        onlineDevices += 1;
      }
      if (device.totalBytes !== null) {
        totalBytesSum += device.totalBytes;
      }
      if (device.freeBytes !== null) {
        freeBytesSum += device.freeBytes;
      }

      deviceMap.set(device.id, { device, isOnline });

      for (const root of device.allowedRoots) {
        rootMap.set(root.id, {
          id: root.id,
          deviceId: device.id,
          label: root.label,
          isReadOnly: root.isReadOnly,
        });

        if (isOnline && !root.isReadOnly) {
          writableCandidates.push({
            target: {
              deviceId: device.id,
              deviceName: device.name,
              rootId: root.id,
              rootLabel: root.label,
              freeBytes:
                device.freeBytes !== null ? device.freeBytes.toString() : null,
              totalBytes:
                device.totalBytes !== null ? device.totalBytes.toString() : null,
              storageMode: device.storageMode as DeviceStorageMode,
            },
            storageMode: device.storageMode as DeviceStorageMode,
            freeBytes: device.freeBytes,
          });
        }
      }
    }

    writableCandidates.sort((a, b) => {
      const rankDiff =
        this.getStorageModeRank(a.storageMode) -
        this.getStorageModeRank(b.storageMode);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      const aFree = a.freeBytes ?? -1n;
      const bFree = b.freeBytes ?? -1n;
      if (bFree > aFree) return 1;
      if (bFree < aFree) return -1;
      return a.target.deviceName.localeCompare(b.target.deviceName);
    });

    const summary: UnifiedPoolSummaryDto = {
      totalDevices: devices.length,
      onlineDevices,
      totalBytes: totalBytesSum.toString(),
      freeBytes: freeBytesSum.toString(),
      writableTargets: writableCandidates.map((item) => item.target),
    };

    const filterDeviceId = query.deviceId?.trim() || undefined;
    let targetDeviceIds: string[];
    if (filterDeviceId) {
      targetDeviceIds = deviceMap.has(filterDeviceId) ? [filterDeviceId] : [];
    } else {
      targetDeviceIds = devices.map((d) => d.id);
    }

    const activeRootIds = Array.from(rootMap.values())
      .filter((r) => targetDeviceIds.includes(r.deviceId))
      .map((r) => r.id);

    if (targetDeviceIds.length === 0 || activeRootIds.length === 0) {
      return { summary, entries: [] };
    }

    const trimmedSearch = query.search?.trim() || undefined;
    const where: Prisma.DeviceFileEntryWhereInput = {
      deviceId: { in: targetDeviceIds },
      rootId: { in: activeRootIds },
    };

    if (query.kind === 'files') {
      where.isDir = false;
    } else if (query.kind === 'folders') {
      where.isDir = true;
    }

    if (trimmedSearch) {
      where.OR = [
        { name: { contains: trimmedSearch, mode: 'insensitive' } },
        { relativePath: { contains: trimmedSearch, mode: 'insensitive' } },
      ];
    }

    const rows = await this.prisma.deviceFileEntry.findMany({
      where,
      orderBy: [{ isDir: 'desc' }, { mtimeMs: 'desc' }],
      take: 1000,
    });

    const entries: UnifiedDeviceEntryDto[] = [];
    for (const row of rows) {
      const deviceInfo = deviceMap.get(row.deviceId);
      const rootInfo = rootMap.get(row.rootId);
      if (!deviceInfo || !rootInfo) {
        continue;
      }

      entries.push({
        entryId: row.id,
        deviceId: deviceInfo.device.id,
        deviceName: deviceInfo.device.name,
        deviceStatus: deviceInfo.isOnline
          ? DeviceStatus.ONLINE
          : DeviceStatus.OFFLINE,
        storageMode: deviceInfo.device.storageMode as DeviceStorageMode,
        rootId: rootInfo.id,
        rootLabel: rootInfo.label,
        isReadOnly: rootInfo.isReadOnly,
        relativePath: row.relativePath,
        name: row.name,
        isDir: row.isDir,
        sizeBytes: row.sizeBytes.toString(),
        mtimeMs: row.mtimeMs.toString(),
        sha256: row.sha256,
      });
    }

    return { summary, entries };
  }

  async selectUploadTarget(
    ownerId: string,
    options: {
      policy: PlacementPolicy;
      deviceId?: string;
      rootId?: string;
      fileSizeBytes: number;
    },
  ): Promise<SelectedUploadTarget> {
    if (options.policy === 'MANUAL') {
      const deviceId = options.deviceId?.trim();
      const rootId = options.rootId?.trim();

      if (!deviceId || !rootId) {
        throw new BadRequestException({
          code: 'MANUAL_TARGET_REQUIRED',
          messageKey: 'devices.errors.manualTargetRequired',
        });
      }

      const device = await this.prisma.storageDevice.findFirst({
        where: { id: deviceId, ownerId },
        select: {
          id: true,
          name: true,
          status: true,
          storageMode: true,
          revokedAt: true,
        },
      });

      if (!device) {
        throw new NotFoundException({
          code: 'DEVICE_NOT_FOUND',
          messageKey: 'devices.errors.deviceNotFound',
        });
      }

      if (device.status === DeviceStatus.REVOKED || device.revokedAt !== null) {
        throw new BadRequestException({
          code: 'DEVICE_REVOKED',
          messageKey: 'devices.errors.deviceRevoked',
        });
      }

      if (!this.agentGateway.isDeviceConnected(device.id)) {
        throw new ServiceUnavailableException({
          code: 'DEVICE_OFFLINE',
          messageKey: 'devices.errors.deviceOffline',
        });
      }

      const root = await this.prisma.deviceAllowedRoot.findFirst({
        where: { id: rootId, deviceId: device.id, isActive: true },
        select: { id: true, label: true, isReadOnly: true },
      });

      if (!root) {
        throw new NotFoundException({
          code: 'DEVICE_ROOT_NOT_FOUND',
          messageKey: 'devices.errors.rootNotFound',
        });
      }

      if (root.isReadOnly) {
        throw new ForbiddenException({
          code: 'DEVICE_ROOT_READ_ONLY',
          messageKey: 'devices.errors.rootReadOnly',
        });
      }

      return {
        deviceId: device.id,
        deviceName: device.name,
        storageMode: device.storageMode as DeviceStorageMode,
        rootId: root.id,
        rootLabel: root.label,
        isReadOnly: root.isReadOnly,
      };
    }

    // AUTO placement engine is a Pro / Family feature (SUPER_ADMIN exempt)
    await this.billingService.assertFeature(
      ownerId,
      'autoStoragePlacement',
      'billing.errors.autoPlacementRequired',
    );

    const devices = await this.prisma.storageDevice.findMany({
      where: {
        ownerId,
        status: { not: DeviceStatus.REVOKED },
        revokedAt: null,
      },
      include: {
        allowedRoots: {
          where: { isActive: true, isReadOnly: false },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    const onlineCandidates: Array<{
      target: SelectedUploadTarget;
      freeBytes: bigint | null;
    }> = [];

    for (const device of devices) {
      if (!this.agentGateway.isDeviceConnected(device.id)) {
        continue;
      }

      for (const root of device.allowedRoots) {
        onlineCandidates.push({
          target: {
            deviceId: device.id,
            deviceName: device.name,
            storageMode: device.storageMode as DeviceStorageMode,
            rootId: root.id,
            rootLabel: root.label,
            isReadOnly: root.isReadOnly,
          },
          freeBytes: device.freeBytes,
        });
      }
    }

    if (onlineCandidates.length === 0) {
      throw new ServiceUnavailableException({
        code: 'NO_WRITABLE_DEVICE_ONLINE',
        messageKey: 'devices.errors.noWritableDeviceOnline',
      });
    }

    const requiredBytes = BigInt(Math.max(0, Math.trunc(options.fileSizeBytes)));
    const preferredThreshold = requiredBytes + AUTO_PLACEMENT_FREE_MARGIN_BYTES;

    const preferred = onlineCandidates.filter(
      (c) => c.freeBytes === null || c.freeBytes >= preferredThreshold,
    );
    const eligible =
      preferred.length > 0
        ? preferred
        : onlineCandidates.filter(
            (c) => c.freeBytes === null || c.freeBytes >= requiredBytes,
          );

    if (eligible.length === 0) {
      throw new ServiceUnavailableException({
        code: 'NO_WRITABLE_DEVICE_ONLINE',
        messageKey: 'devices.errors.noWritableDeviceOnline',
      });
    }

    eligible.sort((a, b) => {
      const rankDiff =
        this.getStorageModeRank(a.target.storageMode) -
        this.getStorageModeRank(b.target.storageMode);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      const aFree = a.freeBytes ?? -1n;
      const bFree = b.freeBytes ?? -1n;
      if (bFree > aFree) return 1;
      if (bFree < aFree) return -1;
      return a.target.deviceName.localeCompare(b.target.deviceName);
    });

    return eligible[0].target;
  }

  async resolveUnifiedTarget(
    currentUser: AuthenticatedUser,
    dto: ResolveUnifiedTargetDto,
  ): Promise<ResolveUnifiedTargetResponse> {
    this.assertNotDemo(currentUser);

    const target = await this.selectUploadTarget(currentUser.sub, {
      policy: dto.policy,
      deviceId: dto.deviceId,
      rootId: dto.rootId,
      fileSizeBytes: dto.fileSizeBytes,
    });

    return {
      policy: dto.policy,
      deviceId: target.deviceId,
      deviceName: target.deviceName,
      rootId: target.rootId,
      rootLabel: target.rootLabel,
    };
  }

  async uploadUnifiedFile(
    currentUser: AuthenticatedUser,
    file: Express.Multer.File | undefined,
    options: {
      policy?: string;
      deviceId?: string;
      rootId?: string;
      path?: string;
    },
  ): Promise<UnifiedUploadResponse> {
    this.assertNotDemo(currentUser);

    const hasTempFile = Boolean(file?.path);
    const hasMemoryBuf = Boolean(file && Buffer.isBuffer(file.buffer));
    if (!file || (!hasTempFile && !hasMemoryBuf)) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        messageKey: 'errors.invalidInput',
      });
    }

    const rawPolicy = (options.policy?.trim().toUpperCase() || 'AUTO') as string;
    if (rawPolicy !== 'AUTO' && rawPolicy !== 'MANUAL') {
      if (file.path) {
        await fsp.unlink(file.path).catch(() => undefined);
      }
      throw new BadRequestException({
        code: 'INVALID_PLACEMENT_POLICY',
        messageKey: 'errors.invalidInput',
      });
    }
    const policy: PlacementPolicy = rawPolicy;

    let target: SelectedUploadTarget;
    try {
      target = await this.selectUploadTarget(currentUser.sub, {
        policy,
        deviceId: options.deviceId,
        rootId: options.rootId,
        fileSizeBytes: file.size ?? (file.buffer ? file.buffer.length : 0),
      });
    } catch (err) {
      if (file.path) {
        await fsp.unlink(file.path).catch(() => undefined);
      }
      throw err;
    }

    const uploaded = await this.uploadToRoot(
      currentUser,
      target.deviceId,
      target.rootId,
      options.path,
      file,
    );

    const entry: UnifiedDeviceEntryDto = {
      entryId: uploaded.id,
      deviceId: target.deviceId,
      deviceName: target.deviceName,
      deviceStatus: DeviceStatus.ONLINE,
      storageMode: target.storageMode,
      rootId: target.rootId,
      rootLabel: target.rootLabel,
      isReadOnly: target.isReadOnly,
      relativePath: uploaded.relativePath,
      name: uploaded.name,
      isDir: uploaded.isDir,
      sizeBytes: uploaded.sizeBytes,
      mtimeMs: uploaded.mtimeMs,
      sha256: uploaded.sha256,
    };

    return {
      entry,
      policy,
      selectedDeviceId: target.deviceId,
      selectedDeviceName: target.deviceName,
      selectedRootId: target.rootId,
      selectedRootLabel: target.rootLabel,
    };
  }

  private getStorageModeRank(mode: DeviceStorageMode): number {
    switch (mode) {
      case DeviceStorageMode.DISTRIBUTED:
        return 0;
      case DeviceStorageMode.SYNC:
        return 1;
      case DeviceStorageMode.DEVICE_ONLY:
      default:
        return 2;
    }
  }

  private assertNotDemo(currentUser: AuthenticatedUser): void {
    if (currentUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }
  }

  private async findOwnedDeviceAndActiveRoot(
    ownerId: string,
    deviceId: string,
    rootId: string,
    options?: { requireNotRevoked?: boolean; requireWritable?: boolean },
  ): Promise<{
    device: { id: string; name: string; status: string; revokedAt: Date | null };
    root: { id: string; label: string; isReadOnly: boolean; isActive: boolean };
  }> {
    const device = await this.findOwnedDeviceOrThrow(ownerId, deviceId);

    if (
      options?.requireNotRevoked &&
      (device.status === DeviceStatus.REVOKED || device.revokedAt !== null)
    ) {
      throw new BadRequestException({
        code: 'DEVICE_REVOKED',
        messageKey: 'devices.errors.deviceRevoked',
      });
    }

    const root = await this.prisma.deviceAllowedRoot.findFirst({
      where: { id: rootId, deviceId: device.id, isActive: true },
      select: { id: true, label: true, isReadOnly: true, isActive: true },
    });

    if (!root) {
      throw new NotFoundException({
        code: 'DEVICE_ROOT_NOT_FOUND',
        messageKey: 'devices.errors.rootNotFound',
      });
    }

    if (options?.requireWritable && root.isReadOnly) {
      throw new ForbiddenException({
        code: 'DEVICE_ROOT_READ_ONLY',
        messageKey: 'devices.errors.rootReadOnly',
      });
    }

    return { device, root };
  }

  private normalizeRelativePath(
    rawPath: string | undefined,
    options: { allowEmpty: boolean },
  ): string {
    if (rawPath === undefined || rawPath === '') {
      if (options.allowEmpty) {
        return '';
      }
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    if (/[\x00-\x1f\x7f]/.test(rawPath)) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    const trimmed = rawPath.trim();
    if (!trimmed) {
      if (options.allowEmpty) {
        return '';
      }
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    if (
      trimmed.startsWith('/') ||
      trimmed.startsWith('\\') ||
      /^[A-Za-z]:/.test(trimmed)
    ) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    const normalized = trimmed
      .replace(/\\/g, '/')
      .replace(/\/+/g, '/')
      .replace(/\/+$/, '');

    if (!normalized) {
      if (options.allowEmpty) {
        return '';
      }
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    if (normalized.length > 1024) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    const segments = normalized.split('/');
    if (
      segments.some(
        (seg) =>
          seg === '' ||
          seg === '.' ||
          seg === '..' ||
          /^[A-Za-z]:/.test(seg),
      )
    ) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    return normalized;
  }

  private sanitizeUploadFileName(rawName: string): string {
    if (!rawName || /[\x00-\x1f\x7f]/.test(rawName)) {
      throw new BadRequestException({
        code: 'INVALID_FILENAME',
        messageKey: 'errors.invalidInput',
      });
    }

    const parts = rawName.split(/[/\\]+/).filter((part) => part.length > 0);
    const baseName = (parts[parts.length - 1] ?? '').trim();

    if (
      !baseName ||
      baseName === '.' ||
      baseName === '..' ||
      baseName.length > 255 ||
      /^[A-Za-z]:/.test(baseName) ||
      /[<>:"|?*]/.test(baseName)
    ) {
      throw new BadRequestException({
        code: 'INVALID_FILENAME',
        messageKey: 'errors.invalidInput',
      });
    }

    return baseName;
  }

  private buildContentDisposition(
    fileName: string,
    disposition: 'attachment' | 'inline' = 'attachment',
  ): string {
    const asciiFallback =
      fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') ||
      'download';
    const encoded = encodeURIComponent(fileName).replace(
      /['()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
  }

  private assertNotInternalPath(normalizedPath: string): void {
    const segments = normalizedPath.split('/');
    const hasBlockedSegment = segments.some((seg) => {
      const lower = seg.toLowerCase();
      return lower === '.vault' || lower.startsWith('.fmkal.tmp.');
    });
    if (hasBlockedSegment) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }
  }

  private detectSafeInlineMimeType(fileName: string): string | null {
    const lastDot = fileName.lastIndexOf('.');
    if (lastDot <= 0 || lastDot === fileName.length - 1) {
      return null;
    }
    const ext = fileName.slice(lastDot + 1).toLowerCase();
    return SAFE_INLINE_MIME_BY_EXT[ext] ?? null;
  }

  private async findValidPublicShareOrThrow(rawToken: string) {
    const token = rawToken?.trim() ?? '';
    if (!PUBLIC_SHARE_TOKEN_RE.test(token)) {
      throw new NotFoundException({
        code: 'DEVICE_SHARE_NOT_FOUND',
        messageKey: 'devices.errors.shareNotFound',
      });
    }

    const share = await this.prisma.devicePublicShare.findUnique({
      where: { token },
      include: {
        device: {
          select: {
            id: true,
            status: true,
            revokedAt: true,
          },
        },
        root: {
          select: {
            id: true,
            isActive: true,
          },
        },
      },
    });

    if (
      !share ||
      !share.isActive ||
      !share.device ||
      share.device.status === DeviceStatus.REVOKED ||
      share.device.revokedAt !== null ||
      !share.root ||
      !share.root.isActive
    ) {
      throw new NotFoundException({
        code: 'DEVICE_SHARE_NOT_FOUND',
        messageKey: 'devices.errors.shareNotFound',
      });
    }

    if (share.expiresAt !== null && share.expiresAt.getTime() <= Date.now()) {
      throw new GoneException({
        code: 'DEVICE_SHARE_EXPIRED',
        messageKey: 'devices.errors.shareExpired',
      });
    }

    if (
      share.maxDownloads !== null &&
      share.downloadCount >= share.maxDownloads
    ) {
      throw new GoneException({
        code: 'DEVICE_SHARE_LIMIT_REACHED',
        messageKey: 'devices.errors.shareLimitReached',
      });
    }

    return share;
  }

  private toDeviceShareDto(
    share: DevicePublicShareWithMeta,
  ): DevicePublicShareDto {
    return {
      id: share.id,
      deviceId: share.deviceId,
      deviceName: share.device.name,
      rootId: share.rootId,
      rootLabel: share.root.label,
      relativePath: share.relativePath,
      fileName: share.fileName,
      token: share.token,
      hasPassword: share.passwordHash !== null,
      expiresAt: share.expiresAt ? share.expiresAt.toISOString() : null,
      maxDownloads: share.maxDownloads,
      downloadCount: share.downloadCount,
      isActive: share.isActive,
      createdAt: share.createdAt.toISOString(),
    };
  }

  private async queuePendingOperation(input: {
    ownerId: string;
    deviceId: string;
    rootId: string;
    opType: DeviceOpType;
    targetPath: string;
    destinationPath: string | null;
    expectedMtimeMs?: bigint | null;
    expectedSizeBytes?: bigint | null;
    expectedSha256?: string | null;
  }): Promise<PendingDeviceOperationDto> {
    const op = await this.prisma.pendingDeviceOperation.create({
      data: {
        ownerId: input.ownerId,
        deviceId: input.deviceId,
        rootId: input.rootId,
        opType: input.opType,
        targetPath: input.targetPath,
        destinationPath: input.destinationPath,
        expectedMtimeMs: input.expectedMtimeMs ?? null,
        expectedSizeBytes: input.expectedSizeBytes ?? null,
        expectedSha256: input.expectedSha256 ?? null,
        status: DeviceOpStatus.PENDING,
      },
      include: {
        device: { select: { name: true } },
        root: { select: { label: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: input.ownerId,
        action: 'DEVICE_OP_QUEUED',
        targetType: 'PendingDeviceOperation',
        targetId: op.id,
        metadata: {
          deviceId: input.deviceId,
          rootId: input.rootId,
          opType: input.opType,
          targetPath: input.targetPath,
          destinationPath: input.destinationPath,
        },
      },
    });

    return this.toOperationDto(op);
  }

  private async applyMkdirCache(
    deviceId: string,
    rootId: string,
    normalizedPath: string,
  ) {
    const segments = normalizedPath.split('/');
    const name = segments[segments.length - 1] ?? normalizedPath;
    const nowMs = BigInt(Date.now());

    return this.prisma.deviceFileEntry.upsert({
      where: {
        rootId_relativePath: {
          rootId,
          relativePath: normalizedPath,
        },
      },
      create: {
        deviceId,
        rootId,
        relativePath: normalizedPath,
        name,
        isDir: true,
        sizeBytes: 0n,
        mtimeMs: nowMs,
        sha256: null,
      },
      update: {
        name,
        isDir: true,
        mtimeMs: nowMs,
      },
    });
  }

  private async applyMoveCache(
    deviceId: string,
    rootId: string,
    fromPath: string,
    toPath: string,
  ): Promise<void> {
    const toSegments = toPath.split('/');
    const newName = toSegments[toSegments.length - 1] ?? toPath;

    await this.prisma.$transaction(async (tx) => {
      const affected = await tx.deviceFileEntry.findMany({
        where: {
          deviceId,
          rootId,
          OR: [
            { relativePath: fromPath },
            { relativePath: { startsWith: `${fromPath}/` } },
          ],
        },
      });

      await tx.deviceFileEntry.deleteMany({
        where: {
          deviceId,
          rootId,
          OR: [
            { relativePath: toPath },
            { relativePath: { startsWith: `${toPath}/` } },
          ],
        },
      });

      for (const item of affected) {
        if (item.relativePath === fromPath) {
          await tx.deviceFileEntry.update({
            where: { id: item.id },
            data: {
              relativePath: toPath,
              name: newName,
            },
          });
        } else {
          const suffix = item.relativePath.slice(fromPath.length);
          await tx.deviceFileEntry.update({
            where: { id: item.id },
            data: {
              relativePath: `${toPath}${suffix}`,
            },
          });
        }
      }
    });
  }

  private async applyDeleteCache(
    deviceId: string,
    rootId: string,
    normalizedPath: string,
  ): Promise<void> {
    await this.prisma.deviceFileEntry.deleteMany({
      where: {
        deviceId,
        rootId,
        OR: [
          { relativePath: normalizedPath },
          { relativePath: { startsWith: `${normalizedPath}/` } },
        ],
      },
    });
  }

  private getParentDir(relativePath: string): string {
    const lastSlash = relativePath.lastIndexOf('/');
    return lastSlash === -1 ? '' : relativePath.slice(0, lastSlash);
  }

  private isDeviceOfflineError(err: unknown): boolean {
    if (!(err instanceof ServiceUnavailableException)) {
      return false;
    }
    const response = err.getResponse();
    if (typeof response === 'object' && response !== null) {
      return (response as { code?: unknown }).code === 'DEVICE_OFFLINE';
    }
    return false;
  }

  private extractSafeOperationError(err: unknown): string {
    if (err instanceof HttpException) {
      const response = err.getResponse();
      if (typeof response === 'object' && response !== null) {
        const code = (response as { code?: unknown }).code;
        if (typeof code === 'string' && code.trim()) {
          return code.trim().slice(0, 200);
        }
        const message = (response as { message?: unknown }).message;
        if (typeof message === 'string' && message.trim()) {
          return message.trim().slice(0, 200);
        }
      }
      if (typeof response === 'string' && response.trim()) {
        return response.trim().slice(0, 200);
      }
    }
    if (err instanceof Error && err.message.trim()) {
      return err.message.trim().slice(0, 200);
    }
    return 'OPERATION_FAILED';
  }

  private toOperationDto(
    op: PendingOperationWithMeta,
  ): PendingDeviceOperationDto {
    return {
      id: op.id,
      deviceId: op.deviceId,
      deviceName: op.device.name,
      rootId: op.rootId,
      rootLabel: op.root.label,
      opType: op.opType as DeviceOpType,
      targetPath: op.targetPath,
      destinationPath: op.destinationPath,
      status: op.status as DeviceOpStatus,
      errorMessage: op.errorMessage,
      createdAt: op.createdAt.toISOString(),
      executedAt: op.executedAt ? op.executedAt.toISOString() : null,
    };
  }

  private toFileEntryDto(entry: {
    id: string;
    deviceId: string;
    rootId: string;
    relativePath: string;
    name: string;
    isDir: boolean;
    sizeBytes: bigint;
    mtimeMs: bigint;
    sha256: string | null;
    updatedAt: Date;
  }): DeviceFileEntryDto {
    return {
      id: entry.id,
      deviceId: entry.deviceId,
      rootId: entry.rootId,
      relativePath: entry.relativePath,
      name: entry.name,
      isDir: entry.isDir,
      sizeBytes: entry.sizeBytes.toString(),
      mtimeMs: entry.mtimeMs.toString(),
      sha256: entry.sha256,
      updatedAt: entry.updatedAt.toISOString(),
    };
  }

  private async findOwnedDeviceOrThrow(
    ownerId: string,
    deviceId: string,
  ): Promise<{ id: string; name: string; status: string; revokedAt: Date | null }> {
    const device = await this.prisma.storageDevice.findFirst({
      where: { id: deviceId, ownerId },
      select: { id: true, name: true, status: true, revokedAt: true },
    });

    if (!device) {
      throw new NotFoundException({
        code: 'DEVICE_NOT_FOUND',
        messageKey: 'devices.errors.deviceNotFound',
      });
    }

    return device;
  }

  private async getOwnedDeviceDto(
    ownerId: string,
    deviceId: string,
  ): Promise<StorageDeviceDto> {
    const device = await this.prisma.storageDevice.findFirst({
      where: { id: deviceId, ownerId },
      include: {
        allowedRoots: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!device) {
      throw new NotFoundException({
        code: 'DEVICE_NOT_FOUND',
        messageKey: 'devices.errors.deviceNotFound',
      });
    }

    return this.toDeviceDto(device);
  }

  private validateLocalPath(rawPath: string): string {
    if (/[\x00-\x1f\x7f]/.test(rawPath)) {
      throw new BadRequestException({
        code: 'INVALID_LOCAL_PATH',
        messageKey: 'devices.errors.invalidLocalPath',
      });
    }

    const trimmed = rawPath.trim();
    if (!trimmed) {
      throw new BadRequestException({
        code: 'INVALID_LOCAL_PATH',
        messageKey: 'devices.errors.invalidLocalPath',
      });
    }

    const isPosixAbs = trimmed.startsWith('/');
    const isWindowsAbs = /^[A-Za-z]:[/\\]/.test(trimmed);
    if (!isPosixAbs && !isWindowsAbs) {
      throw new BadRequestException({
        code: 'INVALID_LOCAL_PATH',
        messageKey: 'devices.errors.invalidLocalPath',
      });
    }

    const segments = trimmed.split(/[/\\]+/);
    if (segments.some((segment) => segment === '..')) {
      throw new BadRequestException({
        code: 'INVALID_LOCAL_PATH',
        messageKey: 'devices.errors.invalidLocalPath',
      });
    }

    if (isPosixAbs) {
      const normalized = trimmed.replace(/\/+/g, '/').replace(/\/+$/, '');
      return normalized || '/';
    }

    const drive = trimmed.slice(0, 2).toUpperCase();
    const rest = trimmed
      .slice(2)
      .replace(/[/\\]+/g, '\\')
      .replace(/\\+$/, '');
    return rest ? `${drive}${rest}` : `${drive}\\`;
  }

  private parseQuotaBytes(quotaBytes?: string | null): bigint | null {
    if (quotaBytes === undefined || quotaBytes === null) {
      return null;
    }
    try {
      const value = BigInt(quotaBytes);
      if (value < 0n) {
        throw new Error('Negative quota');
      }
      return value;
    } catch {
      throw new BadRequestException({
        code: 'INVALID_QUOTA_BYTES',
        messageKey: 'devices.errors.invalidQuotaBytes',
      });
    }
  }

  private generatePairingCode(): string {
    const bytes = randomBytes(8);
    let chars = '';
    for (let i = 0; i < 8; i += 1) {
      chars += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
    }
    return `FMKAL-${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
  }

  private sha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private resolveServerWsUrl(): string {
    const explicit = this.configService.get<string>('FMKAL_AGENT_WS_URL')?.trim();
    if (explicit) {
      return explicit;
    }

    const domain = this.configService.get<string>('FMKAL_DOMAIN')?.trim();
    if (domain) {
      const isLocal =
        domain.startsWith('localhost') || domain.startsWith('127.0.0.1');
      const protocol = isLocal ? 'ws' : 'wss';
      return `${protocol}://${domain}/agent-ws`;
    }

    const port =
      this.configService.get<string>('PORT') ??
      this.configService.get<string>('FMKAL_API_PORT') ??
      '4000';
    return `ws://localhost:${port}/agent-ws`;
  }

  private toDeviceDto(device: StorageDeviceWithRoots): StorageDeviceDto {
    const allowedRoots: DeviceAllowedRootDto[] = device.allowedRoots.map(
      (root) => ({
        id: root.id,
        deviceId: root.deviceId,
        label: root.label,
        localPath: root.localPath,
        isReadOnly: root.isReadOnly,
        isActive: root.isActive,
        quotaBytes: root.quotaBytes !== null ? root.quotaBytes.toString() : null,
        createdAt: root.createdAt.toISOString(),
        updatedAt: root.updatedAt.toISOString(),
      }),
    );

    return {
      id: device.id,
      ownerId: device.ownerId,
      name: device.name,
      os: device.os,
      arch: device.arch,
      agentVersion: device.agentVersion,
      publicKey: device.publicKey,
      status: device.status as DeviceStatus,
      storageMode: device.storageMode as DeviceStorageMode,
      totalBytes:
        device.totalBytes !== null ? device.totalBytes.toString() : null,
      freeBytes: device.freeBytes !== null ? device.freeBytes.toString() : null,
      lastSeenAt: device.lastSeenAt ? device.lastSeenAt.toISOString() : null,
      revokedAt: device.revokedAt ? device.revokedAt.toISOString() : null,
      createdAt: device.createdAt.toISOString(),
      updatedAt: device.updatedAt.toISOString(),
      allowedRoots,
    };
  }
}
