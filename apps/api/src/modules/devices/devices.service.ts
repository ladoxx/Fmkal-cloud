import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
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
  type DeviceFileEntryDto,
  type StorageDeviceDto,
} from '@fmkal/shared';
import { RedisSecurityService } from '../../common/redis-security.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { AgentGatewayService } from './agent-gateway.service';
import type {
  AddDeviceRootDto,
  CompleteDevicePairingDto,
  UpdateDeviceDto,
  UpdateDeviceRootDto,
} from './dto/devices.dto';

export interface DeviceRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

const PAIRING_CODE_TTL_SEC = 300;
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

    return entries.map((entry) => ({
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
    }));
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
