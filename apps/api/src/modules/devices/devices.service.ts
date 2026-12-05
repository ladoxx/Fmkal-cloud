import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import {
  DeviceStatus,
  DeviceStorageMode,
  UserRole,
  type CompleteDevicePairingResponse,
  type CreatePairingCodeResponse,
  type DeviceAllowedRootDto,
  type DeviceBrowseResponse,
  type DeviceFileEntryDto,
  type PlacementPolicy,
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
import { AgentGatewayService } from './agent-gateway.service';
import type {
  AddDeviceRootDto,
  CompleteDevicePairingDto,
  DeviceMkdirDto,
  DeviceMoveDto,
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

const PAIRING_CODE_TTL_SEC = 300;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const AUTO_PLACEMENT_FREE_MARGIN_BYTES = 100n * 1024n * 1024n; // 100 MiB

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

@Injectable()
export class DevicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisSecurity: RedisSecurityService,
    private readonly configService: ConfigService,
    private readonly agentGateway: AgentGatewayService,
  ) {}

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
  ): Promise<DeviceFileEntryDto> {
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

    await this.agentGateway.requestMkdir(device.id, root.id, normalizedPath);

    const segments = normalizedPath.split('/');
    const name = segments[segments.length - 1] ?? normalizedPath;
    const nowMs = BigInt(Date.now());

    const upserted = await this.prisma.deviceFileEntry.upsert({
      where: {
        rootId_relativePath: {
          rootId: root.id,
          relativePath: normalizedPath,
        },
      },
      create: {
        deviceId: device.id,
        rootId: root.id,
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

    return this.toFileEntryDto(upserted);
  }

  async moveInRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    dto: DeviceMoveDto,
  ): Promise<{ moved: boolean; fromPath: string; toPath: string }> {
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

    await this.agentGateway.requestMove(device.id, root.id, fromPath, toPath);

    const toSegments = toPath.split('/');
    const newName = toSegments[toSegments.length - 1] ?? toPath;

    await this.prisma.$transaction(async (tx) => {
      const affected = await tx.deviceFileEntry.findMany({
        where: {
          deviceId: device.id,
          rootId: root.id,
          OR: [
            { relativePath: fromPath },
            { relativePath: { startsWith: `${fromPath}/` } },
          ],
        },
      });

      await tx.deviceFileEntry.deleteMany({
        where: {
          deviceId: device.id,
          rootId: root.id,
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

    return { moved: true, fromPath, toPath };
  }

  async deleteFromRoot(
    currentUser: AuthenticatedUser,
    deviceId: string,
    rootId: string,
    rawPath?: string,
  ): Promise<{ deleted: boolean; path: string }> {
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

    await this.agentGateway.requestDelete(device.id, root.id, normalizedPath);

    await this.prisma.deviceFileEntry.deleteMany({
      where: {
        deviceId: device.id,
        rootId: root.id,
        OR: [
          { relativePath: normalizedPath },
          { relativePath: { startsWith: `${normalizedPath}/` } },
        ],
      },
    });

    return { deleted: true, path: normalizedPath };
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

    if (!file || !Buffer.isBuffer(file.buffer)) {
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

    const writeResult = await this.agentGateway.writeBufferToAgent(
      device.id,
      root.id,
      targetPath,
      file.buffer,
    );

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

    if (!file || !Buffer.isBuffer(file.buffer)) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        messageKey: 'errors.invalidInput',
      });
    }

    const rawPolicy = (options.policy?.trim().toUpperCase() || 'AUTO') as string;
    if (rawPolicy !== 'AUTO' && rawPolicy !== 'MANUAL') {
      throw new BadRequestException({
        code: 'INVALID_PLACEMENT_POLICY',
        messageKey: 'errors.invalidInput',
      });
    }
    const policy: PlacementPolicy = rawPolicy;

    const target = await this.selectUploadTarget(currentUser.sub, {
      policy,
      deviceId: options.deviceId,
      rootId: options.rootId,
      fileSizeBytes: file.size ?? file.buffer.length,
    });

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

  private buildContentDisposition(fileName: string): string {
    const asciiFallback =
      fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') ||
      'download';
    const encoded = encodeURIComponent(fileName).replace(
      /['()*]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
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
