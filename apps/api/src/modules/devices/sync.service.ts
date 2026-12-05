import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DeviceStatus,
  SyncConflictPolicy,
  SyncDirection,
  UserRole,
  type SyncGroupDto,
  type SyncGroupMemberDto,
  type SyncRunResultDto,
} from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BillingService } from '../billing/billing.service';
import { AgentGatewayService } from './agent-gateway.service';
import type { DeviceRequestMeta } from './devices.service';
import type { AddSyncMemberDto, CreateSyncGroupDto } from './dto/devices.dto';

const MAX_SYNC_FILES_PER_MEMBER = 200;
const MAX_SYNC_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
const MAX_RECURSION_DEPTH = 10;
const MAX_SYNC_ERRORS = 50;

const SYNC_GROUP_INCLUDE = {
  members: {
    include: {
      device: {
        select: {
          id: true,
          name: true,
          status: true,
          revokedAt: true,
        },
      },
      root: {
        select: {
          id: true,
          label: true,
          isReadOnly: true,
          isActive: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} satisfies Prisma.SyncGroupInclude;

type SyncGroupWithMembers = Prisma.SyncGroupGetPayload<{
  include: typeof SYNC_GROUP_INCLUDE;
}>;

type SyncMemberWithMeta = SyncGroupWithMembers['members'][number];

interface ScannedSyncFile {
  relativePath: string;
  relInGroup: string;
  name: string;
  sizeBytes: bigint;
  mtimeMs: bigint;
  sha256: string | null;
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private readonly runningGroups = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly agentGateway: AgentGatewayService,
    private readonly billingService: BillingService,
  ) {}

  async listSyncGroups(
    currentUser: AuthenticatedUser,
  ): Promise<SyncGroupDto[]> {
    const groups = await this.prisma.syncGroup.findMany({
      where: { ownerId: currentUser.sub },
      include: SYNC_GROUP_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });

    return groups.map((group) => this.toSyncGroupDto(group));
  }

  async createSyncGroup(
    currentUser: AuthenticatedUser,
    dto: CreateSyncGroupDto,
  ): Promise<SyncGroupDto> {
    this.assertNotDemo(currentUser);
    await this.billingService.assertCanUseAutoSync(currentUser.sub);

    const conflictPolicy = dto.conflictPolicy ?? SyncConflictPolicy.KEEP_BOTH;
    if (conflictPolicy !== SyncConflictPolicy.KEEP_BOTH) {
      await this.billingService.assertFeature(
        currentUser.sub,
        'advancedConflictManagement',
        'billing.errors.advancedConflictRequired',
      );
    }

    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException({
        code: 'INVALID_SYNC_GROUP_NAME',
        messageKey: 'errors.invalidInput',
      });
    }

    const group = await this.prisma.syncGroup.create({
      data: {
        ownerId: currentUser.sub,
        name,
        conflictPolicy: dto.conflictPolicy ?? SyncConflictPolicy.KEEP_BOTH,
      },
      include: SYNC_GROUP_INCLUDE,
    });

    return this.toSyncGroupDto(group);
  }

  async deleteSyncGroup(
    currentUser: AuthenticatedUser,
    groupId: string,
  ): Promise<{ deleted: boolean; groupId: string }> {
    this.assertNotDemo(currentUser);

    if (this.runningGroups.has(groupId)) {
      throw new ConflictException({
        code: 'SYNC_GROUP_RUNNING',
        messageKey: 'devices.errors.syncGroupRunning',
      });
    }

    const existing = await this.prisma.syncGroup.findFirst({
      where: { id: groupId, ownerId: currentUser.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'SYNC_GROUP_NOT_FOUND',
        messageKey: 'devices.errors.syncGroupNotFound',
      });
    }

    await this.prisma.syncGroup.delete({
      where: { id: existing.id },
    });

    return { deleted: true, groupId: existing.id };
  }

  async addMember(
    currentUser: AuthenticatedUser,
    groupId: string,
    dto: AddSyncMemberDto,
  ): Promise<SyncGroupDto> {
    this.assertNotDemo(currentUser);
    await this.billingService.assertCanUseAutoSync(currentUser.sub);

    const group = await this.prisma.syncGroup.findFirst({
      where: { id: groupId, ownerId: currentUser.sub },
      select: { id: true },
    });

    if (!group) {
      throw new NotFoundException({
        code: 'SYNC_GROUP_NOT_FOUND',
        messageKey: 'devices.errors.syncGroupNotFound',
      });
    }

    const device = await this.prisma.storageDevice.findFirst({
      where: { id: dto.deviceId, ownerId: currentUser.sub },
      select: { id: true, status: true, revokedAt: true },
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

    const root = await this.prisma.deviceAllowedRoot.findFirst({
      where: {
        id: dto.rootId,
        deviceId: device.id,
        isActive: true,
      },
      select: { id: true, isReadOnly: true },
    });

    if (!root) {
      throw new NotFoundException({
        code: 'DEVICE_ROOT_NOT_FOUND',
        messageKey: 'devices.errors.rootNotFound',
      });
    }

    const direction = dto.direction ?? SyncDirection.BIDIRECTIONAL;
    if (
      root.isReadOnly &&
      (direction === SyncDirection.BIDIRECTIONAL ||
        direction === SyncDirection.RECEIVE_ONLY)
    ) {
      throw new BadRequestException({
        code: 'DEVICE_ROOT_READ_ONLY',
        messageKey: 'devices.errors.rootReadOnly',
      });
    }

    const subfolderPath = this.normalizeSubfolderPath(dto.subfolderPath);

    try {
      await this.prisma.syncGroupMember.create({
        data: {
          syncGroupId: group.id,
          deviceId: device.id,
          rootId: root.id,
          subfolderPath,
          direction,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException({
          code: 'SYNC_MEMBER_EXISTS',
          messageKey: 'devices.errors.syncMemberExists',
        });
      }
      throw error;
    }

    const updated = await this.prisma.syncGroup.findUniqueOrThrow({
      where: { id: group.id },
      include: SYNC_GROUP_INCLUDE,
    });

    return this.toSyncGroupDto(updated);
  }

  async removeMember(
    currentUser: AuthenticatedUser,
    groupId: string,
    memberId: string,
  ): Promise<SyncGroupDto> {
    this.assertNotDemo(currentUser);

    const group = await this.prisma.syncGroup.findFirst({
      where: { id: groupId, ownerId: currentUser.sub },
      select: { id: true },
    });

    if (!group) {
      throw new NotFoundException({
        code: 'SYNC_GROUP_NOT_FOUND',
        messageKey: 'devices.errors.syncGroupNotFound',
      });
    }

    const member = await this.prisma.syncGroupMember.findFirst({
      where: { id: memberId, syncGroupId: group.id },
      select: { id: true },
    });

    if (!member) {
      throw new NotFoundException({
        code: 'SYNC_MEMBER_NOT_FOUND',
        messageKey: 'devices.errors.syncMemberNotFound',
      });
    }

    await this.prisma.syncGroupMember.delete({
      where: { id: member.id },
    });

    const updated = await this.prisma.syncGroup.findUniqueOrThrow({
      where: { id: group.id },
      include: SYNC_GROUP_INCLUDE,
    });

    return this.toSyncGroupDto(updated);
  }

  async runSyncGroup(
    currentUser: AuthenticatedUser,
    groupId: string,
    meta: DeviceRequestMeta,
  ): Promise<SyncRunResultDto> {
    this.assertNotDemo(currentUser);
    await this.billingService.assertCanUseAutoSync(currentUser.sub);

    const group = await this.prisma.syncGroup.findFirst({
      where: { id: groupId, ownerId: currentUser.sub },
      include: SYNC_GROUP_INCLUDE,
    });

    if (!group) {
      throw new NotFoundException({
        code: 'SYNC_GROUP_NOT_FOUND',
        messageKey: 'devices.errors.syncGroupNotFound',
      });
    }

    if (!group.isActive) {
      throw new BadRequestException({
        code: 'SYNC_GROUP_INACTIVE',
        messageKey: 'devices.errors.syncGroupInactive',
      });
    }

    if (this.runningGroups.has(group.id)) {
      throw new ConflictException({
        code: 'SYNC_GROUP_RUNNING',
        messageKey: 'devices.errors.syncGroupRunning',
      });
    }

    this.runningGroups.add(group.id);
    try {
      return await this.executeSyncRun(currentUser, group, meta);
    } finally {
      this.runningGroups.delete(group.id);
    }
  }

  private async executeSyncRun(
    currentUser: AuthenticatedUser,
    group: SyncGroupWithMembers,
    meta: DeviceRequestMeta,
  ): Promise<SyncRunResultDto> {
    const errors: string[] = [];
    const pushError = (message: string) => {
      if (errors.length < MAX_SYNC_ERRORS) {
        errors.push(message.slice(0, 300));
      }
    };

    const onlineMembers: SyncMemberWithMeta[] = [];
    let skippedOfflineDevices = 0;

    for (const member of group.members) {
      const isRevoked =
        member.device.status === DeviceStatus.REVOKED ||
        member.device.revokedAt !== null;
      const isOnline =
        !isRevoked &&
        member.root.isActive &&
        this.agentGateway.isDeviceConnected(member.deviceId);

      if (isOnline) {
        onlineMembers.push(member);
      } else {
        skippedOfflineDevices += 1;
      }
    }

    let filesScanned = 0;
    let filesTransferred = 0;
    let filesSkippedIdentical = 0;
    let conflictsCreated = 0;

    if (onlineMembers.length >= 2) {
      const memberFiles = new Map<string, Map<string, ScannedSyncFile>>();
      const allRelPaths = new Set<string>();

      for (const member of onlineMembers) {
        try {
          const scanned = await this.scanMemberFiles(member);
          memberFiles.set(member.id, scanned);
          for (const relInGroup of scanned.keys()) {
            allRelPaths.add(relInGroup);
          }
        } catch (err) {
          pushError(
            `Scan failed on ${member.device.name}: ${this.extractSafeError(err)}`,
          );
          memberFiles.set(member.id, new Map());
        }
      }

      filesScanned = allRelPaths.size;
      const sortedRelPaths = Array.from(allRelPaths).sort();

      for (const relInGroup of sortedRelPaths) {
        const candidates: Array<{
          member: SyncMemberWithMeta;
          file: ScannedSyncFile;
        }> = [];

        for (const member of onlineMembers) {
          const file = memberFiles.get(member.id)?.get(relInGroup);
          if (!file) {
            continue;
          }
          if (
            member.direction === SyncDirection.BIDIRECTIONAL ||
            member.direction === SyncDirection.SEND_ONLY
          ) {
            candidates.push({ member, file });
          }
        }

        if (candidates.length === 0) {
          continue;
        }

        candidates.sort((a, b) => {
          if (a.file.mtimeMs !== b.file.mtimeMs) {
            return b.file.mtimeMs > a.file.mtimeMs ? 1 : -1;
          }
          if (a.file.sizeBytes !== b.file.sizeBytes) {
            return b.file.sizeBytes > a.file.sizeBytes ? 1 : -1;
          }
          return a.member.createdAt.getTime() - b.member.createdAt.getTime();
        });

        const source = candidates[0];
        if (source.file.sizeBytes > BigInt(MAX_SYNC_FILE_BYTES)) {
          pushError(
            `Skipped "${relInGroup}" from ${source.member.device.name}: exceeds 25 MiB sync limit`,
          );
          continue;
        }

        let sourceSha256: string | null = source.file.sha256;
        let sourceBuffer: Buffer | null = null;

        for (const target of onlineMembers) {
          if (target.id === source.member.id) {
            continue;
          }

          if (
            target.root.isReadOnly ||
            (target.direction !== SyncDirection.BIDIRECTIONAL &&
              target.direction !== SyncDirection.RECEIVE_ONLY)
          ) {
            continue;
          }

          const targetFile = memberFiles.get(target.id)?.get(relInGroup);
          const targetFullPath = this.joinRelativePath(
            target.subfolderPath,
            relInGroup,
          );

          try {
            if (targetFile) {
              const sameMeta =
                targetFile.sizeBytes === source.file.sizeBytes &&
                targetFile.mtimeMs === source.file.mtimeMs;

              if (
                sameMeta &&
                (!sourceSha256 ||
                  !targetFile.sha256 ||
                  sourceSha256 === targetFile.sha256)
              ) {
                filesSkippedIdentical += 1;
                continue;
              }

              // Different size or mtime — verify SHA-256 via agent to delta-skip identical content
              if (!sourceSha256) {
                const srcHashRes = await this.agentGateway.requestHash(
                  source.member.deviceId,
                  source.member.rootId,
                  source.file.relativePath,
                );
                sourceSha256 = srcHashRes.sha256;
                source.file.sha256 = srcHashRes.sha256;
              }

              let targetSha256 = targetFile.sha256;
              if (!targetSha256) {
                const tgtHashRes = await this.agentGateway.requestHash(
                  target.deviceId,
                  target.rootId,
                  targetFile.relativePath,
                );
                targetSha256 = tgtHashRes.sha256;
                targetFile.sha256 = tgtHashRes.sha256;
              }

              if (sourceSha256 && targetSha256 && sourceSha256 === targetSha256) {
                filesSkippedIdentical += 1;
                continue;
              }

              if (group.conflictPolicy === SyncConflictPolicy.KEEP_BOTH) {
                const conflictFullPath = this.buildConflictPath(
                  targetFullPath,
                  target.device.name,
                );
                await this.agentGateway.requestMove(
                  target.deviceId,
                  target.rootId,
                  targetFullPath,
                  conflictFullPath,
                );
                await this.upsertDeviceFileEntry(
                  target.deviceId,
                  target.rootId,
                  conflictFullPath,
                  targetFile.sizeBytes,
                  targetFile.mtimeMs,
                  targetSha256,
                ).catch(() => undefined);
                conflictsCreated += 1;
              }
            }

            if (sourceBuffer === null) {
              sourceBuffer = await this.readAgentFileToBuffer(
                source.member.deviceId,
                source.member.rootId,
                source.file.relativePath,
              );
            }

            await this.ensureParentDirectory(
              target.deviceId,
              target.rootId,
              targetFullPath,
            );

            const writeResult = await this.agentGateway.writeBufferToAgent(
              target.deviceId,
              target.rootId,
              targetFullPath,
              sourceBuffer,
            );

            await this.upsertDeviceFileEntry(
              target.deviceId,
              target.rootId,
              targetFullPath,
              BigInt(writeResult.sizeBytes),
              BigInt(writeResult.mtimeMs),
              writeResult.sha256 ?? sourceSha256,
            );

            filesTransferred += 1;
          } catch (err) {
            pushError(
              `Sync failed for "${relInGroup}" -> ${target.device.name}: ${this.extractSafeError(err)}`,
            );
          }
        }
      }
    }

    const syncedAt = new Date();
    const onlineMemberIds = onlineMembers.map((m) => m.id);

    await this.prisma.$transaction([
      this.prisma.syncGroup.update({
        where: { id: group.id },
        data: { lastSyncedAt: syncedAt },
      }),
      ...(onlineMemberIds.length > 0
        ? [
            this.prisma.syncGroupMember.updateMany({
              where: { id: { in: onlineMemberIds } },
              data: { lastSyncedAt: syncedAt },
            }),
          ]
        : []),
    ]);

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'SYNC_GROUP_RUN',
        targetType: 'SyncGroup',
        targetId: group.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          groupName: group.name,
          onlineMembers: onlineMembers.length,
          skippedOfflineDevices,
          filesScanned,
          filesTransferred,
          filesSkippedIdentical,
          conflictsCreated,
          errorCount: errors.length,
        },
      },
    });

    this.logger.log(
      `Sync group ${group.id} finished: scanned=${filesScanned}, transferred=${filesTransferred}, skipped=${filesSkippedIdentical}, conflicts=${conflictsCreated}, offline=${skippedOfflineDevices}`,
    );

    return {
      syncGroupId: group.id,
      syncedAt: syncedAt.toISOString(),
      onlineMembers: onlineMembers.length,
      skippedOfflineDevices,
      filesScanned,
      filesTransferred,
      filesSkippedIdentical,
      conflictsCreated,
      errors,
    };
  }

  private async scanMemberFiles(
    member: SyncMemberWithMeta,
  ): Promise<Map<string, ScannedSyncFile>> {
    const files = new Map<string, ScannedSyncFile>();
    const queue: Array<{ path: string; depth: number }> = [
      { path: member.subfolderPath, depth: 0 },
    ];
    const visitedDirs = new Set<string>();

    while (queue.length > 0 && files.size < MAX_SYNC_FILES_PER_MEMBER) {
      const current = queue.shift()!;
      if (visitedDirs.has(current.path)) {
        continue;
      }
      visitedDirs.add(current.path);

      let entries;
      try {
        entries = await this.agentGateway.requestList(
          member.deviceId,
          member.rootId,
          current.path,
        );
      } catch (err) {
        if (
          current.path === member.subfolderPath &&
          err instanceof NotFoundException
        ) {
          return files;
        }
        throw err;
      }

      for (const entry of entries) {
        if (entry.isDir) {
          if (current.depth < MAX_RECURSION_DEPTH) {
            queue.push({
              path: entry.relativePath,
              depth: current.depth + 1,
            });
          }
          continue;
        }

        if (files.size >= MAX_SYNC_FILES_PER_MEMBER) {
          break;
        }

        const relInGroup = this.stripSubfolderPrefix(
          entry.relativePath,
          member.subfolderPath,
        );
        if (!relInGroup) {
          continue;
        }

        files.set(relInGroup, {
          relativePath: entry.relativePath,
          relInGroup,
          name: entry.name,
          sizeBytes: BigInt(entry.sizeBytes),
          mtimeMs: BigInt(entry.mtimeMs),
          sha256: entry.sha256,
        });
      }
    }

    return files;
  }

  private async readAgentFileToBuffer(
    deviceId: string,
    rootId: string,
    relativePath: string,
  ): Promise<Buffer> {
    const { stream, totalBytes } = await this.agentGateway.openReadStream(
      deviceId,
      rootId,
      relativePath,
    );

    if (totalBytes !== undefined && totalBytes > MAX_SYNC_FILE_BYTES) {
      stream.destroy();
      throw new BadRequestException({
        code: 'SYNC_FILE_TOO_LARGE',
        messageKey: 'devices.errors.fileTooLarge',
      });
    }

    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let accumulated = 0;
      let settled = false;

      const finishError = (err: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        stream.destroy();
        reject(err);
      };

      stream.on('data', (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        accumulated += buf.length;
        if (accumulated > MAX_SYNC_FILE_BYTES) {
          finishError(
            new BadRequestException({
              code: 'SYNC_FILE_TOO_LARGE',
              messageKey: 'devices.errors.fileTooLarge',
            }),
          );
          return;
        }
        chunks.push(buf);
      });

      stream.on('end', () => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(Buffer.concat(chunks, accumulated));
      });

      stream.on('error', (err) => {
        finishError(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private async ensureParentDirectory(
    deviceId: string,
    rootId: string,
    fileRelativePath: string,
  ): Promise<void> {
    const lastSlash = fileRelativePath.lastIndexOf('/');
    if (lastSlash <= 0) {
      return;
    }

    const parentPath = fileRelativePath.slice(0, lastSlash);
    try {
      await this.agentGateway.requestMkdir(deviceId, rootId, parentPath);
    } catch (err) {
      // Ignore if directory already exists
      if (err instanceof ConflictException) {
        return;
      }
      // Some agents return ALREADY_EXISTS / EEXIST mapped to BadRequest or Conflict
      const msg = this.extractSafeError(err).toUpperCase();
      if (msg.includes('EXIST')) {
        return;
      }
      this.logger.debug(
        `ensureParentDirectory(${parentPath}) on ${deviceId}: ${msg}`,
      );
    }
  }

  private async upsertDeviceFileEntry(
    deviceId: string,
    rootId: string,
    relativePath: string,
    sizeBytes: bigint,
    mtimeMs: bigint,
    sha256: string | null,
  ): Promise<void> {
    const segments = relativePath.split('/');
    const name = segments[segments.length - 1] ?? relativePath;

    await this.prisma.deviceFileEntry.upsert({
      where: {
        rootId_relativePath: {
          rootId,
          relativePath,
        },
      },
      create: {
        deviceId,
        rootId,
        relativePath,
        name,
        isDir: false,
        sizeBytes,
        mtimeMs,
        sha256,
      },
      update: {
        name,
        isDir: false,
        sizeBytes,
        mtimeMs,
        sha256,
      },
    });
  }

  private buildConflictPath(targetFullPath: string, deviceName: string): string {
    const lastSlash = targetFullPath.lastIndexOf('/');
    const dir = lastSlash >= 0 ? targetFullPath.slice(0, lastSlash) : '';
    const fileName =
      lastSlash >= 0 ? targetFullPath.slice(lastSlash + 1) : targetFullPath;

    const lastDot = fileName.lastIndexOf('.');
    const hasExt = lastDot > 0 && lastDot < fileName.length - 1;
    const stem = hasExt ? fileName.slice(0, lastDot) : fileName;
    const ext = hasExt ? fileName.slice(lastDot) : '';

    const safeDeviceName =
      deviceName
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32) || 'device';

    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;

    const conflictName = `${stem} (conflict ${safeDeviceName} ${stamp})${ext}`;
    return dir ? `${dir}/${conflictName}` : conflictName;
  }

  private normalizeSubfolderPath(rawPath?: string): string {
    if (!rawPath || !rawPath.trim()) {
      return '';
    }

    if (/[\x00-\x1f\x7f:]/.test(rawPath)) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'devices.errors.invalidPath',
      });
    }

    const normalized = rawPath
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/+/g, '/')
      .replace(/^\/+|\/+$/g, '');

    if (!normalized) {
      return '';
    }

    const segments = normalized.split('/');
    if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'devices.errors.invalidPath',
      });
    }

    return normalized;
  }

  private stripSubfolderPrefix(
    fullRelativePath: string,
    subfolderPath: string,
  ): string | null {
    if (!subfolderPath) {
      return fullRelativePath;
    }

    const prefix = `${subfolderPath}/`;
    if (!fullRelativePath.startsWith(prefix)) {
      return null;
    }

    const stripped = fullRelativePath.slice(prefix.length);
    return stripped.length > 0 ? stripped : null;
  }

  private joinRelativePath(base: string, rel: string): string {
    if (!base) {
      return rel;
    }
    return `${base}/${rel}`;
  }

  private assertNotDemo(currentUser: AuthenticatedUser): void {
    if (currentUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }
  }

  private extractSafeError(err: unknown): string {
    if (err instanceof HttpException) {
      const response = err.getResponse();
      if (typeof response === 'string') {
        return response.slice(0, 200);
      }
      if (response && typeof response === 'object') {
        const record = response as Record<string, unknown>;
        if (typeof record.code === 'string') {
          return record.code.slice(0, 128);
        }
        if (typeof record.message === 'string') {
          return record.message.slice(0, 200);
        }
      }
      return err.message.slice(0, 200);
    }

    if (err instanceof Error) {
      return err.message.slice(0, 200);
    }

    return 'UNKNOWN_ERROR';
  }

  private toSyncGroupDto(group: SyncGroupWithMembers): SyncGroupDto {
    return {
      id: group.id,
      ownerId: group.ownerId,
      name: group.name,
      conflictPolicy: group.conflictPolicy as SyncConflictPolicy,
      isActive: group.isActive,
      lastSyncedAt: group.lastSyncedAt ? group.lastSyncedAt.toISOString() : null,
      createdAt: group.createdAt.toISOString(),
      updatedAt: group.updatedAt.toISOString(),
      members: group.members.map(
        (member): SyncGroupMemberDto => ({
          id: member.id,
          syncGroupId: member.syncGroupId,
          deviceId: member.deviceId,
          deviceName: member.device.name,
          deviceStatus: member.device.status as DeviceStatus,
          rootId: member.rootId,
          rootLabel: member.root.label,
          isReadOnly: member.root.isReadOnly,
          subfolderPath: member.subfolderPath,
          direction: member.direction as SyncDirection,
          lastSyncedAt: member.lastSyncedAt
            ? member.lastSyncedAt.toISOString()
            : null,
          createdAt: member.createdAt.toISOString(),
        }),
      ),
    };
  }
}
