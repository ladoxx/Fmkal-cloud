import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  DEMO_QUOTA_BYTES,
  DeviceStatus,
  DeviceStorageMode,
  SUBSCRIPTION_PLANS,
  StoragePoolType,
  SubscriptionPlan,
  SyncConflictPolicy,
  UserRole,
  type AdminAuditLogItemDto,
  type AdminBillingOverviewDto,
  type AdminFamilyGroupDto,
  type AdminGroupDto,
  type AdminResetPasswordResponse,
  type AdminSessionItemDto,
  type AdminSystemSettingsDto,
  type AdminUserItemDto,
  type AdminV2OverviewDto,
  type EmailTemplateDto,
  type PublicLinkDto,
  type SmtpConfigDto,
  type StoragePoolInfo,
  type SystemAnnouncementLevel,
} from '@fmkal/shared';
import { ConfigService } from '@nestjs/config';
import type { User } from '@prisma/client';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { RedisSecurityService } from '../../common/redis-security.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { AgentGatewayService } from '../devices/agent-gateway.service';
import { CryptoService } from '../security/crypto.service';
import { MailService } from '../security/mail.service';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  AdminCreateStoragePoolDto,
  AdminCreateUserDto,
  AdminUpdateStoragePoolDto,
  AdminUpdateUserDto,
  CreateGroupDto,
  TestEmailTemplateDto,
  UpdateEmailTemplateDto,
  UpdateMasterApprovalPinDto,
  UpdateSmtpConfigDto,
  UpdateSystemSettingsDto,
} from './dto/admin.dto';

