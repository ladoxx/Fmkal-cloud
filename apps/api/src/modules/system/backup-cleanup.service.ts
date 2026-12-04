import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  UserRole,
  type BackupJobLogDto,
  type BackupJobStatusType,
  type BackupTriggerType,
  type CleanupRunResponse,
  type RetentionPolicyDto,
} from '@fmkal/shared';
import type { BackupJobLog, RetentionPolicy } from '@prisma/client';
import { execFile } from 'child_process';
import * as fsp from 'fs/promises';
import { promisify } from 'util';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { StorageEngineService } from '../storage/storage-engine.service';
import type { UpdateRetentionPolicyDto } from './dto/system.dto';

const execFileAsync = promisify(execFile);
const BACKUP_CHECK_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

export interface SystemRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
  approvedByMasterPin: boolean;
}

@Injectable()
export class BackupCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupCleanupService.name);
  private backupTimer: NodeJS.Timeout | null = null;
  private isBackupRunning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  onModuleInit(): void {
    this.backupTimer = setInterval(() => {
      void this.checkScheduledBackup();
    }, BACKUP_CHECK_INTERVAL_MS);
    this.backupTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
  }

  // ==========================================================================
  // RETENTION POLICY
  // ==========================================================================

  async getRetentionPolicy(): Promise<RetentionPolicyDto> {
    const policy = await this.prisma.retentionPolicy.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });
    return this.toRetentionPolicyDto(policy);
  }

  async updateRetentionPolicy(
    actor: AuthenticatedUser,
    dto: UpdateRetentionPolicyDto,
    meta: SystemRequestMeta,
  ): Promise<RetentionPolicyDto> {
    const safeSubdir =
      dto.backupTargetSubdir !== undefined
        ? this.storageEngine.sanitizeSegment(dto.backupTargetSubdir)
        : undefined;

    const updated = await this.prisma.retentionPolicy.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        trashRetentionDays: dto.trashRetentionDays ?? 30,
        maxFileVersions: dto.maxFileVersions ?? 10,
        backupEnabled: dto.backupEnabled ?? true,
        backupIntervalHours: dto.backupIntervalHours ?? 24,
        backupTargetSubdir: safeSubdir ?? '.backups',
      },
      update: {
        ...(dto.trashRetentionDays !== undefined
          ? { trashRetentionDays: dto.trashRetentionDays }
          : {}),
        ...(dto.maxFileVersions !== undefined
          ? { maxFileVersions: dto.maxFileVersions }
          : {}),
        ...(dto.backupEnabled !== undefined
          ? { backupEnabled: dto.backupEnabled }
          : {}),
        ...(dto.backupIntervalHours !== undefined
          ? { backupIntervalHours: dto.backupIntervalHours }
          : {}),
        ...(safeSubdir !== undefined ? { backupTargetSubdir: safeSubdir } : {}),
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: actor.sub,
        action: 'RETENTION_POLICY_UPDATED',
        targetType: 'RetentionPolicy',
        targetId: 'default',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        approvedByMasterPin: meta.approvedByMasterPin,
        metadata: {
          trashRetentionDays: updated.trashRetentionDays,
          maxFileVersions: updated.maxFileVersions,
          backupEnabled: updated.backupEnabled,
          backupIntervalHours: updated.backupIntervalHours,
          backupTargetSubdir: updated.backupTargetSubdir,
        },
      },
    });

    return this.toRetentionPolicyDto(updated);
  }

  // ==========================================================================
  // BACKUP JOBS
  // ==========================================================================

  async listBackups(): Promise<BackupJobLogDto[]> {
    const jobs = await this.prisma.backupJobLog.findMany({
      orderBy: { startedAt: 'desc' },
      take: 30,
    });
    return jobs.map((job) => this.toBackupJobLogDto(job));
  }

  async runBackup(
    trigger: BackupTriggerType,
    actor: AuthenticatedUser | null,
    meta: SystemRequestMeta,
  ): Promise<BackupJobLogDto> {
    if (this.isBackupRunning) {
      throw new ConflictException({
        code: 'BACKUP_ALREADY_RUNNING',
        messageKey: 'system.errors.backupAlreadyRunning',
      });
    }

    this.isBackupRunning = true;
    try {
      const policy = await this.prisma.retentionPolicy.upsert({
        where: { id: 'default' },
        create: { id: 'default' },
        update: {},
      });

      const safeSubdir = this.storageEngine.sanitizeSegment(
        policy.backupTargetSubdir || '.backups',
      );

      // Enforces Mount Guard on default storage pool
      const pool = await this.storageEngine.resolveStorageRoot(
        UserRole.SUPER_ADMIN,
        { requireWritable: true },
      );

      const stamp = this.formatBackupTimestamp(new Date());
      const backupDir = this.storageEngine.resolveSafePath(
        pool.rootPath,
        safeSubdir,
        stamp,
      );
      await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, backupDir);
      await this.storageEngine.ensureDirectory(pool.rootPath, backupDir);

      const job = await this.prisma.backupJobLog.create({
        data: {
          trigger,
          status: 'RUNNING',
          targetPath: backupDir,
        },
      });

      try {
        const dbDumpSizeBytes = await this.performDatabaseBackup(
          pool.rootPath,
          backupDir,
        );

        const filesAgg = await this.prisma.fileItem.aggregate({
          where: { isTrashed: false },
          _sum: { sizeBytes: true },
          _count: { id: true },
        });
        const filesBackupBytes = filesAgg._sum.sizeBytes ?? 0n;

        const manifestPath = this.storageEngine.resolveSafePath(
          pool.rootPath,
          safeSubdir,
          stamp,
          'manifest.json',
        );
        const manifestContent = JSON.stringify(
          {
            service: 'fmkal-cloud',
            jobId: job.id,
            trigger,
            createdAt: new Date().toISOString(),
            dbDumpSizeBytes: dbDumpSizeBytes.toString(),
            trackedFilesCount: filesAgg._count.id,
            trackedFilesBytes: filesBackupBytes.toString(),
          },
          null,
          2,
        );
        await this.storageEngine.writeFileSafely(
          pool.rootPath,
          manifestPath,
          Buffer.from(manifestContent, 'utf8'),
        );

        const completed = await this.prisma.backupJobLog.update({
          where: { id: job.id },
          data: {
            status: 'SUCCESS',
            dbDumpSizeBytes,
            filesBackupBytes,
            finishedAt: new Date(),
          },
        });

        await this.prisma.auditLog.create({
          data: {
            actorId: actor?.sub ?? null,
            action: 'SYSTEM_BACKUP_RUN',
            targetType: 'BackupJobLog',
            targetId: completed.id,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            approvedByMasterPin: meta.approvedByMasterPin,
            metadata: {
              trigger,
              status: 'SUCCESS',
              targetPath: backupDir,
              dbDumpSizeBytes: dbDumpSizeBytes.toString(),
            },
          },
        });

        return this.toBackupJobLogDto(completed);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'Unknown backup error';
        const failed = await this.prisma.backupJobLog.update({
          where: { id: job.id },
          data: {
            status: 'FAILED',
            errorMessage: message.slice(0, 1000),
            finishedAt: new Date(),
          },
        });

        await this.prisma.auditLog.create({
          data: {
            actorId: actor?.sub ?? null,
            action: 'SYSTEM_BACKUP_RUN',
            targetType: 'BackupJobLog',
            targetId: failed.id,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            approvedByMasterPin: meta.approvedByMasterPin,
            metadata: {
              trigger,
              status: 'FAILED',
              errorMessage: message.slice(0, 500),
            },
          },
        });

        return this.toBackupJobLogDto(failed);
      }
    } finally {
      this.isBackupRunning = false;
    }
  }

  // ==========================================================================
  // RETENTION CLEANUP (TRASH & EXCESS VERSIONS)
  // ==========================================================================

  async runCleanup(
    actor: AuthenticatedUser,
    meta: SystemRequestMeta,
  ): Promise<CleanupRunResponse> {
    const policy = await this.prisma.retentionPolicy.upsert({
      where: { id: 'default' },
      create: { id: 'default' },
      update: {},
    });

    const cutoffDate = new Date(
      Date.now() - policy.trashRetentionDays * 24 * 60 * 60 * 1000,
    );

    let purgedTrashFiles = 0;
    let purgedTrashFolders = 0;
    let prunedVersions = 0;
    let totalFreedBytes = 0n;

    // 1. Purge expired trashed files
    const expiredFiles = await this.prisma.fileItem.findMany({
      where: {
        isTrashed: true,
        trashedAt: { lt: cutoffDate },
      },
      include: {
        owner: { select: { id: true, role: true } },
        versions: { select: { id: true, sizeBytes: true } },
      },
    });

    for (const file of expiredFiles) {
      let fileFreed = file.sizeBytes;
      for (const ver of file.versions) {
        fileFreed += ver.sizeBytes;
      }

      try {
        const pool = await this.storageEngine.resolveStorageRoot(
          file.owner.role as UserRole,
          { storagePoolId: file.storagePoolId, requireWritable: true },
        );

        const trashPath = this.storageEngine.getTrashItemPath(
          pool.rootPath,
          file.ownerId,
          file.id,
        );
        const versionsDir = this.storageEngine.getVersionDirectoryPath(
          pool.rootPath,
          file.ownerId,
          file.id,
        );

        await this.storageEngine.removePathSafely(pool.rootPath, trashPath);
        await this.storageEngine.removePathSafely(pool.rootPath, versionsDir);
      } catch (error) {
        this.logger.warn(
          `Cleanup skipped disk removal for trashed file "${file.id}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
        continue;
      }

      await this.prisma.fileItem.delete({ where: { id: file.id } });
      await this.storageEngine.adjustUsedBytes(file.ownerId, -fileFreed);

      purgedTrashFiles += 1;
      totalFreedBytes += fileFreed;
    }

    // 2. Purge expired trashed folders
    const expiredFolders = await this.prisma.folder.findMany({
      where: {
        isTrashed: true,
        trashedAt: { lt: cutoffDate },
      },
      include: {
        owner: { select: { id: true, role: true } },
      },
    });

    for (const folder of expiredFolders) {
      try {
        const pool = await this.storageEngine.resolveStorageRoot(
          folder.owner.role as UserRole,
          { storagePoolId: folder.storagePoolId, requireWritable: true },
        );
        const trashPath = this.storageEngine.getTrashItemPath(
          pool.rootPath,
          folder.ownerId,
          folder.id,
        );
        await this.storageEngine.removePathSafely(pool.rootPath, trashPath);
      } catch (error) {
        this.logger.warn(
          `Cleanup skipped disk removal for trashed folder "${folder.id}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
        continue;
      }

      await this.prisma.folder.delete({ where: { id: folder.id } });
      purgedTrashFolders += 1;
    }

    // 3. Prune excess file versions beyond policy.maxFileVersions
    const versionGroups = await this.prisma.fileVersion.groupBy({
      by: ['fileId'],
      _count: { id: true },
    });

    for (const group of versionGroups) {
      if (group._count.id <= policy.maxFileVersions) {
        continue;
      }

      const file = await this.prisma.fileItem.findUnique({
        where: { id: group.fileId },
        include: {
          owner: { select: { id: true, role: true } },
        },
      });
      if (!file) {
        continue;
      }

      const allVersions = await this.prisma.fileVersion.findMany({
        where: { fileId: file.id },
        orderBy: { versionNumber: 'desc' },
      });

      const excessVersions = allVersions.slice(policy.maxFileVersions);
      if (excessVersions.length === 0) {
        continue;
      }

      let poolRoot: string;
      try {
        const pool = await this.storageEngine.resolveStorageRoot(
          file.owner.role as UserRole,
          { storagePoolId: file.storagePoolId, requireWritable: true },
        );
        poolRoot = pool.rootPath;
      } catch {
        continue;
      }

      for (const version of excessVersions) {
        const versionAbsPath = this.storageEngine.getVersionAbsolutePath(
          poolRoot,
          file.ownerId,
          file.id,
          version.versionNumber,
        );
        await this.storageEngine
          .removePathSafely(poolRoot, versionAbsPath)
          .catch(() => undefined);

        await this.prisma.fileVersion.delete({ where: { id: version.id } });
        await this.storageEngine.adjustUsedBytes(
          file.ownerId,
          -version.sizeBytes,
        );

        prunedVersions += 1;
        totalFreedBytes += version.sizeBytes;
      }
    }

    await this.prisma.retentionPolicy.update({
      where: { id: 'default' },
      data: { lastCleanupAt: new Date() },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: actor.sub,
        action: 'RETENTION_CLEANUP_RUN',
        targetType: 'RetentionPolicy',
        targetId: 'default',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        approvedByMasterPin: meta.approvedByMasterPin,
        metadata: {
          purgedTrashFiles,
          purgedTrashFolders,
          prunedVersions,
          freedBytes: totalFreedBytes.toString(),
        },
      },
    });

    return {
      purgedTrashFiles,
      purgedTrashFolders,
      prunedVersions,
      freedBytes: totalFreedBytes.toString(),
    };
  }

  // ==========================================================================
  // PRIVATE HELPERS & SCHEDULER
  // ==========================================================================

  private async checkScheduledBackup(): Promise<void> {
    if (this.isBackupRunning) {
      return;
    }

    const dbReady = await this.prisma.isHealthy();
    if (!dbReady) {
      return;
    }

    try {
      const policy = await this.prisma.retentionPolicy.findUnique({
        where: { id: 'default' },
      });

      if (!policy || !policy.backupEnabled) {
        return;
      }

      const lastSuccess = await this.prisma.backupJobLog.findFirst({
        where: { status: 'SUCCESS' },
        orderBy: { startedAt: 'desc' },
        select: { startedAt: true },
      });

      const intervalMs = policy.backupIntervalHours * 60 * 60 * 1000;
      const lastRunMs = lastSuccess?.startedAt.getTime() ?? 0;

      if (Date.now() - lastRunMs >= intervalMs) {
        this.logger.log('Running scheduled system backup...');
        await this.runBackup('SCHEDULED', null, {
          ipAddress: null,
          userAgent: 'backup-scheduler',
          approvedByMasterPin: false,
        });
      }
    } catch (error) {
      this.logger.warn(
        `Scheduled backup check skipped: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private async performDatabaseBackup(
    poolRoot: string,
    backupDir: string,
  ): Promise<bigint> {
    const databaseUrl = this.configService.get<string>('DATABASE_URL')?.trim();
    const dumpPath = this.storageEngine.resolveSafePath(
      backupDir,
      'fmkal-db.dump',
    );
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, dumpPath);

    if (databaseUrl) {
      try {
        const parsedDb = new URL(databaseUrl);
        const pgArgs: string[] = ['-F', 'c', '-f', dumpPath];
        if (parsedDb.hostname) {
          pgArgs.push('-h', parsedDb.hostname);
        }
        if (parsedDb.port) {
          pgArgs.push('-p', parsedDb.port);
        }
        if (parsedDb.username) {
          pgArgs.push('-U', decodeURIComponent(parsedDb.username));
        }
        const dbName = parsedDb.pathname.replace(/^\/+/, '');
        if (dbName) {
          pgArgs.push('-d', decodeURIComponent(dbName));
        }

        const pgEnv: NodeJS.ProcessEnv = { ...process.env };
        if (parsedDb.password) {
          pgEnv.PGPASSWORD = decodeURIComponent(parsedDb.password);
        }
        const sslMode = parsedDb.searchParams.get('sslmode');
        if (sslMode) {
          pgEnv.PGSSLMODE = sslMode;
        }

        await execFileAsync('pg_dump', pgArgs, {
          timeout: 120_000,
          windowsHide: true,
          env: pgEnv,
        });
        const stat = await fsp.stat(dumpPath);
        return BigInt(stat.size);
      } catch (error) {
        this.logger.warn(
          `pg_dump unavailable or failed (${error instanceof Error ? error.message : 'unknown'}); writing safe JSON snapshot instead.`,
        );
      }
    }

    // Safe development fallback: sanitized table counts & system metadata snapshot (never exports password hashes/secrets)
    const [
      userCount,
      folderCount,
      fileCount,
      versionCount,
      groupCount,
      shareCount,
      publicLinkCount,
      storagePools,
      sysConfig,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.folder.count(),
      this.prisma.fileItem.count(),
      this.prisma.fileVersion.count(),
      this.prisma.group.count(),
      this.prisma.shareAcl.count(),
      this.prisma.publicLink.count(),
      this.prisma.storagePool.findMany({
        select: {
          id: true,
          name: true,
          slug: true,
          type: true,
          mountPath: true,
          isDefault: true,
          isActive: true,
        },
      }),
      this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: {
          initialized: true,
          siteName: true,
          maintenanceMode: true,
          demoResetIntervalMin: true,
        },
      }),
    ]);

    const snapshotPayload = JSON.stringify(
      {
        format: 'fmkal-json-snapshot-v1',
        createdAt: new Date().toISOString(),
        counts: {
          users: userCount,
          folders: folderCount,
          files: fileCount,
          versions: versionCount,
          groups: groupCount,
          shares: shareCount,
          publicLinks: publicLinkCount,
        },
        systemConfig: sysConfig,
        storagePools,
      },
      null,
      2,
    );

    const snapshotBuffer = Buffer.from(snapshotPayload, 'utf8');
    const snapshotPath = this.storageEngine.resolveSafePath(
      backupDir,
      'db-snapshot.json',
    );
    await this.storageEngine.writeFileSafely(
      poolRoot,
      snapshotPath,
      snapshotBuffer,
    );

    return BigInt(snapshotBuffer.length);
  }

  private formatBackupTimestamp(date: Date): string {
    const pad = (n: number): string => n.toString().padStart(2, '0');
    return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  }

  private toRetentionPolicyDto(policy: RetentionPolicy): RetentionPolicyDto {
    return {
      trashRetentionDays: policy.trashRetentionDays,
      maxFileVersions: policy.maxFileVersions,
      backupEnabled: policy.backupEnabled,
      backupIntervalHours: policy.backupIntervalHours,
      backupTargetSubdir: policy.backupTargetSubdir,
      lastCleanupAt: policy.lastCleanupAt
        ? policy.lastCleanupAt.toISOString()
        : null,
      updatedAt: policy.updatedAt.toISOString(),
    };
  }

  private toBackupJobLogDto(job: BackupJobLog): BackupJobLogDto {
    return {
      id: job.id,
      trigger: job.trigger as BackupTriggerType,
      status: job.status as BackupJobStatusType,
      targetPath: job.targetPath,
      dbDumpSizeBytes:
        job.dbDumpSizeBytes !== null ? job.dbDumpSizeBytes.toString() : null,
      filesBackupBytes:
        job.filesBackupBytes !== null ? job.filesBackupBytes.toString() : null,
      errorMessage: job.errorMessage,
      startedAt: job.startedAt.toISOString(),
      finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
    };
  }
}
