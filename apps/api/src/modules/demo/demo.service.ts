import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  DEMO_QUOTA_BYTES,
  UserRole,
  type DemoStatusDto,
} from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type { AdminRequestMeta } from '../admin/admin.service';
import type { ProvisionDemoDto } from '../admin/dto/admin.dto';
import { CryptoService } from '../security/crypto.service';
import { StorageEngineService } from '../storage/storage-engine.service';

const SCHEDULER_CHECK_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

const DEMO_README_CONTENT = [
  'FMKAL Cloud — Isolated Demo Sandbox',
  '====================================',
  '',
  'Welcome to the FMKAL Cloud interactive demo environment.',
  '- Storage quota: 2 GB isolated sandbox',
  '- Automatic reset: every 60 minutes',
  '- Executable / script uploads, Public Links, and Admin Panel are disabled for safety.',
  '',
].join('\n');

@Injectable()
export class DemoService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DemoService.name);
  private resetTimer: NodeJS.Timeout | null = null;
  private isResetting = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  onModuleInit(): void {
    this.resetTimer = setInterval(() => {
      void this.checkScheduledReset();
    }, SCHEDULER_CHECK_INTERVAL_MS);
    this.resetTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.resetTimer) {
      clearInterval(this.resetTimer);
      this.resetTimer = null;
    }
  }

  async getStatus(): Promise<DemoStatusDto> {
    const [demoUser, config] = await Promise.all([
      this.prisma.user.findFirst({
        where: { role: UserRole.DEMO },
        select: {
          username: true,
          isActive: true,
          quotaBytes: true,
          usedBytes: true,
        },
      }),
      this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: {
          demoResetIntervalMin: true,
          demoLastResetAt: true,
        },
      }),
    ]);

    const resetIntervalMin = config?.demoResetIntervalMin ?? 60;
    const lastResetAt = config?.demoLastResetAt ?? null;
    const nextResetAt = lastResetAt
      ? new Date(lastResetAt.getTime() + resetIntervalMin * 60_000)
      : null;

    return {
      enabled: Boolean(demoUser && demoUser.isActive),
      username: demoUser?.username ?? null,
      quotaBytes: (demoUser?.quotaBytes ?? BigInt(DEMO_QUOTA_BYTES)).toString(),
      usedBytes: (demoUser?.usedBytes ?? 0n).toString(),
      resetIntervalMin,
      lastResetAt: lastResetAt ? lastResetAt.toISOString() : null,
      nextResetAt: nextResetAt ? nextResetAt.toISOString() : null,
    };
  }

  async provisionDemo(
    actor: AuthenticatedUser,
    dto: ProvisionDemoDto,
    meta: AdminRequestMeta,
  ): Promise<DemoStatusDto> {
    const username = (dto.username?.trim() || 'demo').toLowerCase();
    const email = `${username}@demo.fmkal.local`;

    const existingDemo = await this.prisma.user.findFirst({
      where: { role: UserRole.DEMO },
      select: { id: true },
    });

    const conflictingUser = await this.prisma.user.findFirst({
      where: {
        OR: [{ username }, { email }],
        ...(existingDemo ? { id: { not: existingDemo.id } } : {}),
      },
      select: { id: true },
    });

    if (conflictingUser) {
      throw new ConflictException({
        code: 'USER_ALREADY_EXISTS',
        messageKey: 'admin.errors.userAlreadyExists',
      });
    }

    const passwordHash = await this.crypto.hashSecret(dto.password);

    if (existingDemo) {
      await this.prisma.user.update({
        where: { id: existingDemo.id },
        data: {
          username,
          email,
          displayName: 'FMKAL Demo',
          passwordHash,
          role: UserRole.DEMO,
          quotaBytes: BigInt(DEMO_QUOTA_BYTES),
          discoveryPolicy: 'NOBODY',
          isActive: true,
          totpEnabled: false,
          totpSecretEnc: null,
        },
      });
    } else {
      await this.prisma.user.create({
        data: {
          username,
          email,
          displayName: 'FMKAL Demo',
          passwordHash,
          role: UserRole.DEMO,
          quotaBytes: BigInt(DEMO_QUOTA_BYTES),
          discoveryPolicy: 'NOBODY',
          isActive: true,
          totpEnabled: false,
          totpSecretEnc: null,
        },
      });
    }

    await this.resetDemoInternal(actor.sub, meta, 'DEMO_PROVISIONED');
    return this.getStatus();
  }

  async resetDemo(
    actor: AuthenticatedUser,
    meta: AdminRequestMeta,
  ): Promise<DemoStatusDto> {
    await this.resetDemoInternal(actor.sub, meta, 'DEMO_RESET');
    return this.getStatus();
  }

  private async checkScheduledReset(): Promise<void> {
    if (this.isResetting) {
      return;
    }

    const dbReady = await this.prisma.isHealthy();
    if (!dbReady) {
      return;
    }

    try {
      const [demoUser, config] = await Promise.all([
        this.prisma.user.findFirst({
          where: { role: UserRole.DEMO, isActive: true },
          select: { id: true },
        }),
        this.prisma.systemConfig.findUnique({
          where: { id: 'default' },
          select: {
            demoResetIntervalMin: true,
            demoLastResetAt: true,
          },
        }),
      ]);

      if (!demoUser) {
        return;
      }

      const intervalMs = (config?.demoResetIntervalMin ?? 60) * 60_000;
      const lastResetMs = config?.demoLastResetAt?.getTime() ?? 0;

      if (Date.now() - lastResetMs >= intervalMs) {
        this.logger.log('Running scheduled hourly Demo Sandbox reset...');
        await this.resetDemoInternal(
          null,
          {
            ipAddress: null,
            userAgent: 'demo-scheduler',
            approvedByMasterPin: false,
          },
          'DEMO_RESET',
        );
      }
    } catch (error) {
      this.logger.warn(
        `Scheduled Demo Sandbox reset skipped: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private async resetDemoInternal(
    actorId: string | null,
    meta: AdminRequestMeta,
    auditAction: 'DEMO_PROVISIONED' | 'DEMO_RESET',
  ): Promise<void> {
    if (this.isResetting) {
      return;
    }

    this.isResetting = true;
    try {
      const demoUser = await this.prisma.user.findFirst({
        where: { role: UserRole.DEMO },
        select: { id: true, username: true },
      });

      if (!demoUser) {
        throw new NotFoundException({
          code: 'DEMO_NOT_PROVISIONED',
          messageKey: 'admin.errors.demoNotProvisioned',
        });
      }

      // Enforces Mount Guard on isolated FMKAL_DEMO_STORAGE_DIR
      const demoPool = await this.storageEngine.resolveStorageRoot(
        UserRole.DEMO,
        { requireWritable: true },
      );

      // Clear all database artifacts belonging to the DEMO account (files, productivity, media, rules)
      await this.prisma.$transaction([
        this.prisma.noteItem.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.calendarEvent.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.taskItem.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.bookmarkItem.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.clipboardDrop.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.photoAlbum.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.musicPlaylist.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.musicPlayHistory.deleteMany({
          where: { userId: demoUser.id },
        }),
        this.prisma.ebookProgress.deleteMany({
          where: { userId: demoUser.id },
        }),
        this.prisma.smartFolderRule.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.fileOcrIndex.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.fileComment.deleteMany({
          where: { authorId: demoUser.id },
        }),
        this.prisma.publicLink.deleteMany({
          where: { createdById: demoUser.id },
        }),
        this.prisma.shareAcl.deleteMany({
          where: {
            OR: [{ ownerId: demoUser.id }, { targetUserId: demoUser.id }],
          },
        }),
        this.prisma.fileVersion.deleteMany({
          where: { createdById: demoUser.id },
        }),
        this.prisma.fileItem.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.folder.deleteMany({
          where: { ownerId: demoUser.id },
        }),
        this.prisma.user.update({
          where: { id: demoUser.id },
          data: {
            usedBytes: 0n,
            quotaBytes: BigInt(DEMO_QUOTA_BYTES),
            discoveryPolicy: 'NOBODY',
          },
        }),
      ]);

      // Wipe isolated demo disk directories safely (including media caches)
      const safeDemoId = this.storageEngine.sanitizeSegment(demoUser.id);
      const userRoot = this.storageEngine.getUserRootPath(
        demoPool.rootPath,
        demoUser.username,
      );
      const trashRoot = this.storageEngine.resolveSafePath(
        demoPool.rootPath,
        '.trash',
        safeDemoId,
      );
      const versionsRoot = this.storageEngine.resolveSafePath(
        demoPool.rootPath,
        '.versions',
        safeDemoId,
      );
      const thumbsRoot = this.storageEngine.resolveSafePath(
        demoPool.rootPath,
        '.thumbs',
        safeDemoId,
      );
      const postersRoot = this.storageEngine.resolveSafePath(
        demoPool.rootPath,
        '.posters',
        safeDemoId,
      );
      const coversRoot = this.storageEngine.resolveSafePath(
        demoPool.rootPath,
        '.covers',
        safeDemoId,
      );

      await Promise.all([
        this.storageEngine.removePathSafely(demoPool.rootPath, userRoot),
        this.storageEngine.removePathSafely(demoPool.rootPath, trashRoot),
        this.storageEngine.removePathSafely(demoPool.rootPath, versionsRoot),
        this.storageEngine.removePathSafely(demoPool.rootPath, thumbsRoot),
        this.storageEngine.removePathSafely(demoPool.rootPath, postersRoot),
        this.storageEngine.removePathSafely(demoPool.rootPath, coversRoot),
      ]);

      // Seed clean showcase folder & README.txt
      const welcomeFolderRel = 'Welcome';
      const welcomeFolderAbs = this.storageEngine.getUserItemPath(
        demoPool.rootPath,
        demoUser.username,
        welcomeFolderRel,
      );
      await this.storageEngine.ensureDirectory(
        demoPool.rootPath,
        welcomeFolderAbs,
      );

      const readmeRel = 'Welcome/README.txt';
      const readmeAbs = this.storageEngine.getUserItemPath(
        demoPool.rootPath,
        demoUser.username,
        readmeRel,
      );
      const readmeBuffer = Buffer.from(DEMO_README_CONTENT, 'utf8');
      const readmeSize = BigInt(readmeBuffer.length);
      const readmeSha256 = this.storageEngine.computeSha256(readmeBuffer);

      await this.storageEngine.writeFileSafely(
        demoPool.rootPath,
        readmeAbs,
        readmeBuffer,
      );

      const now = new Date();
      await this.prisma.$transaction(async (tx) => {
        const welcomeFolder = await tx.folder.create({
          data: {
            ownerId: demoUser.id,
            storagePoolId: demoPool.poolId,
            parentId: null,
            name: 'Welcome',
            relativePath: welcomeFolderRel,
            colorHex: '#06b6d4',
          },
        });

        await tx.fileItem.create({
          data: {
            ownerId: demoUser.id,
            storagePoolId: demoPool.poolId,
            folderId: welcomeFolder.id,
            name: 'README.txt',
            relativePath: readmeRel,
            mimeType: 'text/plain',
            sizeBytes: readmeSize,
            sha256Hash: readmeSha256,
            isVaultItem: false,
          },
        });

        await tx.user.update({
          where: { id: demoUser.id },
          data: { usedBytes: readmeSize },
        });

        await tx.systemConfig.upsert({
          where: { id: 'default' },
          create: {
            id: 'default',
            demoLastResetAt: now,
          },
          update: {
            demoLastResetAt: now,
          },
        });

        await tx.auditLog.create({
          data: {
            actorId,
            action: auditAction,
            targetType: 'User',
            targetId: demoUser.id,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            approvedByMasterPin: meta.approvedByMasterPin,
            metadata: {
              username: demoUser.username,
              seededBytes: readmeSize.toString(),
            },
          },
        });
      });
    } finally {
      this.isResetting = false;
    }
  }
}
