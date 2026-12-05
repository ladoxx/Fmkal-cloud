import * as fsp from 'fs/promises';
import * as path from 'path';
import {
  ForbiddenException,
  Injectable,
  Logger,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  AuthUserProfile,
  SetupStatusResponse,
  ShareDiscoveryPolicy,
  UserRole,
} from '@fmkal/shared';
import type { User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../security/crypto.service';
import type { SetupCompleteDto, SetupVerifyTokenDto } from './dto/auth.dto';

export interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

@Injectable()
export class SetupService implements OnModuleInit {
  private readonly logger = new Logger(SetupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async onModuleInit(): Promise<void> {
    const dbReady = await this.prisma.isHealthy();
    if (!dbReady) {
      this.logger.warn(
        'Skipping initial setup token check because PostgreSQL is not reachable yet.',
      );
      return;
    }

    try {
      const userCount = await this.prisma.user.count();
      const existingConfig = await this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
      });

      if (userCount === 0 && existingConfig?.initialized !== true) {
        const config = await this.prisma.systemConfig.upsert({
          where: { id: 'default' },
          create: {
            id: 'default',
            initialized: false,
          },
          update: {},
        });

        if (!config.setupTokenHash) {
          const setupToken = this.crypto.randomToken(16);
          const setupTokenHash = await this.crypto.hashSecret(setupToken);

          await this.prisma.systemConfig.update({
            where: { id: 'default' },
            data: { setupTokenHash },
          });

          this.logger.warn(`[FMKAL SETUP] One-time Setup Token: ${setupToken}`);
        }
      }
    } catch (error) {
      this.logger.warn(
        `Setup initialization check failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  async getStatus(): Promise<SetupStatusResponse> {
    const config = await this.prisma.systemConfig.findUnique({
      where: { id: 'default' },
      select: { initialized: true, siteName: true },
    });

    return {
      initialized: config?.initialized ?? false,
      siteName: config?.siteName ?? 'FMKAL Cloud',
    };
  }

  async verifyToken(dto: SetupVerifyTokenDto): Promise<{ valid: boolean }> {
    const config = await this.prisma.systemConfig.findUnique({
      where: { id: 'default' },
      select: { initialized: true, setupTokenHash: true },
    });

    if (config?.initialized === true) {
      throw new ForbiddenException({
        code: 'ALREADY_INITIALIZED',
        messageKey: 'setup.errors.alreadyInitialized',
      });
    }

    if (!config?.setupTokenHash) {
      throw new ForbiddenException({
        code: 'SETUP_TOKEN_UNAVAILABLE',
        messageKey: 'setup.errors.tokenUnavailable',
      });
    }

    const valid = await this.crypto.verifySecret(
      config.setupTokenHash,
      dto.setupToken.trim(),
    );

    if (!valid) {
      throw new UnauthorizedException({
        code: 'INVALID_SETUP_TOKEN',
        messageKey: 'setup.errors.invalidToken',
      });
    }

    return { valid: true };
  }

  async completeSetup(
    dto: SetupCompleteDto,
    meta: RequestMeta,
  ): Promise<{ user: AuthUserProfile }> {
    const normalizedUsername = dto.username.trim().toLowerCase();
    const normalizedEmail = dto.email.trim().toLowerCase();
    const displayName = dto.displayName.trim();
    const storagePoolName = dto.storagePoolName.trim();
    const storagePoolType =
      dto.storagePoolType === 'LOCAL_FOLDER' ? 'LOCAL_FOLDER' : 'EXTERNAL_SSD';
    const storagePoolSlug =
      storagePoolType === 'LOCAL_FOLDER' ? 'default-local' : 'default-external';
    const storageMountPath = dto.storageMountPath.trim();

    const [passwordHash, masterApprovalHash] = await Promise.all([
      this.crypto.hashSecret(dto.password),
      this.crypto.hashSecret(dto.masterApprovalPin),
    ]);

    const createdUser = await this.prisma.$transaction(async (tx) => {
      const config = await tx.systemConfig.findUnique({
        where: { id: 'default' },
      });

      if (config?.initialized === true) {
        throw new ForbiddenException({
          code: 'ALREADY_INITIALIZED',
          messageKey: 'setup.errors.alreadyInitialized',
        });
      }

      const existingUsers = await tx.user.count();
      if (existingUsers > 0) {
        throw new ForbiddenException({
          code: 'ALREADY_INITIALIZED',
          messageKey: 'setup.errors.alreadyInitialized',
        });
      }

      if (!config?.setupTokenHash) {
        throw new ForbiddenException({
          code: 'SETUP_TOKEN_UNAVAILABLE',
          messageKey: 'setup.errors.tokenUnavailable',
        });
      }

      const tokenValid = await this.crypto.verifySecret(
        config.setupTokenHash,
        dto.setupToken.trim(),
      );

      if (!tokenValid) {
        throw new UnauthorizedException({
          code: 'INVALID_SETUP_TOKEN',
          messageKey: 'setup.errors.invalidToken',
        });
      }

      const user = await tx.user.create({
        data: {
          username: normalizedUsername,
          email: normalizedEmail,
          displayName,
          passwordHash,
          role: 'SUPER_ADMIN',
          subscriptionPlan: 'FAMILY',
          subscriptionUpdatedAt: new Date(),
          quotaBytes: null,
          isActive: true,
        },
      });

      await tx.systemConfig.update({
        where: { id: 'default' },
        data: {
          initialized: true,
          setupTokenHash: null,
          superAdminApprovalHash: masterApprovalHash,
        },
      });

      await tx.storagePool.upsert({
        where: { slug: storagePoolSlug },
        create: {
          name: storagePoolName,
          slug: storagePoolSlug,
          type: storagePoolType,
          mountPath: storageMountPath,
          markerFile: '.fmkal-mount',
          isDefault: true,
          isActive: true,
        },
        update: {
          name: storagePoolName,
          type: storagePoolType,
          mountPath: storageMountPath,
          markerFile: '.fmkal-mount',
          isDefault: true,
          isActive: true,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.id,
          action: 'SYSTEM_INITIALIZED',
          targetType: 'SystemConfig',
          targetId: 'default',
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          approvedByMasterPin: true,
          metadata: {
            username: user.username,
            storagePoolSlug,
            storagePoolType,
            storageMountPath,
          },
        },
      });

      return user;
    });

    // For local PC/server folders, auto-create directory and .fmkal-mount marker if writable
    if (storagePoolType === 'LOCAL_FOLDER') {
      try {
        await fsp.mkdir(storageMountPath, { recursive: true });
        const markerPath = path.join(storageMountPath, '.fmkal-mount');
        try {
          await fsp.access(markerPath);
        } catch {
          await fsp.writeFile(markerPath, '');
        }
      } catch (error) {
        this.logger.warn(
          `Could not auto-initialize local folder "${storageMountPath}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }

    return {
      user: this.toAuthUserProfile(createdUser),
    };
  }

  private toAuthUserProfile(user: User): AuthUserProfile {
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      avatarPath: user.avatarPath,
      role: user.role as UserRole,
      quotaBytes: user.quotaBytes !== null ? user.quotaBytes.toString() : null,
      usedBytes: user.usedBytes.toString(),
      totpEnabled: user.totpEnabled,
      locale: user.locale,
      themeId: user.themeId,
      discoveryPolicy: user.discoveryPolicy as ShareDiscoveryPolicy,
      enabledModules: user.enabledModules,
      subscriptionPlan: user.subscriptionPlan as AuthUserProfile['subscriptionPlan'],
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    };
  }
}
