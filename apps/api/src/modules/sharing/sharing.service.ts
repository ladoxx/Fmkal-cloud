import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  AclPermission,
  ShareDiscoveryPolicy,
  UserRole,
  type ContactItemDto,
  type ContactStatusType,
  type FileCommentDto,
  type FileItemDto,
  type PublicLinkDto,
  type PublicLinkInfoResponse,
  type ShareAclItemDto,
} from '@fmkal/shared';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BillingService } from '../billing/billing.service';
import { CryptoService } from '../security/crypto.service';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  AddContactDto,
  CreateCommentDto,
  CreatePublicLinkDto,
  CreateShareAclDto,
  ListCommentsQueryDto,
  UpdateShareAclDto,
} from './dto/sharing.dto';

export interface SharingRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface PreparedPublicDownload {
  absPath: string;
  fileName: string;
  mimeType: string;
}

@Injectable()
export class SharingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly storageEngine: StorageEngineService,
    private readonly billingService: BillingService,
  ) {}

  // ==========================================================================
  // CONTACTS & PRIVACY
  // ==========================================================================

  async listContacts(user: AuthenticatedUser): Promise<ContactItemDto[]> {
    this.assertNotDemo(user);

    const contacts = await this.prisma.contact.findMany({
      where: {
        OR: [{ ownerId: user.sub }, { contactUserId: user.sub }],
      },
      include: {
        owner: {
          select: { id: true, username: true, displayName: true },
        },
        contactUser: {
          select: { id: true, username: true, displayName: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return contacts.map((contact) => {
      const isOutgoing = contact.ownerId === user.sub;
      const peer = isOutgoing ? contact.contactUser : contact.owner;
      return {
        id: contact.id,
        contactUserId: peer.id,
        username: peer.username,
        displayName: peer.displayName,
        status: contact.status as ContactStatusType,
        direction: isOutgoing ? 'outgoing' : 'incoming',
        createdAt: contact.createdAt.toISOString(),
      };
    });
  }

  async addContact(
    user: AuthenticatedUser,
    dto: AddContactDto,
    meta: SharingRequestMeta,
  ): Promise<ContactItemDto> {
    this.assertNotDemo(user);

    const normalized = this.normalizeIdentifier(dto.identifier);
    const target = await this.prisma.user.findFirst({
      where: {
        isActive: true,
        OR: [{ username: normalized }, { email: normalized }],
      },
      select: {
        id: true,
        username: true,
        displayName: true,
        role: true,
        discoveryPolicy: true,
      },
    });

    if (
      !target ||
      target.role === UserRole.DEMO ||
      target.discoveryPolicy === ShareDiscoveryPolicy.NOBODY
    ) {
      throw new NotFoundException({
        code: 'USER_NOT_AVAILABLE',
        messageKey: 'sharing.errors.userNotAvailable',
      });
    }

    if (target.id === user.sub) {
      throw new BadRequestException({
        code: 'CANNOT_ADD_SELF',
        messageKey: 'sharing.errors.cannotAddSelf',
      });
    }

    const existing = await this.prisma.contact.findFirst({
      where: {
        OR: [
          { ownerId: user.sub, contactUserId: target.id },
          { ownerId: target.id, contactUserId: user.sub },
        ],
      },
      select: { id: true, status: true },
    });

    if (existing) {
      if (existing.status === 'BLOCKED') {
        throw new NotFoundException({
          code: 'USER_NOT_AVAILABLE',
          messageKey: 'sharing.errors.userNotAvailable',
        });
      }
      throw new ConflictException({
        code: 'CONTACT_ALREADY_EXISTS',
        messageKey: 'sharing.errors.contactAlreadyExists',
      });
    }

    const created = await this.prisma.contact.create({
      data: {
        ownerId: user.sub,
        contactUserId: target.id,
        status: 'PENDING',
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'CONTACT_REQUESTED',
        targetType: 'Contact',
        targetId: created.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { targetUserId: target.id },
      },
    });

    return {
      id: created.id,
      contactUserId: target.id,
      username: target.username,
      displayName: target.displayName,
      status: created.status as ContactStatusType,
      direction: 'outgoing',
      createdAt: created.createdAt.toISOString(),
    };
  }

  async respondContact(
    user: AuthenticatedUser,
    contactId: string,
    action: 'accept' | 'block',
    meta: SharingRequestMeta,
  ): Promise<ContactItemDto> {
    this.assertNotDemo(user);

    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      include: {
        owner: { select: { id: true, username: true, displayName: true } },
        contactUser: { select: { id: true, username: true, displayName: true } },
      },
    });

    if (
      !contact ||
      (contact.ownerId !== user.sub && contact.contactUserId !== user.sub)
    ) {
      throw new NotFoundException({
        code: 'CONTACT_NOT_FOUND',
        messageKey: 'sharing.errors.contactNotFound',
      });
    }

    if (action === 'accept') {
      if (contact.contactUserId !== user.sub || contact.status !== 'PENDING') {
        throw new ForbiddenException({
          code: 'CONTACT_ACCEPT_FORBIDDEN',
          messageKey: 'sharing.errors.contactAcceptForbidden',
        });
      }
    }

    if (
      action === 'block' &&
      contact.status === 'BLOCKED' &&
      contact.ownerId !== user.sub
    ) {
      throw new ForbiddenException({
        code: 'CONTACT_BLOCK_FORBIDDEN',
        messageKey: 'sharing.errors.contactBlockForbidden',
      });
    }

    const nextStatus = action === 'accept' ? 'ACCEPTED' : 'BLOCKED';
    const nextOwnerId = action === 'block' ? user.sub : contact.ownerId;
    const nextContactUserId =
      action === 'block'
        ? contact.ownerId === user.sub
          ? contact.contactUserId
          : contact.ownerId
        : contact.contactUserId;

    const updated = await this.prisma.contact.update({
      where: { id: contact.id },
      data: {
        status: nextStatus,
        ownerId: nextOwnerId,
        contactUserId: nextContactUserId,
      },
      include: {
        owner: { select: { id: true, username: true, displayName: true } },
        contactUser: { select: { id: true, username: true, displayName: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: action === 'accept' ? 'CONTACT_ACCEPTED' : 'CONTACT_BLOCKED',
        targetType: 'Contact',
        targetId: contact.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    const isOutgoing = updated.ownerId === user.sub;
    const peer = isOutgoing ? updated.contactUser : updated.owner;

    return {
      id: updated.id,
      contactUserId: peer.id,
      username: peer.username,
      displayName: peer.displayName,
      status: updated.status as ContactStatusType,
      direction: isOutgoing ? 'outgoing' : 'incoming',
      createdAt: updated.createdAt.toISOString(),
    };
  }

  async removeContact(
    user: AuthenticatedUser,
    contactId: string,
    meta: SharingRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    this.assertNotDemo(user);

    const contact = await this.prisma.contact.findUnique({
      where: { id: contactId },
      select: { id: true, ownerId: true, contactUserId: true, status: true },
    });

    if (
      !contact ||
      (contact.ownerId !== user.sub && contact.contactUserId !== user.sub)
    ) {
      throw new NotFoundException({
        code: 'CONTACT_NOT_FOUND',
        messageKey: 'sharing.errors.contactNotFound',
      });
    }

    if (contact.status === 'BLOCKED' && contact.ownerId !== user.sub) {
      throw new ForbiddenException({
        code: 'BLOCKED_CONTACT_DELETE_FORBIDDEN',
        messageKey: 'sharing.errors.blockedContactDeleteForbidden',
      });
    }

    await this.prisma.contact.delete({ where: { id: contact.id } });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'CONTACT_REMOVED',
        targetType: 'Contact',
        targetId: contact.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { deleted: true, id: contact.id };
  }

  // ==========================================================================
  // OWNERSHIP-BASED SHARE ACL
  // ==========================================================================

  async listMyShares(user: AuthenticatedUser): Promise<ShareAclItemDto[]> {
    this.assertNotDemo(user);

    const acls = await this.prisma.shareAcl.findMany({
      where: { ownerId: user.sub },
      include: {
        owner: { select: { id: true, username: true, displayName: true } },
        folder: { select: { id: true, name: true, isTrashed: true } },
        file: {
          select: { id: true, name: true, isTrashed: true, isVaultItem: true },
        },
        targetUser: { select: { id: true, username: true, displayName: true } },
        targetGroup: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return acls
      .filter(
        (acl) =>
          (acl.folder !== null && !acl.folder.isTrashed) ||
          (acl.file !== null && !acl.file.isTrashed && !acl.file.isVaultItem),
      )
      .map((acl) => this.toShareAclItemDto(acl));
  }

  async listSharedWithMe(user: AuthenticatedUser): Promise<ShareAclItemDto[]> {
    this.assertNotDemo(user);

    const memberships = await this.prisma.groupMember.findMany({
      where: { userId: user.sub },
      select: { groupId: true },
    });
    const groupIds = memberships.map((m) => m.groupId);

    const acls = await this.prisma.shareAcl.findMany({
      where: {
        OR: [
          { targetUserId: user.sub },
          ...(groupIds.length > 0 ? [{ targetGroupId: { in: groupIds } }] : []),
        ],
      },
      include: {
        owner: { select: { id: true, username: true, displayName: true } },
        folder: { select: { id: true, name: true, isTrashed: true } },
        file: {
          select: { id: true, name: true, isTrashed: true, isVaultItem: true },
        },
        targetUser: { select: { id: true, username: true, displayName: true } },
        targetGroup: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return acls
      .filter(
        (acl) =>
          (acl.folder !== null && !acl.folder.isTrashed) ||
          (acl.file !== null && !acl.file.isTrashed && !acl.file.isVaultItem),
      )
      .map((acl) => this.toShareAclItemDto(acl));
  }

  async createShareAcl(
    user: AuthenticatedUser,
    dto: CreateShareAclDto,
    meta: SharingRequestMeta,
  ): Promise<ShareAclItemDto> {
    this.assertNotDemo(user);

    const hasFolder = Boolean(dto.folderId);
    const hasFile = Boolean(dto.fileId);
    if (hasFolder === hasFile) {
      throw new BadRequestException({
        code: 'INVALID_SHARE_RESOURCE',
        messageKey: 'sharing.errors.invalidResource',
      });
    }

    const hasIdentifier = Boolean(dto.targetIdentifier?.trim());
    const hasGroup = Boolean(dto.targetGroupId);
    if (hasIdentifier === hasGroup) {
      throw new BadRequestException({
        code: 'INVALID_SHARE_TARGET',
        messageKey: 'sharing.errors.invalidTarget',
      });
    }

    const hasWritePermission = dto.permissions.some((p) => p !== 'READ');
    if (hasGroup || hasWritePermission) {
      await this.billingService.assertFeature(
        user.sub,
        'advancedSharing',
        'billing.errors.advancedSharingRequired',
      );
    }

    if (dto.folderId) {
      const folder = await this.prisma.folder.findFirst({
        where: {
          id: dto.folderId,
          ownerId: user.sub,
          isTrashed: false,
        },
        select: { id: true },
      });
      if (!folder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
    }

    if (dto.fileId) {
      const file = await this.prisma.fileItem.findFirst({
        where: {
          id: dto.fileId,
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
        },
        select: { id: true },
      });
      if (!file) {
        throw new NotFoundException({
          code: 'FILE_NOT_FOUND',
          messageKey: 'errors.fileNotFound',
        });
      }
    }

    let targetUserId: string | null = null;
    let targetGroupId: string | null = null;

    if (dto.targetIdentifier) {
      const normalized = this.normalizeIdentifier(dto.targetIdentifier);
      const targetUser = await this.prisma.user.findFirst({
        where: {
          isActive: true,
          OR: [{ username: normalized }, { email: normalized }],
        },
        select: {
          id: true,
          role: true,
          discoveryPolicy: true,
        },
      });

      if (
        !targetUser ||
        targetUser.role === UserRole.DEMO ||
        targetUser.discoveryPolicy === ShareDiscoveryPolicy.NOBODY
      ) {
        throw new NotFoundException({
          code: 'SHARE_TARGET_UNAVAILABLE',
          messageKey: 'sharing.errors.targetUnavailable',
        });
      }

      if (targetUser.id === user.sub) {
        throw new BadRequestException({
          code: 'CANNOT_SHARE_SELF',
          messageKey: 'sharing.errors.cannotShareSelf',
        });
      }

      const blockedContact = await this.prisma.contact.findFirst({
        where: {
          status: 'BLOCKED',
          OR: [
            { ownerId: user.sub, contactUserId: targetUser.id },
            { ownerId: targetUser.id, contactUserId: user.sub },
          ],
        },
        select: { id: true },
      });

      if (blockedContact) {
        throw new NotFoundException({
          code: 'SHARE_TARGET_UNAVAILABLE',
          messageKey: 'sharing.errors.targetUnavailable',
        });
      }

      if (targetUser.discoveryPolicy === ShareDiscoveryPolicy.CONTACTS_ONLY) {
        const acceptedContact = await this.prisma.contact.findFirst({
          where: {
            status: 'ACCEPTED',
            OR: [
              { ownerId: user.sub, contactUserId: targetUser.id },
              { ownerId: targetUser.id, contactUserId: user.sub },
            ],
          },
          select: { id: true },
        });

        if (!acceptedContact) {
          throw new NotFoundException({
            code: 'SHARE_TARGET_UNAVAILABLE',
            messageKey: 'sharing.errors.targetUnavailable',
          });
        }
      }

      targetUserId = targetUser.id;
    } else if (dto.targetGroupId) {
      const membership = await this.prisma.groupMember.findUnique({
        where: {
          groupId_userId: {
            groupId: dto.targetGroupId,
            userId: user.sub,
          },
        },
        select: { id: true },
      });

      if (!membership) {
        throw new ForbiddenException({
          code: 'GROUP_MEMBERSHIP_REQUIRED',
          messageKey: 'sharing.errors.groupMembershipRequired',
        });
      }

      targetGroupId = dto.targetGroupId;
    }

    const uniquePermissions = Array.from(new Set(dto.permissions));

    const existing = await this.prisma.shareAcl.findFirst({
      where: {
        ownerId: user.sub,
        folderId: dto.folderId ?? null,
        fileId: dto.fileId ?? null,
        targetUserId,
        targetGroupId,
      },
      select: { id: true },
    });

    const acl = existing
      ? await this.prisma.shareAcl.update({
          where: { id: existing.id },
          data: { permissions: uniquePermissions },
          include: {
            owner: { select: { id: true, username: true, displayName: true } },
            folder: { select: { id: true, name: true } },
            file: { select: { id: true, name: true } },
            targetUser: {
              select: { id: true, username: true, displayName: true },
            },
            targetGroup: { select: { id: true, name: true } },
          },
        })
      : await this.prisma.shareAcl.create({
          data: {
            ownerId: user.sub,
            folderId: dto.folderId ?? null,
            fileId: dto.fileId ?? null,
            targetUserId,
            targetGroupId,
            permissions: uniquePermissions,
          },
          include: {
            owner: { select: { id: true, username: true, displayName: true } },
            folder: { select: { id: true, name: true } },
            file: { select: { id: true, name: true } },
            targetUser: {
              select: { id: true, username: true, displayName: true },
            },
            targetGroup: { select: { id: true, name: true } },
          },
        });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: existing ? 'SHARE_ACL_UPDATED' : 'SHARE_ACL_CREATED',
        targetType: 'ShareAcl',
        targetId: acl.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          folderId: acl.folderId,
          fileId: acl.fileId,
          targetUserId: acl.targetUserId,
          targetGroupId: acl.targetGroupId,
          permissions: uniquePermissions,
        },
      },
    });

    return this.toShareAclItemDto(acl);
  }

  async updateShareAcl(
    user: AuthenticatedUser,
    aclId: string,
    dto: UpdateShareAclDto,
    meta: SharingRequestMeta,
  ): Promise<ShareAclItemDto> {
    this.assertNotDemo(user);

    const existing = await this.prisma.shareAcl.findFirst({
      where: { id: aclId, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'SHARE_ACL_NOT_FOUND',
        messageKey: 'sharing.errors.shareNotFound',
      });
    }

    const uniquePermissions = Array.from(new Set(dto.permissions));

    const updated = await this.prisma.shareAcl.update({
      where: { id: existing.id },
      data: { permissions: uniquePermissions },
      include: {
        owner: { select: { id: true, username: true, displayName: true } },
        folder: { select: { id: true, name: true } },
        file: { select: { id: true, name: true } },
        targetUser: { select: { id: true, username: true, displayName: true } },
        targetGroup: { select: { id: true, name: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'SHARE_ACL_UPDATED',
        targetType: 'ShareAcl',
        targetId: updated.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { permissions: uniquePermissions },
      },
    });

    return this.toShareAclItemDto(updated);
  }

  async deleteShareAcl(
    user: AuthenticatedUser,
    aclId: string,
    meta: SharingRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    this.assertNotDemo(user);

    const existing = await this.prisma.shareAcl.findFirst({
      where: { id: aclId, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'SHARE_ACL_NOT_FOUND',
        messageKey: 'sharing.errors.shareNotFound',
      });
    }

    await this.prisma.shareAcl.delete({ where: { id: existing.id } });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'SHARE_ACL_REVOKED',
        targetType: 'ShareAcl',
        targetId: existing.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { deleted: true, id: existing.id };
  }

  // ==========================================================================
  // PUBLIC LINKS (AUTHENTICATED MANAGEMENT)
  // ==========================================================================

  async listPublicLinks(user: AuthenticatedUser): Promise<PublicLinkDto[]> {
    this.assertNotDemo(user);

    const links = await this.prisma.publicLink.findMany({
      where: { createdById: user.sub },
      include: {
        folder: { select: { id: true, name: true } },
        file: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    return links.map((link) => this.toPublicLinkDto(link));
  }

  async createPublicLink(
    user: AuthenticatedUser,
    dto: CreatePublicLinkDto,
    meta: SharingRequestMeta,
  ): Promise<PublicLinkDto> {
    this.assertNotDemo(user);

    const hasFolder = Boolean(dto.folderId);
    const hasFile = Boolean(dto.fileId);
    if (hasFolder === hasFile) {
      throw new BadRequestException({
        code: 'INVALID_SHARE_RESOURCE',
        messageKey: 'sharing.errors.invalidResource',
      });
    }

    const isFileDrop = dto.isFileDrop === true;
    if (isFileDrop && !dto.folderId) {
      throw new BadRequestException({
        code: 'FILE_DROP_FOLDER_ONLY',
        messageKey: 'sharing.errors.fileDropFolderOnly',
      });
    }

    if (isFileDrop || Boolean(dto.password?.trim()) || Boolean(dto.expiresAt)) {
      await this.billingService.assertFeature(
        user.sub,
        'advancedSharing',
        'billing.errors.advancedSharingRequired',
      );
    }

    if (dto.folderId) {
      const folder = await this.prisma.folder.findFirst({
        where: {
          id: dto.folderId,
          ownerId: user.sub,
          isTrashed: false,
        },
        select: { id: true },
      });
      if (!folder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
    }

    if (dto.fileId) {
      const file = await this.prisma.fileItem.findFirst({
        where: {
          id: dto.fileId,
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
        },
        select: { id: true },
      });
      if (!file) {
        throw new NotFoundException({
          code: 'FILE_NOT_FOUND',
          messageKey: 'errors.fileNotFound',
        });
      }
    }

    let expiresAt: Date | null = null;
    if (dto.expiresAt) {
      const parsed = new Date(dto.expiresAt);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        throw new BadRequestException({
          code: 'INVALID_EXPIRATION',
          messageKey: 'sharing.errors.invalidExpiration',
        });
      }
      expiresAt = parsed;
    }

    const passwordHash = dto.password
      ? await this.crypto.hashSecret(dto.password)
      : null;

    const token = this.crypto.randomToken(24);

    const created = await this.prisma.publicLink.create({
      data: {
        token,
        createdById: user.sub,
        folderId: dto.folderId ?? null,
        fileId: dto.fileId ?? null,
        passwordHash,
        expiresAt,
        allowDownload: dto.allowDownload ?? !isFileDrop,
        isFileDrop,
        isActive: true,
      },
      include: {
        folder: { select: { id: true, name: true } },
        file: { select: { id: true, name: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'PUBLIC_LINK_CREATED',
        targetType: 'PublicLink',
        targetId: created.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          folderId: created.folderId,
          fileId: created.fileId,
          isFileDrop: created.isFileDrop,
          hasPassword: passwordHash !== null,
        },
      },
    });

    return this.toPublicLinkDto(created);
  }

  async deletePublicLink(
    user: AuthenticatedUser,
    linkId: string,
    meta: SharingRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    this.assertNotDemo(user);

    const existing = await this.prisma.publicLink.findFirst({
      where: { id: linkId, createdById: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'PUBLIC_LINK_NOT_FOUND',
        messageKey: 'sharing.errors.publicLinkNotFound',
      });
    }

    await this.prisma.publicLink.delete({ where: { id: existing.id } });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'PUBLIC_LINK_DELETED',
        targetType: 'PublicLink',
        targetId: existing.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { deleted: true, id: existing.id };
  }

  // ==========================================================================
  // PUBLIC LINKS & FILE DROP (UNAUTHENTICATED ACCESS)
  // ==========================================================================

  async getPublicLinkInfo(token: string): Promise<PublicLinkInfoResponse> {
    const link = await this.resolveActivePublicLink(token);
    const resourceType: 'folder' | 'file' = link.folder ? 'folder' : 'file';
    const resourceName = link.folder?.name ?? link.file?.name ?? '';

    return {
      token: link.token,
      resourceName,
      resourceType,
      requiresPassword: link.passwordHash !== null,
      allowDownload: link.allowDownload,
      isFileDrop: link.isFileDrop,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
      ownerDisplayName: link.createdBy.displayName,
    };
  }

  async preparePublicDownload(
    token: string,
    password: string | undefined,
    meta: SharingRequestMeta,
  ): Promise<PreparedPublicDownload> {
    const link = await this.resolveActivePublicLink(token);
    await this.assertPublicLinkPassword(link.passwordHash, password);

    if (!link.allowDownload || !link.file) {
      throw new ForbiddenException({
        code: 'PUBLIC_DOWNLOAD_DISABLED',
        messageKey: 'sharing.errors.downloadDisabled',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(
      link.createdBy.role as UserRole,
      { storagePoolId: link.file.storagePoolId },
    );

    const absPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      link.createdBy.username,
      link.file.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, absPath);

    const exists = await this.storageEngine.pathExists(absPath);
    if (!exists) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    await this.prisma.publicLink.update({
      where: { id: link.id },
      data: { accessCount: { increment: 1 } },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: null,
        action: 'PUBLIC_LINK_DOWNLOADED',
        targetType: 'PublicLink',
        targetId: link.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          fileId: link.file.id,
          ownerId: link.createdBy.id,
        },
      },
    });

    return {
      absPath,
      fileName: link.file.name,
      mimeType: link.file.mimeType,
    };
  }

  async assertPublicFileDropAllowed(
    token: string,
    password: string | undefined,
  ): Promise<void> {
    const link = await this.resolveActivePublicLink(token);
    if (!link.isFileDrop || !link.folder) {
      throw new ForbiddenException({
        code: 'FILE_DROP_DISABLED',
        messageKey: 'sharing.errors.fileDropDisabled',
      });
    }
    await this.assertPublicLinkPassword(link.passwordHash, password);
  }

  async handlePublicFileDrop(
    token: string,
    password: string | undefined,
    files: Express.Multer.File[],
    meta: SharingRequestMeta,
  ): Promise<FileItemDto[]> {
    const link = await this.resolveActivePublicLink(token);

    if (!link.isFileDrop || !link.folder) {
      throw new ForbiddenException({
        code: 'FILE_DROP_DISABLED',
        messageKey: 'sharing.errors.fileDropDisabled',
      });
    }

    await this.assertPublicLinkPassword(link.passwordHash, password);

    if (!files || files.length === 0) {
      throw new BadRequestException({
        code: 'NO_FILES_UPLOADED',
        messageKey: 'errors.noFilesUploaded',
      });
    }

    // Mount Guard + writable check on the owner's storage pool
    const pool = await this.storageEngine.resolveStorageRoot(
      link.createdBy.role as UserRole,
      {
        storagePoolId: link.folder.storagePoolId,
        requireWritable: true,
      },
    );

    let totalIncomingBytes = 0n;
    for (const file of files) {
      totalIncomingBytes += BigInt(file.size ?? file.buffer?.length ?? 0);
    }

    // Owner quota pre-check
    await this.storageEngine.assertQuotaAvailable(
      link.createdBy.id,
      totalIncomingBytes,
    );

    // Untrusted external drop: enforce strict DEMO-level Magic Bytes + Extension blocking + ClamAV scan
    const validated: Array<{
      safeName: string;
      buffer: Buffer;
      mimeType: string;
      sha256: string;
    }> = [];

    for (const file of files) {
      const safeName = this.storageEngine.sanitizeSegment(file.originalname);
      const rawBuffer = file.path
        ? await fsp.readFile(file.path)
        : file.buffer;
      this.storageEngine.validateUploadSafety(
        UserRole.DEMO,
        safeName,
        rawBuffer,
      );
      await this.storageEngine.scanWithClamAvIfConfigured(
        UserRole.DEMO,
        rawBuffer,
        safeName,
      );

      validated.push({
        safeName,
        buffer: rawBuffer,
        mimeType: file.mimetype || 'application/octet-stream',
        sha256: this.storageEngine.computeSha256(rawBuffer),
      });
    }

    const createdFiles: FileItemDto[] = [];

    for (const item of validated) {
      const finalName = await this.resolveUniqueDropFileName(
        link.createdBy.id,
        link.folder.storagePoolId,
        link.folder.relativePath,
        item.safeName,
      );
      const relativePath = this.storageEngine.normalizeRelativePath(
        `${link.folder.relativePath}/${finalName}`,
      );
      const absPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        link.createdBy.username,
        relativePath,
      );

      const sizeBytes = BigInt(item.buffer.length);
      await this.storageEngine.writeFileSafely(
        pool.rootPath,
        absPath,
        item.buffer,
      );

      let quotaAdjusted = false;
      try {
        await this.storageEngine.adjustUsedBytes(link.createdBy.id, sizeBytes);
        quotaAdjusted = true;

        const created = await this.prisma.fileItem.create({
          data: {
            ownerId: link.createdBy.id,
            storagePoolId: link.folder.storagePoolId,
            folderId: link.folder.id,
            name: finalName,
            relativePath,
            mimeType: item.mimeType,
            sizeBytes,
            sha256Hash: item.sha256,
            isVaultItem: false,
          },
        });

        createdFiles.push({
          id: created.id,
          folderId: created.folderId,
          name: created.name,
          relativePath: created.relativePath,
          mimeType: created.mimeType,
          sizeBytes: created.sizeBytes.toString(),
          sha256Hash: created.sha256Hash,
          tags: created.tags,
          isFavorite: created.isFavorite,
          isTrashed: created.isTrashed,
          trashedAt: created.trashedAt ? created.trashedAt.toISOString() : null,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        });
      } catch (error) {
        if (quotaAdjusted) {
          await this.storageEngine
            .adjustUsedBytes(link.createdBy.id, -sizeBytes)
            .catch(() => undefined);
        }
        await this.storageEngine
          .removePathSafely(pool.rootPath, absPath)
          .catch(() => undefined);
        throw error;
      }
    }

    await this.prisma.publicLink.update({
      where: { id: link.id },
      data: { accessCount: { increment: 1 } },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: null,
        action: 'PUBLIC_FILE_DROP_UPLOADED',
        targetType: 'Folder',
        targetId: link.folder.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          publicLinkId: link.id,
          ownerId: link.createdBy.id,
          fileCount: createdFiles.length,
          fileNames: createdFiles.map((f) => f.name),
        },
      },
    });

    return createdFiles;
  }

  // ==========================================================================
  // FILE & FOLDER COMMENTS
  // ==========================================================================

  async listComments(
    user: AuthenticatedUser,
    query: ListCommentsQueryDto,
  ): Promise<FileCommentDto[]> {
    this.assertNotDemo(user);
    await this.assertCanReadResource(user, query.fileId, query.folderId);

    const comments = await this.prisma.fileComment.findMany({
      where: query.fileId
        ? { fileId: query.fileId }
        : { folderId: query.folderId },
      include: {
        author: { select: { id: true, username: true, displayName: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return comments.map((comment) => ({
      id: comment.id,
      authorId: comment.author.id,
      authorUsername: comment.author.username,
      authorDisplayName: comment.author.displayName,
      fileId: comment.fileId,
      folderId: comment.folderId,
      content: comment.content,
      createdAt: comment.createdAt.toISOString(),
    }));
  }

  async createComment(
    user: AuthenticatedUser,
    dto: CreateCommentDto,
    meta: SharingRequestMeta,
  ): Promise<FileCommentDto> {
    this.assertNotDemo(user);
    await this.assertCanReadResource(user, dto.fileId, dto.folderId);

    const trimmedContent = dto.content.trim();
    if (!trimmedContent) {
      throw new BadRequestException({
        code: 'EMPTY_COMMENT',
        messageKey: 'sharing.errors.emptyComment',
      });
    }

    const created = await this.prisma.fileComment.create({
      data: {
        authorId: user.sub,
        fileId: dto.fileId ?? null,
        folderId: dto.folderId ?? null,
        content: trimmedContent,
      },
      include: {
        author: { select: { id: true, username: true, displayName: true } },
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'COMMENT_CREATED',
        targetType: dto.fileId ? 'FileItem' : 'Folder',
        targetId: dto.fileId ?? dto.folderId ?? null,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { commentId: created.id },
      },
    });

    return {
      id: created.id,
      authorId: created.author.id,
      authorUsername: created.author.username,
      authorDisplayName: created.author.displayName,
      fileId: created.fileId,
      folderId: created.folderId,
      content: created.content,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async deleteComment(
    user: AuthenticatedUser,
    commentId: string,
    meta: SharingRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    this.assertNotDemo(user);

    const comment = await this.prisma.fileComment.findUnique({
      where: { id: commentId },
      include: {
        file: { select: { ownerId: true } },
        folder: { select: { ownerId: true } },
      },
    });

    if (!comment) {
      throw new NotFoundException({
        code: 'COMMENT_NOT_FOUND',
        messageKey: 'sharing.errors.commentNotFound',
      });
    }

    const resourceOwnerId =
      comment.file?.ownerId ?? comment.folder?.ownerId ?? null;
    if (comment.authorId !== user.sub && resourceOwnerId !== user.sub) {
      throw new ForbiddenException({
        code: 'COMMENT_DELETE_FORBIDDEN',
        messageKey: 'sharing.errors.commentDeleteForbidden',
      });
    }

    await this.prisma.fileComment.delete({ where: { id: comment.id } });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'COMMENT_DELETED',
        targetType: 'FileComment',
        targetId: comment.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { deleted: true, id: comment.id };
  }

  // ==========================================================================
  // PRIVATE HELPERS
  // ==========================================================================

  private assertNotDemo(user: AuthenticatedUser): void {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }
  }

  private normalizeIdentifier(raw: string): string {
    const trimmed = raw.trim();
    const withoutAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
    return withoutAt.trim().toLowerCase();
  }

  private async resolveActivePublicLink(token: string) {
    const link = await this.prisma.publicLink.findUnique({
      where: { token },
      include: {
        createdBy: {
          select: {
            id: true,
            username: true,
            displayName: true,
            role: true,
            isActive: true,
          },
        },
        folder: {
          select: {
            id: true,
            name: true,
            relativePath: true,
            storagePoolId: true,
            isTrashed: true,
          },
        },
        file: {
          select: {
            id: true,
            name: true,
            relativePath: true,
            mimeType: true,
            storagePoolId: true,
            isTrashed: true,
            isVaultItem: true,
          },
        },
      },
    });

    if (!link) {
      throw new NotFoundException({
        code: 'PUBLIC_LINK_NOT_FOUND',
        messageKey: 'sharing.errors.publicLinkNotFound',
      });
    }

    const isExpired =
      link.expiresAt !== null && link.expiresAt.getTime() <= Date.now();
    const hasValidTarget =
      (link.folder !== null && !link.folder.isTrashed) ||
      (link.file !== null && !link.file.isTrashed && !link.file.isVaultItem);

    if (
      !link.isActive ||
      isExpired ||
      !hasValidTarget ||
      !link.createdBy.isActive ||
      link.createdBy.role === UserRole.DEMO
    ) {
      throw new GoneException({
        code: 'PUBLIC_LINK_EXPIRED',
        messageKey: 'sharing.errors.publicLinkExpired',
      });
    }

    return link;
  }

  private async assertPublicLinkPassword(
    passwordHash: string | null,
    providedPassword: string | undefined,
  ): Promise<void> {
    if (!passwordHash) {
      return;
    }

    if (!providedPassword) {
      throw new UnauthorizedException({
        code: 'PUBLIC_LINK_PASSWORD_REQUIRED',
        messageKey: 'sharing.errors.publicLinkPasswordRequired',
      });
    }

    const valid = await this.crypto.verifySecret(
      passwordHash,
      providedPassword,
    );
    if (!valid) {
      throw new UnauthorizedException({
        code: 'PUBLIC_LINK_PASSWORD_INVALID',
        messageKey: 'sharing.errors.publicLinkPasswordInvalid',
      });
    }
  }

  private async resolveUniqueDropFileName(
    ownerId: string,
    storagePoolId: string,
    folderRelativePath: string,
    safeName: string,
  ): Promise<string> {
    const candidatePath = this.storageEngine.normalizeRelativePath(
      `${folderRelativePath}/${safeName}`,
    );
    const existing = await this.prisma.fileItem.findUnique({
      where: {
        ownerId_storagePoolId_relativePath: {
          ownerId,
          storagePoolId,
          relativePath: candidatePath,
        },
      },
      select: { id: true },
    });

    if (!existing) {
      return safeName;
    }

    const ext = path.extname(safeName);
    const base = ext ? safeName.slice(0, -ext.length) : safeName;
    const suffix = this.crypto.randomToken(4);
    return `${base}-${suffix}${ext}`;
  }

  private async assertCanReadResource(
    user: AuthenticatedUser,
    fileId: string | undefined,
    folderId: string | undefined,
  ): Promise<void> {
    const hasFile = Boolean(fileId);
    const hasFolder = Boolean(folderId);
    if (hasFile === hasFolder) {
      throw new BadRequestException({
        code: 'INVALID_SHARE_RESOURCE',
        messageKey: 'sharing.errors.invalidResource',
      });
    }

    let ownerId: string;
    let parentFolderId: string | null = null;

    if (fileId) {
      const file = await this.prisma.fileItem.findFirst({
        where: { id: fileId, isTrashed: false, isVaultItem: false },
        select: { ownerId: true, folderId: true },
      });
      if (!file) {
        throw new NotFoundException({
          code: 'FILE_NOT_FOUND',
          messageKey: 'errors.fileNotFound',
        });
      }
      ownerId = file.ownerId;
      parentFolderId = file.folderId;
    } else {
      const folder = await this.prisma.folder.findFirst({
        where: { id: folderId, isTrashed: false },
        select: { ownerId: true },
      });
      if (!folder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
      ownerId = folder.ownerId;
    }

    if (ownerId === user.sub) {
      return;
    }

    const memberships = await this.prisma.groupMember.findMany({
      where: { userId: user.sub },
      select: { groupId: true },
    });
    const groupIds = memberships.map((m) => m.groupId);

    const targetFilters = [
      { targetUserId: user.sub },
      ...(groupIds.length > 0 ? [{ targetGroupId: { in: groupIds } }] : []),
    ];

    const resourceFilters = fileId
      ? [
          { fileId },
          ...(parentFolderId ? [{ folderId: parentFolderId }] : []),
        ]
      : [{ folderId }];

    const acl = await this.prisma.shareAcl.findFirst({
      where: {
        AND: [
          { OR: targetFilters },
          { OR: resourceFilters },
          { permissions: { has: AclPermission.READ } },
        ],
      },
      select: { id: true },
    });

    if (!acl) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        messageKey: 'auth.errors.forbidden',
      });
    }
  }

  private toShareAclItemDto(acl: {
    id: string;
    ownerId: string;
    folderId: string | null;
    fileId: string | null;
    targetUserId: string | null;
    targetGroupId: string | null;
    permissions: string[];
    createdAt: Date;
    owner: { id: string; username: string; displayName: string };
    folder: { id: string; name: string } | null;
    file: { id: string; name: string } | null;
    targetUser: { id: string; username: string; displayName: string } | null;
    targetGroup: { id: string; name: string } | null;
  }): ShareAclItemDto {
    const resourceType: 'folder' | 'file' = acl.folder ? 'folder' : 'file';
    const resourceName = acl.folder?.name ?? acl.file?.name ?? '';

    return {
      id: acl.id,
      ownerId: acl.ownerId,
      ownerUsername: acl.owner.username,
      ownerDisplayName: acl.owner.displayName,
      folderId: acl.folderId,
      fileId: acl.fileId,
      resourceName,
      resourceType,
      targetUserId: acl.targetUserId,
      targetUsername: acl.targetUser?.username ?? null,
      targetDisplayName: acl.targetUser?.displayName ?? null,
      targetGroupId: acl.targetGroupId,
      targetGroupName: acl.targetGroup?.name ?? null,
      permissions: acl.permissions as AclPermission[],
      createdAt: acl.createdAt.toISOString(),
    };
  }

  private toPublicLinkDto(link: {
    id: string;
    token: string;
    folderId: string | null;
    fileId: string | null;
    passwordHash: string | null;
    expiresAt: Date | null;
    allowDownload: boolean;
    isFileDrop: boolean;
    isActive: boolean;
    accessCount: number;
    createdAt: Date;
    folder: { id: string; name: string } | null;
    file: { id: string; name: string } | null;
  }): PublicLinkDto {
    const resourceType: 'folder' | 'file' = link.folder ? 'folder' : 'file';
    const resourceName = link.folder?.name ?? link.file?.name ?? '';

    return {
      id: link.id,
      token: link.token,
      folderId: link.folderId,
      fileId: link.fileId,
      resourceName,
      resourceType,
      hasPassword: link.passwordHash !== null,
      expiresAt: link.expiresAt ? link.expiresAt.toISOString() : null,
      allowDownload: link.allowDownload,
      isFileDrop: link.isFileDrop,
      isActive: link.isActive,
      accessCount: link.accessCount,
      createdAt: link.createdAt.toISOString(),
    };
  }
}
