import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  SUBSCRIPTION_PLANS,
  SubscriptionPlan,
  UserRole,
  type FamilyInviteDto,
  type FamilyMemberDto,
  type FamilyPlanOverviewDto,
  type PlanUpgradeRequestDto,
  type SubscriptionPlanFeatures,
  type SubscriptionPlanSpec,
  type UserSubscriptionSummaryDto,
} from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { MailService } from '../security/mail.service';

const PLAN_ORDER: readonly SubscriptionPlan[] = [
  SubscriptionPlan.FREE,
  SubscriptionPlan.PLUS,
  SubscriptionPlan.PRO,
  SubscriptionPlan.FAMILY,
];

type BooleanFeatureKey = {
  [K in keyof SubscriptionPlanFeatures]: SubscriptionPlanFeatures[K] extends boolean
    ? K
    : never;
}[keyof SubscriptionPlanFeatures];

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
  ) {}

  listPlans(): SubscriptionPlanSpec[] {
    return PLAN_ORDER.map((id) => SUBSCRIPTION_PLANS[id]);
  }

  /**
   * Resolves a user's effective subscription plan (including Family inheritance
   * from either a FAMILY owner or a SUPER_ADMIN owner).
   */
  async resolveEffectivePlan(userId: string): Promise<{
    role: UserRole;
    assignedPlan: SubscriptionPlan;
    effectivePlan: SubscriptionPlan;
    isUnlimitedAdmin: boolean;
    inheritsFamily: boolean;
    familyOwnerId: string | null;
    familyOwnerUsername: string | null;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        subscriptionPlan: true,
        familyOwnerId: true,
        familyOwner: {
          select: {
            id: true,
            username: true,
            role: true,
            subscriptionPlan: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    const role = user.role as UserRole;
    const assignedPlan = user.subscriptionPlan as SubscriptionPlan;
    const isUnlimitedAdmin = role === UserRole.SUPER_ADMIN;

    const inheritsFamily =
      user.familyOwner !== null &&
      (user.familyOwner.subscriptionPlan === SubscriptionPlan.FAMILY ||
        user.familyOwner.role === UserRole.SUPER_ADMIN);

    const effectivePlan: SubscriptionPlan = inheritsFamily
      ? SubscriptionPlan.FAMILY
      : assignedPlan;

    return {
      role,
      assignedPlan,
      effectivePlan,
      isUnlimitedAdmin,
      inheritsFamily,
      familyOwnerId: user.familyOwnerId,
      familyOwnerUsername: inheritsFamily ? user.familyOwner!.username : null,
    };
  }

  async getMySubscription(
    currentUser: AuthenticatedUser,
  ): Promise<UserSubscriptionSummaryDto> {
    const [resolved, userMeta, pendingReq] = await Promise.all([
      this.resolveEffectivePlan(currentUser.sub),
      this.prisma.user.findUnique({
        where: { id: currentUser.sub },
        select: { subscriptionUpdatedAt: true },
      }),
      this.prisma.planUpgradeRequest.findFirst({
        where: { userId: currentUser.sub, status: 'PENDING' },
        include: {
          user: {
            select: { username: true, displayName: true, email: true },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const planSpec = SUBSCRIPTION_PLANS[resolved.effectivePlan];
    const isFamilyOwner =
      (resolved.effectivePlan === SubscriptionPlan.FAMILY ||
        resolved.isUnlimitedAdmin) &&
      resolved.familyOwnerId === null;

    const activeDevicesCount = await this.prisma.storageDevice.count({
      where: {
        ownerId: currentUser.sub,
        revokedAt: null,
      },
    });

    let familyMembersCount = 1;
    let familyTotalDevicesCount = activeDevicesCount;

    if (
      resolved.effectivePlan === SubscriptionPlan.FAMILY ||
      resolved.isUnlimitedAdmin
    ) {
      const rootOwnerId = resolved.familyOwnerId ?? currentUser.sub;
      const memberUsers = await this.prisma.user.findMany({
        where: {
          OR: [{ id: rootOwnerId }, { familyOwnerId: rootOwnerId }],
        },
        select: { id: true },
      });
      familyMembersCount = memberUsers.length;
      familyTotalDevicesCount = await this.prisma.storageDevice.count({
        where: {
          ownerId: { in: memberUsers.map((m) => m.id) },
          revokedAt: null,
        },
      });
    }

    return {
      assignedPlan: resolved.assignedPlan,
      effectivePlan: resolved.effectivePlan,
      planSpec,
      isUnlimitedAdmin: resolved.isUnlimitedAdmin,
      isFamilyOwner,
      familyOwnerUsername: resolved.familyOwnerUsername,
      activeDevicesCount,
      familyMembersCount,
      familyTotalDevicesCount,
      subscriptionUpdatedAt: userMeta?.subscriptionUpdatedAt
        ? userMeta.subscriptionUpdatedAt.toISOString()
        : null,
      pendingUpgradeRequest: pendingReq
        ? this.toUpgradeRequestDto(pendingReq)
        : null,
    };
  }

  /**
   * Direct plan switching:
   * - SUPER_ADMIN can switch directly to any plan.
   * - Regular users can ONLY downgrade to FREE directly (paid plans require
   *   Super Admin approval via POST /billing/upgrade-requests until payment
   *   gateway integration is enabled).
   */
  async selectPlan(
    currentUser: AuthenticatedUser,
    plan: SubscriptionPlan,
  ): Promise<UserSubscriptionSummaryDto> {
    if (currentUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_FORBIDDEN',
        messageKey: 'errors.forbidden',
      });
    }

    const isSuperAdmin = currentUser.role === UserRole.SUPER_ADMIN;
    if (!isSuperAdmin && plan !== SubscriptionPlan.FREE) {
      throw new ForbiddenException({
        code: 'PAID_PLAN_REQUIRES_ADMIN_APPROVAL',
        messageKey: 'billing.errors.paidPlanRequiresApproval',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      if (plan !== SubscriptionPlan.FAMILY) {
        // Detach family members and remove them from shared group if downgrading
        const ownerRecord = await tx.user.findUnique({
          where: { id: currentUser.sub },
          select: { familySharedGroupId: true },
        });
        const oldMembers = await tx.user.findMany({
          where: { familyOwnerId: currentUser.sub },
          select: { id: true },
        });

        await tx.user.updateMany({
          where: { familyOwnerId: currentUser.sub },
          data: { familyOwnerId: null },
        });

        await tx.familyInvite.updateMany({
          where: { ownerId: currentUser.sub, status: 'PENDING' },
          data: { status: 'CANCELLED', respondedAt: new Date() },
        });

        if (ownerRecord?.familySharedGroupId && oldMembers.length > 0) {
          await tx.groupMember.deleteMany({
            where: {
              groupId: ownerRecord.familySharedGroupId,
              userId: { in: oldMembers.map((m) => m.id) },
            },
          });
        }
      }

      await tx.user.update({
        where: { id: currentUser.sub },
        data: {
          subscriptionPlan: plan,
          subscriptionUpdatedAt: new Date(),
          familyOwnerId: null,
        },
      });

      await tx.planUpgradeRequest.updateMany({
        where: { userId: currentUser.sub, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });

      await tx.auditLog.create({
        data: {
          actorId: currentUser.sub,
          action: 'SUBSCRIPTION_PLAN_CHANGED',
          targetType: 'User',
          targetId: currentUser.sub,
          metadata: {
            plan,
            monthlyPriceKrw: SUBSCRIPTION_PLANS[plan].monthlyPriceKrw,
          },
        },
      });
    });

    if (plan === SubscriptionPlan.FAMILY) {
      await this.ensureFamilySharedGroup(currentUser.sub);
    }

    return this.getMySubscription(currentUser);
  }

  /**
   * Regular users submit a plan upgrade request for Super Admin approval.
   */
  async createUpgradeRequest(
    currentUser: AuthenticatedUser,
    requestedPlan: SubscriptionPlan,
    note?: string,
  ): Promise<UserSubscriptionSummaryDto> {
    if (currentUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_FORBIDDEN',
        messageKey: 'errors.forbidden',
      });
    }

    if (requestedPlan === SubscriptionPlan.FREE) {
      return this.selectPlan(currentUser, SubscriptionPlan.FREE);
    }

    // Super Admin activates directly without needing a pending request
    if (currentUser.role === UserRole.SUPER_ADMIN) {
      return this.selectPlan(currentUser, requestedPlan);
    }

    const resolved = await this.resolveEffectivePlan(currentUser.sub);
    if (resolved.assignedPlan === requestedPlan) {
      throw new BadRequestException({
        code: 'ALREADY_ON_PLAN',
        messageKey: 'billing.errors.alreadyOnPlan',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.planUpgradeRequest.updateMany({
        where: { userId: currentUser.sub, status: 'PENDING' },
        data: { status: 'CANCELLED' },
      });

      await tx.planUpgradeRequest.create({
        data: {
          userId: currentUser.sub,
          currentPlan: resolved.assignedPlan,
          requestedPlan,
          note: note?.trim() || null,
          status: 'PENDING',
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: currentUser.sub,
          action: 'SUBSCRIPTION_UPGRADE_REQUESTED',
          targetType: 'User',
          targetId: currentUser.sub,
          metadata: {
            currentPlan: resolved.assignedPlan,
            requestedPlan,
          },
        },
      });
    });

    // Notify all SUPER_ADMINs via email (non-blocking)
    const requester = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: { username: true, displayName: true, email: true },
    });
    if (requester) {
      void this.mailService.sendPlanUpgradeRequestEmail({
        requesterUsername: requester.username,
        requesterDisplayName: requester.displayName,
        requesterEmail: requester.email,
        currentPlan: resolved.assignedPlan,
        requestedPlan,
        monthlyPriceKrw: SUBSCRIPTION_PLANS[requestedPlan].monthlyPriceKrw,
        note: note?.trim() || null,
      });
    }

    return this.getMySubscription(currentUser);
  }

  async cancelUpgradeRequest(
    currentUser: AuthenticatedUser,
    requestId: string,
  ): Promise<UserSubscriptionSummaryDto> {
    const req = await this.prisma.planUpgradeRequest.findUnique({
      where: { id: requestId },
    });

    if (!req || req.userId !== currentUser.sub || req.status !== 'PENDING') {
      throw new NotFoundException({
        code: 'UPGRADE_REQUEST_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.planUpgradeRequest.update({
      where: { id: req.id },
      data: { status: 'CANCELLED' },
    });

    return this.getMySubscription(currentUser);
  }

  /**
   * Ensures a real Family Shared Space Group exists for a Family owner.
   */
  async ensureFamilySharedGroup(
    ownerId: string,
  ): Promise<{ id: string; name: string }> {
    const owner = await this.prisma.user.findUnique({
      where: { id: ownerId },
      select: {
        id: true,
        username: true,
        displayName: true,
        familySharedGroupId: true,
      },
    });

    if (!owner) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    if (owner.familySharedGroupId) {
      const existing = await this.prisma.group.findUnique({
        where: { id: owner.familySharedGroupId },
        select: { id: true, name: true },
      });
      if (existing) {
        return existing;
      }
    }

    const groupName = `Family Space (@${owner.username})`;
    const created = await this.prisma.group.create({
      data: {
        name: groupName,
        description: `Shared Family workspace for ${owner.displayName}`,
        createdById: owner.id,
        members: {
          create: {
            userId: owner.id,
            role: 'OWNER',
          },
        },
      },
      select: { id: true, name: true },
    });

    await this.prisma.user.update({
      where: { id: owner.id },
      data: { familySharedGroupId: created.id },
    });

    return created;
  }

  async getFamilyOverview(
    currentUser: AuthenticatedUser,
  ): Promise<FamilyPlanOverviewDto> {
    const summary = await this.getMySubscription(currentUser);
    const familySpec = SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY];

    const incomingInviteRows = await this.prisma.familyInvite.findMany({
      where: { inviteeId: currentUser.sub, status: 'PENDING' },
      include: {
        owner: { select: { id: true, username: true, displayName: true } },
        invitee: { select: { username: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    const incomingInvites: FamilyInviteDto[] = incomingInviteRows.map((inv) => ({
      id: inv.id,
      ownerId: inv.ownerId,
      ownerUsername: inv.owner.username,
      ownerDisplayName: inv.owner.displayName,
      inviteeUsername: inv.invitee.username,
      status: inv.status,
      createdAt: inv.createdAt.toISOString(),
    }));

    const isEligible =
      summary.effectivePlan === SubscriptionPlan.FAMILY ||
      summary.isUnlimitedAdmin;

    if (!isEligible) {
      return {
        isEligible: false,
        isOwner: false,
        maxUsers: familySpec.maxUsers,
        maxDevicesPerUser: familySpec.maxDevicesPerUser,
        maxTotalDevices: familySpec.maxTotalDevices,
        totalDevicesUsed: 0,
        familySharedGroupId: null,
        familySharedGroupName: null,
        members: [],
        pendingSentInvites: [],
        incomingInvites,
      };
    }

    const userRecord = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: { id: true, familyOwnerId: true },
    });

    const rootOwnerId = userRecord?.familyOwnerId ?? currentUser.sub;
    const isOwner = rootOwnerId === currentUser.sub;

    const sharedGroup = await this.ensureFamilySharedGroup(rootOwnerId);

    const [memberRows, sentInviteRows] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          OR: [{ id: rootOwnerId }, { familyOwnerId: rootOwnerId }],
        },
        select: {
          id: true,
          username: true,
          email: true,
          displayName: true,
          createdAt: true,
          _count: {
            select: {
              storageDevices: {
                where: { revokedAt: null },
              },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
      isOwner
        ? this.prisma.familyInvite.findMany({
            where: { ownerId: rootOwnerId, status: 'PENDING' },
            include: {
              owner: { select: { id: true, username: true, displayName: true } },
              invitee: { select: { username: true } },
            },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);

    const members: FamilyMemberDto[] = memberRows
      .sort((a, b) => (a.id === rootOwnerId ? -1 : b.id === rootOwnerId ? 1 : 0))
      .map((row) => ({
        id: row.id,
        username: row.username,
        email: row.email,
        displayName: row.displayName,
        isOwner: row.id === rootOwnerId,
        activeDevicesCount: row._count.storageDevices,
        maxDevicesPerUser: familySpec.maxDevicesPerUser,
        createdAt: row.createdAt.toISOString(),
      }));

    const pendingSentInvites: FamilyInviteDto[] = sentInviteRows.map((inv) => ({
      id: inv.id,
      ownerId: inv.ownerId,
      ownerUsername: inv.owner.username,
      ownerDisplayName: inv.owner.displayName,
      inviteeUsername: inv.invitee.username,
      status: inv.status,
      createdAt: inv.createdAt.toISOString(),
    }));

    const totalDevicesUsed = members.reduce(
      (sum, m) => sum + m.activeDevicesCount,
      0,
    );

    return {
      isEligible: true,
      isOwner,
      maxUsers: familySpec.maxUsers,
      maxDevicesPerUser: familySpec.maxDevicesPerUser,
      maxTotalDevices: familySpec.maxTotalDevices,
      totalDevicesUsed,
      familySharedGroupId: sharedGroup.id,
      familySharedGroupName: sharedGroup.name,
      members,
      pendingSentInvites,
      incomingInvites,
    };
  }

  /**
   * Sends a consent-based Family Invite instead of forcefully adding users.
   * Blocks ADMIN/SUPER_ADMIN/DEMO, existing family owners, and avoids PII leaks.
   */
  async sendFamilyInvite(
    currentUser: AuthenticatedUser,
    identifier: string,
  ): Promise<FamilyPlanOverviewDto> {
    const summary = await this.getMySubscription(currentUser);
    const familySpec = SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY];

    const canManage =
      (summary.effectivePlan === SubscriptionPlan.FAMILY &&
        summary.isFamilyOwner) ||
      summary.isUnlimitedAdmin;

    if (!canManage) {
      throw new ForbiddenException({
        code: 'FAMILY_PLAN_REQUIRED',
        messageKey: 'billing.errors.familyPlanRequired',
      });
    }

    const [currentMemberCount, pendingInviteCount] = await Promise.all([
      this.prisma.user.count({
        where: {
          OR: [{ id: currentUser.sub }, { familyOwnerId: currentUser.sub }],
        },
      }),
      this.prisma.familyInvite.count({
        where: { ownerId: currentUser.sub, status: 'PENDING' },
      }),
    ]);

    if (currentMemberCount + pendingInviteCount >= familySpec.maxUsers) {
      throw new BadRequestException({
        code: 'FAMILY_MEMBER_LIMIT_REACHED',
        messageKey: 'billing.errors.familyMemberLimitReached',
      });
    }

    const normalized = identifier.trim().toLowerCase();
    const target = await this.prisma.user.findFirst({
      where: {
        OR: [{ username: normalized }, { email: normalized }],
      },
      select: {
        id: true,
        username: true,
        role: true,
        familyOwnerId: true,
        _count: {
          select: { familyMembers: true },
        },
      },
    });

    if (
      !target ||
      target.id === currentUser.sub ||
      target.role === UserRole.DEMO ||
      target.role === UserRole.ADMIN ||
      target.role === UserRole.SUPER_ADMIN ||
      target.familyOwnerId !== null ||
      target._count.familyMembers > 0
    ) {
      throw new BadRequestException({
        code: 'FAMILY_INVITE_NOT_ELIGIBLE',
        messageKey: 'billing.errors.inviteNotEligible',
      });
    }

    const existingPending = await this.prisma.familyInvite.findFirst({
      where: {
        ownerId: currentUser.sub,
        inviteeId: target.id,
        status: 'PENDING',
      },
      select: { id: true },
    });

    if (existingPending) {
      throw new ConflictException({
        code: 'FAMILY_INVITE_ALREADY_PENDING',
        messageKey: 'billing.errors.inviteAlreadyPending',
      });
    }

    await this.prisma.familyInvite.create({
      data: {
        ownerId: currentUser.sub,
        inviteeId: target.id,
        status: 'PENDING',
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'FAMILY_INVITE_SENT',
        targetType: 'User',
        targetId: target.id,
        metadata: { inviteeUsername: target.username },
      },
    });

    return this.getFamilyOverview(currentUser);
  }

  async acceptFamilyInvite(
    currentUser: AuthenticatedUser,
    inviteId: string,
  ): Promise<FamilyPlanOverviewDto> {
    const invite = await this.prisma.familyInvite.findUnique({
      where: { id: inviteId },
      include: {
        owner: {
          select: {
            id: true,
            role: true,
            subscriptionPlan: true,
          },
        },
      },
    });

    if (
      !invite ||
      invite.inviteeId !== currentUser.sub ||
      invite.status !== 'PENDING'
    ) {
      throw new NotFoundException({
        code: 'FAMILY_INVITE_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    const ownerStillEligible =
      invite.owner.subscriptionPlan === SubscriptionPlan.FAMILY ||
      invite.owner.role === UserRole.SUPER_ADMIN;

    if (!ownerStillEligible) {
      await this.prisma.familyInvite.update({
        where: { id: invite.id },
        data: { status: 'CANCELLED', respondedAt: new Date() },
      });
      throw new BadRequestException({
        code: 'FAMILY_PLAN_INACTIVE',
        messageKey: 'billing.errors.familyPlanRequired',
      });
    }

    const familySpec = SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY];

    const [ownerMembers, inviteeDevices] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          OR: [{ id: invite.ownerId }, { familyOwnerId: invite.ownerId }],
        },
        select: { id: true },
      }),
      this.prisma.storageDevice.count({
        where: { ownerId: currentUser.sub, revokedAt: null },
      }),
    ]);

    if (ownerMembers.length >= familySpec.maxUsers) {
      throw new BadRequestException({
        code: 'FAMILY_MEMBER_LIMIT_REACHED',
        messageKey: 'billing.errors.familyMemberLimitReached',
      });
    }

    if (inviteeDevices > familySpec.maxDevicesPerUser) {
      throw new BadRequestException({
        code: 'FAMILY_INVITEE_DEVICE_LIMIT_EXCEEDED',
        messageKey: 'billing.errors.inviteeDeviceOverflow',
      });
    }

    const familyDevicesCount = await this.prisma.storageDevice.count({
      where: {
        ownerId: { in: ownerMembers.map((m) => m.id) },
        revokedAt: null,
      },
    });

    if (familyDevicesCount + inviteeDevices > familySpec.maxTotalDevices) {
      throw new BadRequestException({
        code: 'FAMILY_DEVICE_LIMIT_REACHED',
        messageKey: 'billing.errors.familyDeviceLimitReached',
      });
    }

    const sharedGroup = await this.ensureFamilySharedGroup(invite.ownerId);

    await this.prisma.$transaction(async (tx) => {
      await tx.familyInvite.update({
        where: { id: invite.id },
        data: { status: 'ACCEPTED', respondedAt: new Date() },
      });

      // Cancel any other pending invites for this user
      await tx.familyInvite.updateMany({
        where: {
          inviteeId: currentUser.sub,
          status: 'PENDING',
          id: { not: invite.id },
        },
        data: { status: 'DECLINED', respondedAt: new Date() },
      });

      await tx.user.update({
        where: { id: currentUser.sub },
        data: { familyOwnerId: invite.ownerId },
      });

      await tx.groupMember.upsert({
        where: {
          groupId_userId: {
            groupId: sharedGroup.id,
            userId: currentUser.sub,
          },
        },
        create: {
          groupId: sharedGroup.id,
          userId: currentUser.sub,
          role: 'MEMBER',
        },
        update: {},
      });

      await tx.auditLog.create({
        data: {
          actorId: currentUser.sub,
          action: 'FAMILY_INVITE_ACCEPTED',
          targetType: 'User',
          targetId: invite.ownerId,
        },
      });
    });

    return this.getFamilyOverview(currentUser);
  }

  async declineFamilyInvite(
    currentUser: AuthenticatedUser,
    inviteId: string,
  ): Promise<FamilyPlanOverviewDto> {
    const invite = await this.prisma.familyInvite.findUnique({
      where: { id: inviteId },
    });

    if (
      !invite ||
      invite.inviteeId !== currentUser.sub ||
      invite.status !== 'PENDING'
    ) {
      throw new NotFoundException({
        code: 'FAMILY_INVITE_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.familyInvite.update({
      where: { id: invite.id },
      data: { status: 'DECLINED', respondedAt: new Date() },
    });

    return this.getFamilyOverview(currentUser);
  }

  async cancelFamilyInvite(
    currentUser: AuthenticatedUser,
    inviteId: string,
  ): Promise<FamilyPlanOverviewDto> {
    const invite = await this.prisma.familyInvite.findUnique({
      where: { id: inviteId },
    });

    if (
      !invite ||
      invite.ownerId !== currentUser.sub ||
      invite.status !== 'PENDING'
    ) {
      throw new NotFoundException({
        code: 'FAMILY_INVITE_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.familyInvite.update({
      where: { id: invite.id },
      data: { status: 'CANCELLED', respondedAt: new Date() },
    });

    return this.getFamilyOverview(currentUser);
  }

  async leaveFamily(
    currentUser: AuthenticatedUser,
  ): Promise<FamilyPlanOverviewDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: {
        familyOwnerId: true,
        familyOwner: { select: { familySharedGroupId: true } },
      },
    });

    if (!user?.familyOwnerId) {
      throw new BadRequestException({
        code: 'NOT_IN_FAMILY',
        messageKey: 'errors.invalidInput',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: currentUser.sub },
        data: { familyOwnerId: null },
      });

      if (user.familyOwner?.familySharedGroupId) {
        await tx.groupMember.deleteMany({
          where: {
            groupId: user.familyOwner.familySharedGroupId,
            userId: currentUser.sub,
          },
        });
      }
    });

    return this.getFamilyOverview(currentUser);
  }

  async removeFamilyMember(
    currentUser: AuthenticatedUser,
    memberId: string,
  ): Promise<FamilyPlanOverviewDto> {
    const [target, owner] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: memberId },
        select: { id: true, username: true, familyOwnerId: true },
      }),
      this.prisma.user.findUnique({
        where: { id: currentUser.sub },
        select: { familySharedGroupId: true },
      }),
    ]);

    if (!target || target.familyOwnerId !== currentUser.sub) {
      throw new NotFoundException({
        code: 'FAMILY_MEMBER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: target.id },
        data: { familyOwnerId: null },
      });

      if (owner?.familySharedGroupId) {
        await tx.groupMember.deleteMany({
          where: {
            groupId: owner.familySharedGroupId,
            userId: target.id,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: currentUser.sub,
          action: 'FAMILY_MEMBER_REMOVED',
          targetType: 'User',
          targetId: target.id,
          metadata: { memberUsername: target.username },
        },
      });
    });

    return this.getFamilyOverview(currentUser);
  }

  /**
   * Centralized feature entitlement check across all modules.
   * SUPER_ADMIN is always exempt.
   */
  async assertFeature(
    userId: string,
    feature: BooleanFeatureKey,
    messageKey = 'billing.errors.planUpgradeRequired',
  ): Promise<void> {
    const resolved = await this.resolveEffectivePlan(userId);
    if (resolved.isUnlimitedAdmin) {
      return;
    }

    if (!SUBSCRIPTION_PLANS[resolved.effectivePlan].features[feature]) {
      throw new ForbiddenException({
        code: 'PLAN_UPGRADE_REQUIRED',
        messageKey,
        details: { feature, currentPlan: resolved.effectivePlan },
      });
    }
  }

  /**
   * Enforces device count limits based on the user's effective subscription plan.
   * SUPER_ADMIN is exempt so the server owner is never blocked.
   */
  async assertCanAddDevice(userId: string): Promise<void> {
    const resolved = await this.resolveEffectivePlan(userId);
    if (resolved.isUnlimitedAdmin) {
      return;
    }

    const spec = SUBSCRIPTION_PLANS[resolved.effectivePlan];

    const userDeviceCount = await this.prisma.storageDevice.count({
      where: { ownerId: userId, revokedAt: null },
    });

    if (userDeviceCount >= spec.maxDevicesPerUser) {
      throw new ForbiddenException({
        code: 'PLAN_DEVICE_LIMIT_REACHED',
        messageKey: 'billing.errors.deviceLimitReached',
      });
    }

    if (resolved.effectivePlan === SubscriptionPlan.FAMILY) {
      const rootOwnerId = resolved.familyOwnerId ?? userId;
      const memberUsers = await this.prisma.user.findMany({
        where: {
          OR: [{ id: rootOwnerId }, { familyOwnerId: rootOwnerId }],
        },
        select: { id: true },
      });

      const familyTotalDevices = await this.prisma.storageDevice.count({
        where: {
          ownerId: { in: memberUsers.map((m) => m.id) },
          revokedAt: null,
        },
      });

      if (familyTotalDevices >= spec.maxTotalDevices) {
        throw new ForbiddenException({
          code: 'FAMILY_DEVICE_LIMIT_REACHED',
          messageKey: 'billing.errors.familyDeviceLimitReached',
        });
      }
    }
  }

  async assertCanUseAutoSync(userId: string): Promise<void> {
    await this.assertFeature(
      userId,
      'autoFolderSync',
      'billing.errors.syncUpgradeRequired',
    );
  }

  private toUpgradeRequestDto(row: {
    id: string;
    userId: string;
    currentPlan: string;
    requestedPlan: string;
    note: string | null;
    status: string;
    reviewedAt: Date | null;
    createdAt: Date;
    user: { username: string; displayName: string; email: string };
  }): PlanUpgradeRequestDto {
    return {
      id: row.id,
      userId: row.userId,
      username: row.user.username,
      displayName: row.user.displayName,
      email: row.user.email,
      currentPlan: row.currentPlan as SubscriptionPlan,
      requestedPlan: row.requestedPlan as SubscriptionPlan,
      note: row.note,
      status: row.status as PlanUpgradeRequestDto['status'],
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