export interface AdminRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
  approvedByMasterPin: boolean;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly mailService: MailService,
    private readonly storageEngine: StorageEngineService,
    private readonly agentGateway: AgentGatewayService,
    private readonly redisSecurity: RedisSecurityService,
    private readonly configService: ConfigService,
  ) {}

  // ==========================================================================
  // USER MANAGEMENT (SUPER_ADMIN IMMUTABLE)
  // ==========================================================================

  async listUsers(): Promise<AdminUserItemDto[]> {
    const users = await this.prisma.user.findMany({
      orderBy: [{ createdAt: 'asc' }],
    });
    return users.map((u) => this.toAdminUserItemDto(u));
  }

  async createUser(
    actor: AuthenticatedUser,
    dto: AdminCreateUserDto,
    meta: AdminRequestMeta,
  ): Promise<AdminUserItemDto> {
    if (dto.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    const username = dto.username.trim().toLowerCase();
    const email = dto.email.trim().toLowerCase();

    const existing = await this.prisma.user.findFirst({
      where: {
        OR: [{ username }, { email }],
      },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException({
        code: 'USER_ALREADY_EXISTS',
        messageKey: 'admin.errors.userAlreadyExists',
      });
    }

    if (
      dto.subscriptionPlan !== undefined &&
      dto.subscriptionPlan !== SubscriptionPlan.FREE &&
      actor.role !== UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY_BILLING',
        messageKey: 'errors.forbidden',
      });
    }

    const passwordHash = await this.crypto.hashSecret(dto.password);
    const quotaBytes =
      dto.role === UserRole.DEMO
        ? BigInt(DEMO_QUOTA_BYTES)
        : dto.quotaBytes !== null
          ? BigInt(dto.quotaBytes)
          : null;

    const created = await this.prisma.user.create({
      data: {
        username,
        email,
        displayName: dto.displayName.trim(),
        passwordHash,
        role: dto.role,
        quotaBytes,
        discoveryPolicy: dto.role === UserRole.DEMO ? 'NOBODY' : 'CONTACTS_ONLY',
        subscriptionPlan: dto.subscriptionPlan ?? 'FREE',
        subscriptionUpdatedAt: dto.subscriptionPlan ? new Date() : null,
        enabledModules: dto.enabledModules ?? [],
        isActive: true,
      },
    });

    await this.writeAudit(
      actor,
      'ADMIN_USER_CREATED',
      'User',
      created.id,
      meta,
      { username: created.username, role: created.role },
    );

    return this.toAdminUserItemDto(created);
  }

  async updateUser(
    actor: AuthenticatedUser,
    targetUserId: string,
    dto: AdminUpdateUserDto,
    meta: AdminRequestMeta,
  ): Promise<AdminUserItemDto> {
    if (dto.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!target) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (target.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    if (target.id === actor.sub && dto.isActive === false) {
      throw new BadRequestException({
        code: 'CANNOT_DEACTIVATE_SELF',
        messageKey: 'admin.errors.cannotDeactivateSelf',
      });
    }

    if (
      dto.subscriptionPlan !== undefined &&
      actor.role !== UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_ONLY_BILLING',
        messageKey: 'errors.forbidden',
      });
    }

    const nextRole = dto.role ?? (target.role as UserRole);
    let nextQuotaBytes: bigint | null | undefined = undefined;
    if (nextRole === UserRole.DEMO) {
      nextQuotaBytes = BigInt(DEMO_QUOTA_BYTES);
    } else if (dto.quotaBytes !== undefined) {
      nextQuotaBytes = dto.quotaBytes !== null ? BigInt(dto.quotaBytes) : null;
    }

    const updated = await this.prisma.user.update({
      where: { id: target.id },
      data: {
        ...(dto.displayName !== undefined
          ? { displayName: dto.displayName.trim() }
          : {}),
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(nextQuotaBytes !== undefined ? { quotaBytes: nextQuotaBytes } : {}),
        ...(dto.subscriptionPlan !== undefined
          ? {
              subscriptionPlan: dto.subscriptionPlan,
              subscriptionUpdatedAt: new Date(),
            }
          : {}),
        ...(dto.enabledModules !== undefined
          ? { enabledModules: dto.enabledModules }
          : {}),
      },
    });

    if (
      dto.subscriptionPlan !== undefined &&
      dto.subscriptionPlan !== SubscriptionPlan.FAMILY &&
      target.subscriptionPlan === SubscriptionPlan.FAMILY
    ) {
      const oldMembers = await this.prisma.user.findMany({
        where: { familyOwnerId: target.id },
        select: { id: true },
      });
      await this.prisma.user.updateMany({
        where: { familyOwnerId: target.id },
        data: { familyOwnerId: null },
      });
      await this.prisma.familyInvite.updateMany({
        where: { ownerId: target.id, status: 'PENDING' },
        data: { status: 'CANCELLED', respondedAt: new Date() },
      });
      if (target.familySharedGroupId && oldMembers.length > 0) {
        await this.prisma.groupMember.deleteMany({
          where: {
            groupId: target.familySharedGroupId,
            userId: { in: oldMembers.map((m) => m.id) },
          },
        });
      }
    }

    if (dto.isActive === false) {
      await this.prisma.session.updateMany({
        where: { userId: target.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    await this.writeAudit(
      actor,
      'ADMIN_USER_UPDATED',
      'User',
      updated.id,
      meta,
      {
        username: updated.username,
        role: updated.role,
        isActive: updated.isActive,
        subscriptionPlan: updated.subscriptionPlan,
      },
    );

    return this.toAdminUserItemDto(updated);
  }

  async deleteUser(
    actor: AuthenticatedUser,
    targetUserId: string,
    meta: AdminRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, role: true },
    });

    if (!target) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (target.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    if (target.id === actor.sub) {
      throw new BadRequestException({
        code: 'CANNOT_DELETE_SELF',
        messageKey: 'admin.errors.cannotDeleteSelf',
      });
    }

    await this.prisma.user.delete({ where: { id: target.id } });
    await this.storageEngine.purgeUserDirectories(target.id, target.username);

    await this.writeAudit(
      actor,
      'ADMIN_USER_DELETED',
      'User',
      target.id,
      meta,
      { username: target.username, role: target.role },
    );

    return { deleted: true, id: target.id };
  }

  // ==========================================================================
  // GROUP MANAGEMENT
  // ==========================================================================

  async listGroups(): Promise<AdminGroupDto[]> {
    const groups = await this.prisma.group.findMany({
      include: {
        members: {
          include: {
            user: {
              select: { id: true, username: true, displayName: true },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return groups.map((group) => ({
      id: group.id,
      name: group.name,
      description: group.description,
      members: group.members.map((member) => ({
        userId: member.user.id,
        username: member.user.username,
        displayName: member.user.displayName,
        role: member.role,
      })),
      createdAt: group.createdAt.toISOString(),
    }));
  }

  async createGroup(
    actor: AuthenticatedUser,
    dto: CreateGroupDto,
    meta: AdminRequestMeta,
  ): Promise<AdminGroupDto> {
    const created = await this.prisma.group.create({
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        createdById: actor.sub,
      },
    });

    await this.writeAudit(
      actor,
      'ADMIN_GROUP_CREATED',
      'Group',
      created.id,
      meta,
      { name: created.name },
    );

    return {
      id: created.id,
      name: created.name,
      description: created.description,
      members: [],
      createdAt: created.createdAt.toISOString(),
    };
  }

  async addGroupMember(
    actor: AuthenticatedUser,
    groupId: string,
    userId: string,
    meta: AdminRequestMeta,
  ): Promise<{ added: boolean; groupId: string; userId: string }> {
    const [group, targetUser] = await Promise.all([
      this.prisma.group.findUnique({ where: { id: groupId }, select: { id: true } }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, role: true },
      }),
    ]);

    if (!group) {
      throw new NotFoundException({
        code: 'GROUP_NOT_FOUND',
        messageKey: 'admin.errors.groupNotFound',
      });
    }

    if (!targetUser) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (targetUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }

    await this.prisma.groupMember.upsert({
      where: {
        groupId_userId: {
          groupId: group.id,
          userId: targetUser.id,
        },
      },
      create: {
        groupId: group.id,
        userId: targetUser.id,
        role: 'MEMBER',
      },
      update: {},
    });

    await this.writeAudit(
      actor,
      'ADMIN_GROUP_MEMBER_ADDED',
      'Group',
      group.id,
      meta,
      { userId: targetUser.id },
    );

    return { added: true, groupId: group.id, userId: targetUser.id };
  }

  async removeGroupMember(
    actor: AuthenticatedUser,
    groupId: string,
    userId: string,
    meta: AdminRequestMeta,
  ): Promise<{ removed: boolean; groupId: string; userId: string }> {
    const membership = await this.prisma.groupMember.findUnique({
      where: {
        groupId_userId: { groupId, userId },
      },
      select: { id: true },
    });

    if (!membership) {
      throw new NotFoundException({
        code: 'GROUP_MEMBER_NOT_FOUND',
        messageKey: 'admin.errors.groupMemberNotFound',
      });
    }

    await this.prisma.groupMember.delete({ where: { id: membership.id } });

    await this.writeAudit(
      actor,
      'ADMIN_GROUP_MEMBER_REMOVED',
      'Group',
      groupId,
      meta,
      { userId },
    );

    return { removed: true, groupId, userId };
  }

  async deleteGroup(
    actor: AuthenticatedUser,
    groupId: string,
    meta: AdminRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    const group = await this.prisma.group.findUnique({
      where: { id: groupId },
      select: { id: true, name: true },
    });

    if (!group) {
      throw new NotFoundException({
        code: 'GROUP_NOT_FOUND',
        messageKey: 'admin.errors.groupNotFound',
      });
    }

    await this.prisma.group.delete({ where: { id: group.id } });

    await this.writeAudit(
      actor,
      'ADMIN_GROUP_DELETED',
      'Group',
      group.id,
      meta,
      { name: group.name },
    );

    return { deleted: true, id: group.id };
  }

  // ==========================================================================
  // STORAGE POOLS
  // ==========================================================================

  async createStoragePool(
    actor: AuthenticatedUser,
    dto: AdminCreateStoragePoolDto,
    meta: AdminRequestMeta,
  ): Promise<StoragePoolInfo> {
    const slug = dto.slug.trim().toLowerCase();
    const existing = await this.prisma.storagePool.findUnique({
      where: { slug },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException({
        code: 'STORAGE_POOL_EXISTS',
        messageKey: 'admin.errors.storagePoolExists',
      });
    }

    const mountPath = this.validateStorageMountPath(dto.mountPath);
    const markerFile = (dto.markerFile?.trim() || '.fmkal-mount').trim();
    if (!/^\.fmkal-[a-z0-9._-]{1,48}$/i.test(markerFile)) {
      throw new BadRequestException({
        code: 'INVALID_MARKER_FILE',
        messageKey: 'errors.invalidInput',
      });
    }

    // For local PC folders (LOCAL_FOLDER / DEFAULT), auto-create folder and marker file if writable
    if (
      dto.type === StoragePoolType.LOCAL_FOLDER ||
      dto.type === StoragePoolType.DEFAULT
    ) {
      try {
        await fsp.mkdir(mountPath, { recursive: true });
        const markerPath = path.join(mountPath, markerFile);
        if (!(await this.storageEngine.pathExists(markerPath))) {
          await fsp.writeFile(markerPath, '');
        }
      } catch {
        // Leave mounted=false if path is not writable inside container
      }
    }

    const pool = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true) {
        await tx.storagePool.updateMany({
          where: { isDefault: true },
          data: { isDefault: false },
        });
      }

      return tx.storagePool.create({
        data: {
          name: dto.name.trim(),
          slug,
          type: dto.type,
          mountPath,
          markerFile,
          isDefault: dto.isDefault ?? false,
          isReadOnly: dto.isReadOnly ?? false,
          isActive: true,
          assignedModules: dto.assignedModules ?? [],
        },
      });
    });

    await this.writeAudit(
      actor,
      'ADMIN_STORAGE_POOL_CREATED',
      'StoragePool',
      pool.id,
      meta,
      { slug: pool.slug, mountPath: pool.mountPath, isDefault: pool.isDefault },
    );

    const mounted = await this.storageEngine.isMountReady(
      pool.mountPath,
      pool.markerFile,
    );

    return {
      id: pool.id,
      name: pool.name,
      slug: pool.slug,
      type: pool.type as StoragePoolType,
      mountPath: pool.mountPath,
      isDefault: pool.isDefault,
      isReadOnly: pool.isReadOnly,
      isActive: pool.isActive,
      mounted,
      totalBytes: pool.totalBytes !== null ? pool.totalBytes.toString() : null,
      freeBytes: pool.freeBytes !== null ? pool.freeBytes.toString() : null,
      assignedModules: pool.assignedModules,
    };
  }

  async updateStoragePool(
    actor: AuthenticatedUser,
    poolId: string,
    dto: AdminUpdateStoragePoolDto,
    meta: AdminRequestMeta,
  ): Promise<StoragePoolInfo> {
    const existing = await this.prisma.storagePool.findUnique({
      where: { id: poolId },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'STORAGE_POOL_NOT_FOUND',
        messageKey: 'admin.errors.storagePoolNotFound',
      });
    }

    const nextMountPath =
      dto.mountPath !== undefined
        ? this.validateStorageMountPath(dto.mountPath)
        : undefined;
    let nextMarkerFile: string | undefined = undefined;
    if (dto.markerFile !== undefined) {
      const candidate = (dto.markerFile.trim() || '.fmkal-mount').trim();
      if (!/^\.fmkal-[a-z0-9._-]{1,48}$/i.test(candidate)) {
        throw new BadRequestException({
          code: 'INVALID_MARKER_FILE',
          messageKey: 'errors.invalidInput',
        });
      }
      nextMarkerFile = candidate;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true) {
        await tx.storagePool.updateMany({
          where: { isDefault: true, id: { not: existing.id } },
          data: { isDefault: false },
        });
      }

      return tx.storagePool.update({
        where: { id: existing.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(nextMountPath !== undefined ? { mountPath: nextMountPath } : {}),
          ...(nextMarkerFile !== undefined ? { markerFile: nextMarkerFile } : {}),
          ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
          ...(dto.isReadOnly !== undefined
            ? { isReadOnly: dto.isReadOnly }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
          ...(dto.assignedModules !== undefined
            ? { assignedModules: dto.assignedModules }
            : {}),
        },
      });
    });

    await this.writeAudit(
      actor,
      'ADMIN_STORAGE_POOL_UPDATED',
      'StoragePool',
      updated.id,
      meta,
      {
        slug: updated.slug,
        isDefault: updated.isDefault,
        isActive: updated.isActive,
      },
    );

    const mounted = await this.storageEngine.isMountReady(
      updated.mountPath,
      updated.markerFile,
    );

    return {
      id: updated.id,
      name: updated.name,
      slug: updated.slug,
      type: updated.type as StoragePoolType,
      mountPath: updated.mountPath,
      isDefault: updated.isDefault,
      isReadOnly: updated.isReadOnly,
      isActive: updated.isActive,
      mounted,
      totalBytes:
        updated.totalBytes !== null ? updated.totalBytes.toString() : null,
      freeBytes:
        updated.freeBytes !== null ? updated.freeBytes.toString() : null,
      assignedModules: updated.assignedModules,
    };
  }

  // ==========================================================================
  // EMERGENCY SESSIONS & PUBLIC LINKS REVOCATION
  // ==========================================================================

  async listActiveSessions(): Promise<AdminSessionItemDto[]> {
    const now = new Date();
    const sessions = await this.prisma.session.findMany({
      where: {
        revokedAt: null,
        expiresAt: { gt: now },
      },
      include: {
        user: { select: { id: true, username: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return sessions.map((session) => ({
      id: session.id,
      userId: session.user.id,
      username: session.user.username,
      deviceName: session.deviceName ?? 'Unknown Device',
      ipAddress: session.ipAddress ?? 'unknown',
      createdAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
    }));
  }

  async revokeSession(
    actor: AuthenticatedUser,
    sessionId: string,
    meta: AdminRequestMeta,
  ): Promise<{ revoked: boolean; id: string }> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        user: { select: { id: true, username: true, role: true } },
      },
    });

    if (!session) {
      throw new NotFoundException({
        code: 'SESSION_NOT_FOUND',
        messageKey: 'security.errors.sessionNotFound',
      });
    }

    if (
      session.user.role === UserRole.SUPER_ADMIN &&
      actor.role !== UserRole.SUPER_ADMIN
    ) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    if (session.revokedAt === null) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { revokedAt: new Date() },
      });
    }

    await this.writeAudit(
      actor,
      'ADMIN_SESSION_REVOKED',
      'Session',
      session.id,
      meta,
      { targetUserId: session.user.id, targetUsername: session.user.username },
    );

    return { revoked: true, id: session.id };
  }

  async listAllPublicLinks(): Promise<PublicLinkDto[]> {
    const links = await this.prisma.publicLink.findMany({
      include: {
        folder: { select: { id: true, name: true } },
        file: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return links.map((link) => ({
      id: link.id,
      token: link.token,
      folderId: link.folderId,
      fileId: link.fileId,
      resourceName: link.folder?.name ?? link.file?.name ?? '',
      resourceType: link.folder ? 'folder' : 'file',
      hasPassword: link.passwordHash !== null,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
      allowDownload: link.allowDownload,
      isFileDrop: link.isFileDrop,
      isActive: link.isActive,
      accessCount: link.accessCount,
      createdAt: link.createdAt.toISOString(),
    }));
  }

  async deletePublicLink(
    actor: AuthenticatedUser,
    linkId: string,
    meta: AdminRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    const link = await this.prisma.publicLink.findUnique({
      where: { id: linkId },
      select: { id: true, createdById: true },
    });

    if (!link) {
      throw new NotFoundException({
        code: 'PUBLIC_LINK_NOT_FOUND',
        messageKey: 'sharing.errors.publicLinkNotFound',
      });
    }

    await this.prisma.publicLink.delete({ where: { id: link.id } });

    await this.writeAudit(
      actor,
      'ADMIN_PUBLIC_LINK_REVOKED',
      'PublicLink',
      link.id,
      meta,
      { ownerId: link.createdById },
    );

    return { deleted: true, id: link.id };
  }

  // ==========================================================================
  // AUDIT LOGS & SYSTEM SETTINGS
  // ==========================================================================

  async listAuditLogs(limit = 50): Promise<AdminAuditLogItemDto[]> {
    const clampedLimit = Math.min(Math.max(Math.trunc(limit) || 50, 1), 200);
    const logs = await this.prisma.auditLog.findMany({
      include: {
        actor: { select: { username: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: clampedLimit,
    });

    return logs.map((log) => ({
      id: log.id,
      actorId: log.actorId,
      actorUsername: log.actor?.username ?? null,
      action: log.action,
      targetType: log.targetType,
      targetId: log.targetId,
      ipAddress: log.ipAddress,
      approvedByMasterPin: log.approvedByMasterPin,
      createdAt: log.createdAt.toISOString(),
    }));
  }

  async getSystemSettings(): Promise<AdminSystemSettingsDto> {
    const config = await this.prisma.systemConfig.findUnique({
      where: { id: 'default' },
    });

    return {
      siteName: config?.siteName ?? 'FMKAL Cloud',
      maintenanceMode: config?.maintenanceMode ?? false,
      demoResetIntervalMin: config?.demoResetIntervalMin ?? 60,
      demoLastResetAt: config?.demoLastResetAt
        ? config.demoLastResetAt.toISOString()
        : null,
      hasMasterApprovalPin: Boolean(config?.superAdminApprovalHash),
      centralStorageEnabledForUsers:
        config?.centralStorageEnabledForUsers ?? false,
      agentPairingEnabled: config?.agentPairingEnabled ?? true,
      announcementActive: config?.announcementActive ?? false,
      announcementLevel:
        (config?.announcementLevel as SystemAnnouncementLevel) ?? 'info',
      announcementText: config?.announcementText ?? '',
    };
  }

  async updateSystemSettings(
    actor: AuthenticatedUser,
    dto: UpdateSystemSettingsDto,
    meta: AdminRequestMeta,
  ): Promise<AdminSystemSettingsDto> {
    const updated = await this.prisma.systemConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        siteName: dto.siteName?.trim() ?? 'FMKAL Cloud',
        maintenanceMode: dto.maintenanceMode ?? false,
        demoResetIntervalMin: dto.demoResetIntervalMin ?? 60,
        centralStorageEnabledForUsers:
          dto.centralStorageEnabledForUsers ?? false,
        agentPairingEnabled: dto.agentPairingEnabled ?? true,
        announcementActive: dto.announcementActive ?? false,
        announcementLevel: dto.announcementLevel ?? 'info',
        announcementText: dto.announcementText?.trim() ?? null,
      },
      update: {
        ...(dto.siteName !== undefined ? { siteName: dto.siteName.trim() } : {}),
        ...(dto.maintenanceMode !== undefined
          ? { maintenanceMode: dto.maintenanceMode }
          : {}),
        ...(dto.demoResetIntervalMin !== undefined
          ? { demoResetIntervalMin: dto.demoResetIntervalMin }
          : {}),
        ...(dto.centralStorageEnabledForUsers !== undefined
          ? {
              centralStorageEnabledForUsers: dto.centralStorageEnabledForUsers,
            }
          : {}),
        ...(dto.agentPairingEnabled !== undefined
          ? { agentPairingEnabled: dto.agentPairingEnabled }
          : {}),
        ...(dto.announcementActive !== undefined
          ? { announcementActive: dto.announcementActive }
          : {}),
        ...(dto.announcementLevel !== undefined
          ? { announcementLevel: dto.announcementLevel }
          : {}),
        ...(dto.announcementText !== undefined
          ? { announcementText: dto.announcementText.trim() || null }
          : {}),
      },
    });

    await this.writeAudit(
      actor,
      'ADMIN_SETTINGS_UPDATED',
      'SystemConfig',
      'default',
      meta,
      {
        siteName: updated.siteName,
        maintenanceMode: updated.maintenanceMode,
        demoResetIntervalMin: updated.demoResetIntervalMin,
        centralStorageEnabledForUsers: updated.centralStorageEnabledForUsers,
      },
    );

    return {
      siteName: updated.siteName,
      maintenanceMode: updated.maintenanceMode,
      demoResetIntervalMin: updated.demoResetIntervalMin,
      demoLastResetAt: updated.demoLastResetAt
        ? updated.demoLastResetAt.toISOString()
        : null,
      hasMasterApprovalPin: Boolean(updated.superAdminApprovalHash),
      centralStorageEnabledForUsers: updated.centralStorageEnabledForUsers,
      agentPairingEnabled: updated.agentPairingEnabled,
      announcementActive: updated.announcementActive,
      announcementLevel:
        (updated.announcementLevel as SystemAnnouncementLevel) ?? 'info',
      announcementText: updated.announcementText ?? '',
    };
  }

  // ==========================================================================
  // V2 PERSONAL CLOUD OVERVIEW & EMERGENCY CONTROLS
  // ==========================================================================

  async getV2Overview(): Promise<AdminV2OverviewDto> {
    const [devices, shares, syncGroups] = await Promise.all([
      this.prisma.storageDevice.findMany({
        include: {
          owner: { select: { username: true } },
          _count: { select: { allowedRoots: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.devicePublicShare.findMany({
        where: { isActive: true },
        include: {
          owner: { select: { username: true } },
          device: { select: { name: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.syncGroup.findMany({
        include: {
          owner: { select: { username: true } },
          _count: { select: { members: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    return {
      devices: devices.map((device) => ({
        id: device.id,
        ownerId: device.ownerId,
        ownerUsername: device.owner.username,
        name: device.name,
        os: device.os,
        arch: device.arch,
        agentVersion: device.agentVersion,
        status: device.status as DeviceStatus,
        isOnline: this.agentGateway.isDeviceConnected(device.id),
        storageMode: device.storageMode as DeviceStorageMode,
        totalBytes:
          device.totalBytes !== null ? device.totalBytes.toString() : null,
        freeBytes:
          device.freeBytes !== null ? device.freeBytes.toString() : null,
        rootsCount: device._count.allowedRoots,
        lastSeenAt: device.lastSeenAt ? device.lastSeenAt.toISOString() : null,
        createdAt: device.createdAt.toISOString(),
      })),
      shares: shares.map((share) => ({
        id: share.id,
        ownerId: share.ownerId,
        ownerUsername: share.owner.username,
        deviceId: share.deviceId,
        deviceName: share.device.name,
        fileName: share.fileName,
        token: share.token,
        hasPassword: share.passwordHash !== null,
        expiresAt: share.expiresAt ? share.expiresAt.toISOString() : null,
        maxDownloads: share.maxDownloads,
        downloadCount: share.downloadCount,
        isActive: share.isActive,
        createdAt: share.createdAt.toISOString(),
      })),
      syncGroups: syncGroups.map((group) => ({
        id: group.id,
        ownerId: group.ownerId,
        ownerUsername: group.owner.username,
        name: group.name,
        conflictPolicy: group.conflictPolicy as SyncConflictPolicy,
        isActive: group.isActive,
        membersCount: group._count.members,
        lastSyncedAt: group.lastSyncedAt
          ? group.lastSyncedAt.toISOString()
          : null,
        createdAt: group.createdAt.toISOString(),
      })),
    };
  }

  async revokeV2Device(
    actor: AuthenticatedUser,
    deviceId: string,
    meta: AdminRequestMeta,
  ): Promise<{ revoked: boolean; id: string }> {
    const device = await this.prisma.storageDevice.findUnique({
      where: { id: deviceId },
      select: { id: true, ownerId: true, name: true, revokedAt: true },
    });

    if (!device) {
      throw new NotFoundException({
        code: 'DEVICE_NOT_FOUND',
        messageKey: 'devices.errors.deviceNotFound',
      });
    }

    await this.prisma.storageDevice.update({
      where: { id: device.id },
      data: {
        status: DeviceStatus.REVOKED,
        revokedAt: device.revokedAt ?? new Date(),
      },
    });

    this.agentGateway.disconnectDevice(device.id, 'ADMIN_REVOKED');

    await this.writeAudit(
      actor,
      'ADMIN_DEVICE_REVOKED',
      'StorageDevice',
      device.id,
      meta,
      { ownerId: device.ownerId, name: device.name },
    );

    return { revoked: true, id: device.id };
  }

  async deleteV2Share(
    actor: AuthenticatedUser,
    shareId: string,
    meta: AdminRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    const share = await this.prisma.devicePublicShare.findUnique({
      where: { id: shareId },
      select: { id: true, ownerId: true, deviceId: true, fileName: true },
    });

    if (!share) {
      throw new NotFoundException({
        code: 'DEVICE_SHARE_NOT_FOUND',
        messageKey: 'devices.errors.shareNotFound',
      });
    }

    await this.prisma.devicePublicShare.delete({
      where: { id: share.id },
    });

    await this.writeAudit(
      actor,
      'ADMIN_DEVICE_SHARE_REVOKED',
      'DevicePublicShare',
      share.id,
      meta,
      {
        ownerId: share.ownerId,
        deviceId: share.deviceId,
        fileName: share.fileName,
      },
    );

    return { deleted: true, id: share.id };
  }

  // ==========================================================================
  // SUPER_ADMIN ONLY: SMTP & MASTER APPROVAL PIN
  // ==========================================================================

  async getSmtpConfig(): Promise<SmtpConfigDto> {
    const config = await this.prisma.smtpConfig.findUnique({
      where: { id: 'default' },
    });

    return {
      host: config?.host ?? '',
      port: config?.port ?? 587,
      secure: config?.secure ?? false,
      username: config?.username ?? '',
      hasPassword: Boolean(config?.passwordEnc),
      fromEmail: config?.fromEmail ?? '',
      fromName: config?.fromName ?? 'FMKAL Cloud',
      isEnabled: config?.isEnabled ?? false,
    };
  }

  async updateSmtpConfig(
    actor: AuthenticatedUser,
    dto: UpdateSmtpConfigDto,
    meta: AdminRequestMeta,
  ): Promise<SmtpConfigDto> {
    const existing = await this.prisma.smtpConfig.findUnique({
      where: { id: 'default' },
      select: { passwordEnc: true },
    });

    const passwordEnc =
      typeof dto.password === 'string' && dto.password.length > 0
        ? this.crypto.encryptText(dto.password)
        : existing?.passwordEnc ?? '';

    const updated = await this.prisma.smtpConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        host: dto.host.trim(),
        port: dto.port,
        secure: dto.secure,
        username: dto.username.trim(),
        passwordEnc,
        fromEmail: dto.fromEmail.trim(),
        fromName: dto.fromName.trim() || 'FMKAL Cloud',
        isEnabled: dto.isEnabled,
      },
      update: {
        host: dto.host.trim(),
        port: dto.port,
        secure: dto.secure,
        username: dto.username.trim(),
        passwordEnc,
        fromEmail: dto.fromEmail.trim(),
        fromName: dto.fromName.trim() || 'FMKAL Cloud',
        isEnabled: dto.isEnabled,
      },
    });

    await this.writeAudit(
      actor,
      'SMTP_CONFIG_UPDATED',
      'SmtpConfig',
      'default',
      meta,
      { host: updated.host, port: updated.port, isEnabled: updated.isEnabled },
    );

    return {
      host: updated.host,
      port: updated.port,
      secure: updated.secure,
      username: updated.username,
      hasPassword: Boolean(updated.passwordEnc),
      fromEmail: updated.fromEmail,
      fromName: updated.fromName,
      isEnabled: updated.isEnabled,
    };
  }

  async listEmailTemplates(): Promise<EmailTemplateDto[]> {
    return this.mailService.listTemplates();
  }

  async updateEmailTemplate(
    actor: AuthenticatedUser,
    key: string,
    dto: UpdateEmailTemplateDto,
    meta: AdminRequestMeta,
  ): Promise<EmailTemplateDto> {
    if (!this.mailService.isValidTemplateKey(key)) {
      throw new BadRequestException({
        code: 'INVALID_EMAIL_TEMPLATE_KEY',
        messageKey: 'errors.invalidInput',
      });
    }

    const updated = await this.mailService.updateTemplate(
      key,
      dto.subject,
      dto.htmlBody,
    );

    await this.writeAudit(
      actor,
      'EMAIL_TEMPLATE_UPDATED',
      'EmailTemplate',
      key,
      meta,
      { subject: updated.subject },
    );

    return updated;
  }

  async resetEmailTemplate(
    actor: AuthenticatedUser,
    key: string,
    meta: AdminRequestMeta,
  ): Promise<EmailTemplateDto> {
    if (!this.mailService.isValidTemplateKey(key)) {
      throw new BadRequestException({
        code: 'INVALID_EMAIL_TEMPLATE_KEY',
        messageKey: 'errors.invalidInput',
      });
    }

    const reset = await this.mailService.resetTemplate(key);

    await this.writeAudit(
      actor,
      'EMAIL_TEMPLATE_RESET',
      'EmailTemplate',
      key,
      meta,
    );

    return reset;
  }

  async sendTestEmailTemplate(
    actor: AuthenticatedUser,
    key: string,
    dto: TestEmailTemplateDto,
  ): Promise<{ sent: boolean; toEmail: string }> {
    if (!this.mailService.isValidTemplateKey(key)) {
      throw new BadRequestException({
        code: 'INVALID_EMAIL_TEMPLATE_KEY',
        messageKey: 'errors.invalidInput',
      });
    }

    const appUrl = (
      process.env.APP_URL ||
      process.env.CORS_ORIGINS?.split(',')[0] ||
      'http://localhost:5173'
    )
      .trim()
      .replace(/\/+$/, '');

    await this.mailService.sendTemplatedEmail(
      dto.toEmail.trim(),
      key,
      {
        username: actor.username,
        displayName: actor.username,
        code: 'TEST-123456',
        resetUrl: `${appUrl}/login?resetToken=TEST-123456`,
        ipAddress: '127.0.0.1',
        userAgent: 'FMKAL Cloud Test Mailer',
        time: new Date().toLocaleString('tr-TR'),
        message: 'Bu bir test hatırlatma mesajıdır.',
      },
      { throwOnDisabled: true },
    );

    return { sent: true, toEmail: dto.toEmail.trim() };
  }

  async updateMasterApprovalPin(
    actor: AuthenticatedUser,
    dto: UpdateMasterApprovalPinDto,
    meta: AdminRequestMeta,
  ): Promise<{ updated: boolean }> {
    const superAdmin = await this.prisma.user.findUnique({
      where: { id: actor.sub },
      select: { id: true, passwordHash: true, role: true },
    });

    if (!superAdmin || superAdmin.role !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        messageKey: 'auth.errors.forbidden',
      });
    }

    const passwordValid = await this.crypto.verifySecret(
      superAdmin.passwordHash,
      dto.currentPassword,
    );

    if (!passwordValid) {
      throw new UnauthorizedException({
        code: 'INVALID_CURRENT_PASSWORD',
        messageKey: 'security.errors.invalidCurrentPassword',
      });
    }

    const pinHash = await this.crypto.hashSecret(dto.newMasterPin);

    await this.prisma.systemConfig.upsert({
      where: { id: 'default' },
      create: {
        id: 'default',
        superAdminApprovalHash: pinHash,
      },
      update: {
        superAdminApprovalHash: pinHash,
      },
    });

    await this.writeAudit(
      actor,
      'MASTER_APPROVAL_PIN_UPDATED',
      'SystemConfig',
      'default',
      meta,
    );

    return { updated: true };
  }

  // ==========================================================================
  // SUBSCRIPTIONS & BILLING OVERVIEW (SUPER ADMIN ONLY)
  // ==========================================================================

  async getBillingOverview(): Promise<AdminBillingOverviewDto> {
    const [grouped, familyOwnerRows, pendingRequests] = await Promise.all([
      this.prisma.user.groupBy({
        by: ['subscriptionPlan'],
        where: { role: { not: 'DEMO' }, isActive: true },
        _count: { _all: true },
      }),
      this.prisma.user.findMany({
        where: {
          subscriptionPlan: 'FAMILY',
          familyOwnerId: null,
          isActive: true,
        },
        select: {
          id: true,
          username: true,
          displayName: true,
          email: true,
          _count: {
            select: {
              storageDevices: { where: { revokedAt: null } },
            },
          },
          familyMembers: {
            select: {
              id: true,
              username: true,
              _count: {
                select: {
                  storageDevices: { where: { revokedAt: null } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.planUpgradeRequest.findMany({
        where: { status: 'PENDING' },
        include: {
          user: {
            select: { username: true, displayName: true, email: true },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
    ]);

    const familyOwnersCount = familyOwnerRows.length;
    const familySpec = SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY];

    const familyGroups: AdminFamilyGroupDto[] = familyOwnerRows.map((owner) => {
      const membersDevices = owner.familyMembers.reduce(
        (sum, m) => sum + m._count.storageDevices,
        0,
      );
      return {
        ownerId: owner.id,
        ownerUsername: owner.username,
        ownerDisplayName: owner.displayName,
        ownerEmail: owner.email,
        memberCount: 1 + owner.familyMembers.length,
        maxMembers: familySpec.maxUsers,
        totalDevicesUsed: owner._count.storageDevices + membersDevices,
        maxTotalDevices: familySpec.maxTotalDevices,
        memberUsernames: owner.familyMembers.map((m) => m.username),
      };
    });

    const countsByPlan: Record<SubscriptionPlan, number> = {
      [SubscriptionPlan.FREE]: 0,
      [SubscriptionPlan.PLUS]: 0,
      [SubscriptionPlan.PRO]: 0,
      [SubscriptionPlan.FAMILY]: 0,
    };

    for (const row of grouped) {
      const plan = row.subscriptionPlan as SubscriptionPlan;
      if (plan in countsByPlan) {
        countsByPlan[plan] = row._count._all;
      }
    }

    const estimatedMonthlyRevenueKrw =
      countsByPlan[SubscriptionPlan.PLUS] *
        SUBSCRIPTION_PLANS[SubscriptionPlan.PLUS].monthlyPriceKrw +
      countsByPlan[SubscriptionPlan.PRO] *
        SUBSCRIPTION_PLANS[SubscriptionPlan.PRO].monthlyPriceKrw +
      familyOwnersCount *
        SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY].monthlyPriceKrw;

    return {
      countsByPlan,
      estimatedMonthlyRevenueKrw,
      activeFamilyGroupsCount: familyOwnersCount,
      pendingUpgradeRequests: pendingRequests.map((r) => ({
        id: r.id,
        userId: r.userId,
        username: r.user.username,
        displayName: r.user.displayName,
        email: r.user.email,
        currentPlan: r.currentPlan as SubscriptionPlan,
        requestedPlan: r.requestedPlan as SubscriptionPlan,
        note: r.note,
        status: r.status as 'PENDING',
        reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
      })),
      familyGroups,
    };
  }

  async approveUpgradeRequest(
    actor: AuthenticatedUser,
    requestId: string,
    meta: AdminRequestMeta,
  ): Promise<{ approved: boolean; id: string }> {
    const req = await this.prisma.planUpgradeRequest.findUnique({
      where: { id: requestId },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, email: true },
        },
      },
    });

    if (!req || req.status !== 'PENDING') {
      throw new NotFoundException({
        code: 'UPGRADE_REQUEST_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.planUpgradeRequest.update({
        where: { id: req.id },
        data: {
          status: 'APPROVED',
          reviewedById: actor.sub,
          reviewedAt: new Date(),
        },
      });

      await tx.user.update({
        where: { id: req.userId },
        data: {
          subscriptionPlan: req.requestedPlan,
          subscriptionUpdatedAt: new Date(),
          familyOwnerId: null,
        },
      });
    });

    await this.writeAudit(
      actor,
      'ADMIN_UPGRADE_REQUEST_APPROVED',
      'User',
      req.userId,
      meta,
      {
        requestId: req.id,
        username: req.user.username,
        requestedPlan: req.requestedPlan,
      },
    );

    void this.mailService.sendPlanUpgradeDecisionEmail({
      toEmail: req.user.email,
      displayName: req.user.displayName,
      username: req.user.username,
      requestedPlan: req.requestedPlan,
      approved: true,
    });

    return { approved: true, id: req.id };
  }

  async rejectUpgradeRequest(
    actor: AuthenticatedUser,
    requestId: string,
    meta: AdminRequestMeta,
  ): Promise<{ rejected: boolean; id: string }> {
    const req = await this.prisma.planUpgradeRequest.findUnique({
      where: { id: requestId },
      include: {
        user: {
          select: { id: true, username: true, displayName: true, email: true },
        },
      },
    });

    if (!req || req.status !== 'PENDING') {
      throw new NotFoundException({
        code: 'UPGRADE_REQUEST_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.planUpgradeRequest.update({
      where: { id: req.id },
      data: {
        status: 'REJECTED',
        reviewedById: actor.sub,
        reviewedAt: new Date(),
      },
    });

    await this.writeAudit(
      actor,
      'ADMIN_UPGRADE_REQUEST_REJECTED',
      'User',
      req.userId,
      meta,
      {
        requestId: req.id,
        username: req.user.username,
        requestedPlan: req.requestedPlan,
      },
    );

    void this.mailService.sendPlanUpgradeDecisionEmail({
      toEmail: req.user.email,
      displayName: req.user.displayName,
      username: req.user.username,
      requestedPlan: req.requestedPlan,
      approved: false,
    });

    return { rejected: true, id: req.id };
  }

  // ==========================================================================
  // SUPER ADMIN USER SUPPORT & EMERGENCY SECURITY
  // ==========================================================================

  async resetUser2fa(
    actor: AuthenticatedUser,
    targetUserId: string,
    meta: AdminRequestMeta,
  ): Promise<{ reset: boolean; userId: string }> {
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, role: true },
    });

    if (!target) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (target.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    await this.prisma.user.update({
      where: { id: target.id },
      data: { totpEnabled: false, totpSecretEnc: null },
    });

    await this.writeAudit(actor, 'ADMIN_USER_2FA_RESET', 'User', target.id, meta, {
      username: target.username,
    });

    return { reset: true, userId: target.id };
  }

  async resetUserPassword(
    actor: AuthenticatedUser,
    targetUserId: string,
    meta: AdminRequestMeta,
  ): Promise<AdminResetPasswordResponse> {
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        username: true,
        displayName: true,
        email: true,
        role: true,
      },
    });

    if (!target) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (
      target.role === UserRole.SUPER_ADMIN ||
      target.role === UserRole.DEMO ||
      !target.email
    ) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    // Zero-Trust: Never overwrite password directly or expose a temp password to Super Admin.
    // Send a 15-minute single-use PASSWORD_RESET email strictly to the user's own email.
    const rawToken = this.crypto.randomToken(12);
    const tokenHash = this.crypto.sha256(rawToken);
    await this.redisSecurity.registerPasswordResetToken(
      tokenHash,
      target.id,
      900,
    );

    const domain =
      this.configService.get<string>('FMKAL_DOMAIN')?.trim() ||
      'cloud.fmkal.com';
    const resetUrl = `https://${domain}/?resetToken=${encodeURIComponent(rawToken)}`;

    await this.mailService.sendTemplatedEmail(
      target.email,
      'PASSWORD_RESET',
      {
        username: target.username,
        displayName: target.displayName,
        code: rawToken,
        resetUrl,
        ipAddress: meta.ipAddress ?? '—',
        userAgent: meta.userAgent ?? '—',
      },
      { throwOnDisabled: true },
    );

    await this.writeAudit(
      actor,
      'ADMIN_PASSWORD_RESET_EMAIL_SENT',
      'User',
      target.id,
      meta,
      { username: target.username },
    );

    return {
      userId: target.id,
      username: target.username,
      sent: true,
    };
  }

  async revokeUserSessions(
    actor: AuthenticatedUser,
    targetUserId: string,
    meta: AdminRequestMeta,
  ): Promise<{ revokedCount: number }> {
    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, username: true, role: true },
    });

    if (!target) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (target.role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException({
        code: 'SUPER_ADMIN_IMMUTABLE',
        messageKey: 'admin.errors.superAdminImmutable',
      });
    }

    const res = await this.prisma.session.updateMany({
      where: { userId: target.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    await this.writeAudit(
      actor,
      'ADMIN_USER_SESSIONS_REVOKED',
      'User',
      target.id,
      meta,
      { username: target.username, revokedCount: res.count },
    );

    return { revokedCount: res.count };
  }

  async revokeAllOtherSessions(
    actor: AuthenticatedUser,
    meta: AdminRequestMeta,
  ): Promise<{ revokedCount: number }> {
    const res = await this.prisma.session.updateMany({
      where: {
        userId: { not: actor.sub },
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });

    await this.writeAudit(
      actor,
      'ADMIN_REVOKE_ALL_OTHER_SESSIONS',
      'SystemConfig',
      'default',
      meta,
      { revokedCount: res.count },
    );

    return { revokedCount: res.count };
  }

  // ==========================================================================
  // PRIVATE HELPERS
  // ==========================================================================

  private validateStorageMountPath(rawMountPath: string): string {
    const trimmed = rawMountPath.trim();
    if (!trimmed || trimmed.includes('\0') || trimmed.includes('..')) {
      throw new BadRequestException({
        code: 'INVALID_MOUNT_PATH',
        messageKey: 'errors.invalidInput',
      });
    }
    const normalized = path.posix.normalize(trimmed.replace(/\\/g, '/'));
    const envPrefixes = (process.env.ALLOWED_STORAGE_ROOTS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedPrefixes =
      envPrefixes.length > 0
        ? envPrefixes
        : ['/mnt/', '/home/', '/media/', '/srv/', '/data/'];
    const isAllowed = allowedPrefixes.some(
      (prefix) =>
        normalized === prefix.replace(/\/+$/, '') ||
        normalized.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
    );
    if (!isAllowed) {
      throw new BadRequestException({
        code: 'MOUNT_PATH_NOT_ALLOWED',
        messageKey: 'errors.invalidInput',
      });
    }
    return normalized;
  }

  private async writeAudit(
    actor: AuthenticatedUser,
    action: string,
    targetType: string,
    targetId: string,
    meta: AdminRequestMeta,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: actor.sub,
        action,
        targetType,
        targetId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        approvedByMasterPin: meta.approvedByMasterPin,
        ...(metadata ? { metadata: metadata as object } : {}),
      },
    });
  }

  private toAdminUserItemDto(user: User): AdminUserItemDto {
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      role: user.role as UserRole,
      isActive: user.isActive,
      quotaBytes: user.quotaBytes !== null ? user.quotaBytes.toString() : null,
      usedBytes: user.usedBytes.toString(),
      totpEnabled: user.totpEnabled,
      enabledModules: user.enabledModules,
      subscriptionPlan: user.subscriptionPlan as AdminUserItemDto['subscriptionPlan'],
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
      createdAt: user.createdAt.toISOString(),
    };
  }
}
