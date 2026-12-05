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
  type FamilyMemberDto,
  type FamilyPlanOverviewDto,
  type SubscriptionPlanSpec,
  type UserSubscriptionSummaryDto,
} from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';

const PLAN_ORDER: readonly SubscriptionPlan[] = [
  SubscriptionPlan.FREE,
  SubscriptionPlan.PLUS,
  SubscriptionPlan.PRO,
  SubscriptionPlan.FAMILY,
];

@Injectable()
export class BillingService {
  constructor(private readonly prisma: PrismaService) {}

  listPlans(): SubscriptionPlanSpec[] {
    return PLAN_ORDER.map((id) => SUBSCRIPTION_PLANS[id]);
  }

  async getMySubscription(
    currentUser: AuthenticatedUser,
  ): Promise<UserSubscriptionSummaryDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: {
        id: true,
        role: true,
        subscriptionPlan: true,
        subscriptionUpdatedAt: true,
        familyOwnerId: true,
        familyOwner: {
          select: {
            id: true,
            username: true,
            subscriptionPlan: true,
          },
        },
        familyMembers: {
          select: { id: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    const assignedPlan = user.subscriptionPlan as SubscriptionPlan;
    const isUnlimitedAdmin = user.role === UserRole.SUPER_ADMIN;

    const inheritsFamily =
      user.familyOwner !== null &&
      user.familyOwner.subscriptionPlan === SubscriptionPlan.FAMILY;

    const effectivePlan: SubscriptionPlan = inheritsFamily
      ? SubscriptionPlan.FAMILY
      : assignedPlan;

    const planSpec = SUBSCRIPTION_PLANS[effectivePlan];
    const isFamilyOwner =
      effectivePlan === SubscriptionPlan.FAMILY && user.familyOwnerId === null;

    const activeDevicesCount = await this.prisma.storageDevice.count({
      where: {
        ownerId: user.id,
        revokedAt: null,
      },
    });

    let familyMembersCount = 1;
    let familyTotalDevicesCount = activeDevicesCount;

    if (effectivePlan === SubscriptionPlan.FAMILY) {
      const rootOwnerId = user.familyOwnerId ?? user.id;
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
      assignedPlan,
      effectivePlan,
      planSpec,
      isUnlimitedAdmin,
      isFamilyOwner,
      familyOwnerUsername: inheritsFamily ? user.familyOwner!.username : null,
      activeDevicesCount,
      familyMembersCount,
      familyTotalDevicesCount,
      subscriptionUpdatedAt: user.subscriptionUpdatedAt
        ? user.subscriptionUpdatedAt.toISOString()
        : null,
    };
  }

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

    // Update the user's subscription plan (if downgrading from FAMILY, detach members safely)
    await this.prisma.$transaction(async (tx) => {
      if (plan !== SubscriptionPlan.FAMILY) {
        await tx.user.updateMany({
          where: { familyOwnerId: currentUser.sub },
          data: { familyOwnerId: null },
        });
      }

      await tx.user.update({
        where: { id: currentUser.sub },
        data: {
          subscriptionPlan: plan,
          subscriptionUpdatedAt: new Date(),
          // Selecting an individual plan leaves any existing family group
          familyOwnerId: null,
        },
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

    return this.getMySubscription(currentUser);
  }

  async getFamilyOverview(
    currentUser: AuthenticatedUser,
  ): Promise<FamilyPlanOverviewDto> {
    const summary = await this.getMySubscription(currentUser);
    const familySpec = SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY];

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
        members: [],
      };
    }

    const userRecord = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: { id: true, familyOwnerId: true },
    });

    const rootOwnerId = userRecord?.familyOwnerId ?? currentUser.sub;
    const isOwner = rootOwnerId === currentUser.sub;

    const memberRows = await this.prisma.user.findMany({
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
    });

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
      members,
    };
  }

  async addFamilyMember(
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

    const currentMemberCount = await this.prisma.user.count({
      where: {
        OR: [{ id: currentUser.sub }, { familyOwnerId: currentUser.sub }],
      },
    });

    if (currentMemberCount >= familySpec.maxUsers) {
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
      },
    });

    if (!target || target.role === UserRole.DEMO) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'billing.errors.memberNotFound',
      });
    }

    if (target.id === currentUser.sub) {
      throw new BadRequestException({
        code: 'CANNOT_ADD_SELF',
        messageKey: 'errors.invalidInput',
      });
    }

    if (target.familyOwnerId && target.familyOwnerId !== currentUser.sub) {
      throw new ConflictException({
        code: 'USER_IN_ANOTHER_FAMILY',
        messageKey: 'billing.errors.alreadyInFamily',
      });
    }

    await this.prisma.user.update({
      where: { id: target.id },
      data: {
        familyOwnerId: currentUser.sub,
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'FAMILY_MEMBER_ADDED',
        targetType: 'User',
        targetId: target.id,
        metadata: { memberUsername: target.username },
      },
    });

    return this.getFamilyOverview(currentUser);
  }

  async removeFamilyMember(
    currentUser: AuthenticatedUser,
    memberId: string,
  ): Promise<FamilyPlanOverviewDto> {
    const target = await this.prisma.user.findUnique({
      where: { id: memberId },
      select: { id: true, username: true, familyOwnerId: true },
    });

    if (!target || target.familyOwnerId !== currentUser.sub) {
      throw new NotFoundException({
        code: 'FAMILY_MEMBER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    await this.prisma.user.update({
      where: { id: target.id },
      data: { familyOwnerId: null },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: currentUser.sub,
        action: 'FAMILY_MEMBER_REMOVED',
        targetType: 'User',
        targetId: target.id,
        metadata: { memberUsername: target.username },
      },
    });

    return this.getFamilyOverview(currentUser);
  }

  /**
   * Enforces device count limits based on the user's effective subscription plan.
   * SUPER_ADMIN is exempt so the server owner is never blocked.
   */
  async assertCanAddDevice(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        subscriptionPlan: true,
        familyOwnerId: true,
        familyOwner: {
          select: { id: true, subscriptionPlan: true },
        },
      },
    });

    if (!user || user.role === UserRole.SUPER_ADMIN) {
      return;
    }

    const inheritsFamily =
      user.familyOwner !== null &&
      user.familyOwner.subscriptionPlan === SubscriptionPlan.FAMILY;

    const effectivePlan: SubscriptionPlan = inheritsFamily
      ? SubscriptionPlan.FAMILY
      : (user.subscriptionPlan as SubscriptionPlan);

    const spec = SUBSCRIPTION_PLANS[effectivePlan];

    const userDeviceCount = await this.prisma.storageDevice.count({
      where: { ownerId: user.id, revokedAt: null },
    });

    if (userDeviceCount >= spec.maxDevicesPerUser) {
      throw new ForbiddenException({
        code: 'PLAN_DEVICE_LIMIT_REACHED',
        messageKey: 'billing.errors.deviceLimitReached',
      });
    }

    if (effectivePlan === SubscriptionPlan.FAMILY) {
      const rootOwnerId = user.familyOwnerId ?? user.id;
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

  /**
   * Enforces Auto Folder Sync entitlement (Plus, Pro, Family, or SUPER_ADMIN).
   */
  async assertCanUseAutoSync(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        role: true,
        subscriptionPlan: true,
        familyOwner: { select: { subscriptionPlan: true } },
      },
    });

    if (!user || user.role === UserRole.SUPER_ADMIN) {
      return;
    }

    const effectivePlan: SubscriptionPlan =
      user.familyOwner?.subscriptionPlan === SubscriptionPlan.FAMILY
        ? SubscriptionPlan.FAMILY
        : (user.subscriptionPlan as SubscriptionPlan);

    if (!SUBSCRIPTION_PLANS[effectivePlan].features.autoFolderSync) {
      throw new ForbiddenException({
        code: 'PLAN_UPGRADE_REQUIRED',
        messageKey: 'billing.errors.syncUpgradeRequired',
      });
    }
  }
}
