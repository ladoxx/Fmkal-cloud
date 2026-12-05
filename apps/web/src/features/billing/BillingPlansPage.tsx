import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Crown,
  FolderHeart,
  Laptop,
  Loader2,
  LogOut,
  Mail,
  Minus,
  Shield,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
  Zap,
} from 'lucide-react';
import {
  SUBSCRIPTION_PLANS,
  SubscriptionPlan,
  UserRole,
  type FamilyPlanOverviewDto,
  type SubscriptionPlanSpec,
  type UserSubscriptionSummaryDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  acceptFamilyInvite,
  cancelFamilyInvite,
  cancelPlanUpgradeRequest,
  createPlanUpgradeRequest,
  declineFamilyInvite,
  getFamilyOverview,
  getMySubscription,
  leaveFamily,
  listBillingPlans,
  removeFamilyMember,
  selectSubscriptionPlan,
  sendFamilyInvite,
} from './billingApi';

const DEFAULT_PLANS: readonly SubscriptionPlanSpec[] = [
  SUBSCRIPTION_PLANS[SubscriptionPlan.FREE],
  SUBSCRIPTION_PLANS[SubscriptionPlan.PLUS],
  SUBSCRIPTION_PLANS[SubscriptionPlan.PRO],
  SUBSCRIPTION_PLANS[SubscriptionPlan.FAMILY],
];

function formatKrw(amount: number): string {
  return `₩${amount.toLocaleString('ko-KR')}`;
}

function getPlanGlow(
  plan: SubscriptionPlan,
): 'cyan' | 'purple' | 'emerald' | 'blue' {
  switch (plan) {
    case SubscriptionPlan.PRO:
      return 'cyan';
    case SubscriptionPlan.FAMILY:
      return 'purple';
    case SubscriptionPlan.PLUS:
      return 'emerald';
    case SubscriptionPlan.FREE:
    default:
      return 'blue';
  }
}

export function BillingPlansPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const isDemo = user?.role === UserRole.DEMO;
  const isSuperAdmin = user?.role === UserRole.SUPER_ADMIN;

  const [plans, setPlans] = useState<readonly SubscriptionPlanSpec[]>(DEFAULT_PLANS);
  const [summary, setSummary] = useState<UserSubscriptionSummaryDto | null>(null);
  const [family, setFamily] = useState<FamilyPlanOverviewDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyPlan, setBusyPlan] = useState<SubscriptionPlan | null>(null);
  const [familyIdentifier, setFamilyIdentifier] = useState<string>('');
  const [familyBusy, setFamilyBusy] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Upgrade Request modal (for regular users requesting paid plans)
  const [upgradeModalPlan, setUpgradeModalPlan] =
    useState<SubscriptionPlan | null>(null);
  const [upgradeNote, setUpgradeNote] = useState<string>('');

  // Downgrade confirmation modal (especially when leaving FAMILY)
  const [downgradeConfirmPlan, setDowngradeConfirmPlan] =
    useState<SubscriptionPlan | null>(null);

  const resolveError = useCallback(
    (err: unknown, fallback: string): string => {
      if (isApiError(err) && i18n.exists(err.messageKey)) {
        return t(err.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const [plansData, mySub, familyData] = await Promise.all([
        listBillingPlans().catch(() => [...DEFAULT_PLANS]),
        getMySubscription(),
        getFamilyOverview().catch(() => null),
      ]);
      setPlans(plansData);
      setSummary(mySub);
      setFamily(familyData);
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setLoading(false);
    }
  }, [resolveError, t]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const executeDirectPlanSwitch = async (
    plan: SubscriptionPlan,
  ): Promise<void> => {
    setBusyPlan(plan);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await selectSubscriptionPlan(plan);
      setSummary(updated);
      const updatedFamily = await getFamilyOverview().catch(() => null);
      setFamily(updatedFamily);
      setStatusMessage(
        t('billing.planUpdated', { plan: SUBSCRIPTION_PLANS[plan].name }),
      );
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setBusyPlan(null);
      setDowngradeConfirmPlan(null);
    }
  };

  const handlePlanButtonClick = (plan: SubscriptionPlan): void => {
    if (isDemo || busyPlan !== null) return;
    const currentEffective = summary?.effectivePlan ?? SubscriptionPlan.FREE;
    if (plan === currentEffective) return;

    // Warn before leaving FAMILY (detaches family members)
    if (
      summary?.isFamilyOwner &&
      currentEffective === SubscriptionPlan.FAMILY &&
      plan !== SubscriptionPlan.FAMILY &&
      (summary.familyMembersCount > 1 || isSuperAdmin)
    ) {
      setDowngradeConfirmPlan(plan);
      return;
    }

    // Super Admin or Free downgrade runs directly
    if (isSuperAdmin || plan === SubscriptionPlan.FREE) {
      void executeDirectPlanSwitch(plan);
      return;
    }

    // Regular users submit an Upgrade Request for Super Admin approval
    setUpgradeNote('');
    setUpgradeModalPlan(plan);
  };

  const handleSubmitUpgradeRequest = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!upgradeModalPlan) return;
    setBusyPlan(upgradeModalPlan);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updated = await createPlanUpgradeRequest(
        upgradeModalPlan,
        upgradeNote,
      );
      setSummary(updated);
      setStatusMessage(
        t('billing.upgradeRequestSubmitted', {
          plan: SUBSCRIPTION_PLANS[upgradeModalPlan].name,
        }),
      );
      setUpgradeModalPlan(null);
      setUpgradeNote('');
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setBusyPlan(null);
    }
  };

  const handleCancelPendingRequest = async (requestId: string): Promise<void> => {
    setBusyPlan(SubscriptionPlan.FREE);
    setErrorMessage(null);
    try {
      const updated = await cancelPlanUpgradeRequest(requestId);
      setSummary(updated);
      setStatusMessage(t('billing.upgradeRequestCancelled'));
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setBusyPlan(null);
    }
  };

  const handleSendFamilyInvite = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = familyIdentifier.trim();
    if (!trimmed || familyBusy) return;
    setFamilyBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updatedFamily = await sendFamilyInvite(trimmed);
      setFamily(updatedFamily);
      setFamilyIdentifier('');
      setStatusMessage(t('billing.familyInviteSent'));
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setFamilyBusy(false);
    }
  };

  const handleAcceptInvite = async (inviteId: string): Promise<void> => {
    setFamilyBusy(true);
    setErrorMessage(null);
    try {
      const updatedFamily = await acceptFamilyInvite(inviteId);
      setFamily(updatedFamily);
      const updatedSub = await getMySubscription().catch(() => summary);
      if (updatedSub) setSummary(updatedSub);
      setStatusMessage(t('billing.familyInviteAccepted'));
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setFamilyBusy(false);
    }
  };

  const handleDeclineInvite = async (inviteId: string): Promise<void> => {
    setFamilyBusy(true);
    setErrorMessage(null);
    try {
      const updatedFamily = await declineFamilyInvite(inviteId);
      setFamily(updatedFamily);
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setFamilyBusy(false);
    }
  };

  const handleCancelSentInvite = async (inviteId: string): Promise<void> => {
    setFamilyBusy(true);
    setErrorMessage(null);
    try {
      const updatedFamily = await cancelFamilyInvite(inviteId);
      setFamily(updatedFamily);
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setFamilyBusy(false);
    }
  };

  const handleLeaveFamily = async (): Promise<void> => {
    setFamilyBusy(true);
    setErrorMessage(null);
    try {
      const updatedFamily = await leaveFamily();
      setFamily(updatedFamily);
      const updatedSub = await getMySubscription().catch(() => summary);
      if (updatedSub) setSummary(updatedSub);
      setStatusMessage(t('billing.familyLeft'));
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setFamilyBusy(false);
    }
  };

  const handleRemoveFamilyMember = async (memberId: string): Promise<void> => {
    if (familyBusy) return;
    setFamilyBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updatedFamily = await removeFamilyMember(memberId);
      setFamily(updatedFamily);
      const updatedSub = await getMySubscription().catch(() => summary);
      if (updatedSub) setSummary(updatedSub);
      setStatusMessage(t('billing.familyMemberRemoved'));
    } catch (err) {
      setErrorMessage(resolveError(err, t('common.errorGeneric')));
    } finally {
      setFamilyBusy(false);
    }
  };

  const getPlanFeaturesList = (plan: SubscriptionPlan): readonly string[] => {
    switch (plan) {
      case SubscriptionPlan.FREE:
        return [
          t('billing.features.users1'),
          t('billing.features.devices2'),
          t('billing.features.basicFileManagement'),
          t('billing.features.basicFileTransfer'),
          t('billing.features.basicSharing'),
          t('billing.features.standardSupport'),
        ];
      case SubscriptionPlan.PLUS:
        return [
          t('billing.features.users1'),
          t('billing.features.devices4'),
          t('billing.features.autoFolderSync'),
          t('billing.features.fileVersionHistory'),
          t('billing.features.advancedSharing'),
          t('billing.features.higherTransferPriority'),
        ];
      case SubscriptionPlan.PRO:
        return [
          t('billing.features.users1'),
          t('billing.features.devices10'),
          t('billing.features.advancedSync'),
          t('billing.features.autoStoragePlacement'),
          t('billing.features.advancedVersioningConflict'),
          t('billing.features.prioritySupport'),
        ];
      case SubscriptionPlan.FAMILY:
        return [
          t('billing.features.usersUpTo5'),
          t('billing.features.devices4PerUser'),
          t('billing.features.devices20Total'),
          t('billing.features.familySharedSpace'),
          t('billing.features.separatePrivateAccounts'),
          t('billing.features.familyAdminPanel'),
        ];
    }
  };

  const effectivePlan = summary?.effectivePlan ?? SubscriptionPlan.FREE;
  const maxDevices = summary?.planSpec.maxDevicesPerUser ?? 2;
  const usedDevices = summary?.activeDevicesCount ?? 0;
  const devicePercent = Math.min(
    100,
    maxDevices > 0 ? Math.round((usedDevices / maxDevices) * 100) : 0,
  );
  const pendingReq = summary?.pendingUpgradeRequest ?? null;

  const comparisonRows: ReadonlyArray<{
    readonly label: string;
    readonly values: readonly (boolean | string)[];
  }> = [
    {
      label: t('billing.compare.users'),
      values: ['1', '1', '1', '5'],
    },
    {
      label: t('billing.compare.devices'),
      values: ['2', '4', '10', '4 / 20'],
    },
    {
      label: t('billing.features.autoFolderSync'),
      values: [false, true, true, true],
    },
    {
      label: t('billing.features.fileVersionHistory'),
      values: [false, true, true, true],
    },
    {
      label: t('billing.features.advancedSharing'),
      values: [false, true, true, true],
    },
    {
      label: t('billing.features.autoStoragePlacement'),
      values: [false, false, true, true],
    },
    {
      label: t('billing.features.advancedVersioningConflict'),
      values: [false, false, true, true],
    },
    {
      label: t('billing.features.familySharedSpace'),
      values: [false, false, false, true],
    },
    {
      label: t('billing.features.familyAdminPanel'),
      values: [false, false, false, true],
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Current Plan Summary */}
      <AmbientGlowCard glow={getPlanGlow(effectivePlan)} padding="lg">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
              <Crown
                size={22}
                className="text-[var(--fmkal-cyber-electric)]"
                aria-hidden="true"
              />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-[var(--fmkal-text-primary)]">
                {t('billing.title')}
              </h2>
              <p className="text-xs text-[var(--fmkal-text-secondary)]">
                {t('billing.subtitle')}
              </p>
            </div>
          </div>

          {summary && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="rounded-xl px-3.5 py-2 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass-strong)]">
                <div className="text-[11px] text-[var(--fmkal-text-muted)]">
                  {t('billing.currentPlan')}
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                    {summary.planSpec.name}
                  </span>
                  <span className="text-xs text-[var(--fmkal-cyber-electric)] font-medium">
                    {formatKrw(summary.planSpec.monthlyPriceKrw)} /{' '}
                    {t('billing.perMonth')}
                  </span>
                  {summary.isUnlimitedAdmin && (
                    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                      <Shield size={10} />
                      {t('billing.superAdminUnlimited')}
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-xl px-3.5 py-2 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass-strong)] min-w-[170px]">
                <div className="flex items-center justify-between text-[11px] text-[var(--fmkal-text-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Laptop size={12} />
                    {t('billing.deviceUsage')}
                  </span>
                  <span className="font-semibold text-[var(--fmkal-text-primary)]">
                    {usedDevices} / {summary.isUnlimitedAdmin ? '∞' : maxDevices}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full rounded-full bg-[var(--fmkal-surface-input)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: summary.isUnlimitedAdmin
                        ? '18%'
                        : `${devicePercent}%`,
                      background:
                        !summary.isUnlimitedAdmin && devicePercent >= 100
                          ? 'var(--fmkal-accent-danger)'
                          : 'var(--fmkal-cyber-electric)',
                    }}
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Pending Upgrade Request Banner */}
        {pendingReq && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 border border-[var(--fmkal-cyber-electric)]/50 bg-[var(--fmkal-accent-electric-soft)] text-xs">
            <div className="flex items-center gap-2 text-[var(--fmkal-text-primary)]">
              <Clock size={15} className="text-[var(--fmkal-cyber-electric)]" />
              <span>
                {t('billing.pendingUpgradeBanner', {
                  plan: SUBSCRIPTION_PLANS[pendingReq.requestedPlan].name,
                })}
              </span>
            </div>
            <GlassButton
              type="button"
              size="sm"
              variant="glass"
              disabled={busyPlan !== null}
              leftIcon={<X size={13} />}
              onClick={() => void handleCancelPendingRequest(pendingReq.id)}
            >
              {t('common.cancel')}
            </GlassButton>
          </div>
        )}

        {summary?.familyOwnerUsername && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-xs border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)]">
            <span>
              {t('billing.inheritedFamilyNote', {
                owner: summary.familyOwnerUsername,
              })}
            </span>
            <GlassButton
              type="button"
              size="sm"
              variant="danger"
              disabled={familyBusy}
              leftIcon={<LogOut size={13} />}
              onClick={() => void handleLeaveFamily()}
            >
              {t('billing.leaveFamily')}
            </GlassButton>
          </div>
        )}
      </AmbientGlowCard>

      {/* Incoming Family Invites Banner */}
      {family && family.incomingInvites.length > 0 && (
        <AmbientGlowCard glow="purple" padding="md">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--fmkal-text-primary)]">
              <Mail size={16} className="text-[var(--fmkal-glow-purple)]" />
              <span>{t('billing.incomingInvitesTitle')}</span>
            </div>
            {family.incomingInvites.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
              >
                <div className="text-xs text-[var(--fmkal-text-secondary)]">
                  <span className="font-semibold text-[var(--fmkal-text-primary)]">
                    {inv.ownerDisplayName} (@{inv.ownerUsername})
                  </span>{' '}
                  {t('billing.incomingInviteText')}
                </div>
                <div className="flex items-center gap-2">
                  <GlassButton
                    type="button"
                    size="sm"
                    variant="emerald"
                    disabled={familyBusy}
                    onClick={() => void handleAcceptInvite(inv.id)}
                  >
                    {t('billing.acceptInvite')}
                  </GlassButton>
                  <GlassButton
                    type="button"
                    size="sm"
                    variant="glass"
                    disabled={familyBusy}
                    onClick={() => void handleDeclineInvite(inv.id)}
                  >
                    {t('billing.declineInvite')}
                  </GlassButton>
                </div>
              </div>
            ))}
          </div>
        </AmbientGlowCard>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-2xl px-4 py-3 text-sm border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-text-primary)]"
        >
          {errorMessage}
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="rounded-2xl px-4 py-3 text-sm border border-[var(--fmkal-accent-emerald)] bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-text-primary)] flex items-center gap-2"
        >
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* 4-Column Monthly Subscription Cards */}
      {loading ? (
        <div className="flex items-center justify-center py-12 text-[var(--fmkal-text-muted)]">
          <Loader2 size={24} className="animate-spin" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
          {plans.map((plan) => {
            const isCurrent = effectivePlan === plan.id;
            const isPending = pendingReq?.requestedPlan === plan.id;
            const isRecommended = plan.recommended;
            const featureList = getPlanFeaturesList(plan.id);

            return (
              <AmbientGlowCard
                key={plan.id}
                glow={getPlanGlow(plan.id)}
                glowIntensity={isRecommended || isCurrent ? 'strong' : 'subtle'}
                padding="lg"
                className={`flex flex-col justify-between relative ${
                  isRecommended
                    ? 'ring-1 ring-[var(--fmkal-cyber-electric)]'
                    : ''
                }`}
              >
                <div className="flex flex-col gap-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-lg font-bold text-[var(--fmkal-text-primary)]">
                        {plan.name}
                      </h3>
                      {plan.id === SubscriptionPlan.FREE && (
                        <span className="text-xs text-[var(--fmkal-text-muted)]">
                          {t('billing.freeBadge')}
                        </span>
                      )}
                    </div>

                    {isRecommended && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-cyber-electric)] border border-[var(--fmkal-cyber-electric)]/50">
                        <Sparkles size={12} aria-hidden="true" />
                        {t('billing.recommendedBadge')}
                      </span>
                    )}

                    {!isRecommended && isCurrent && (
                      <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] border border-[var(--fmkal-accent-emerald)]/40">
                        <CheckCircle2 size={12} aria-hidden="true" />
                        {t('billing.activeBadge')}
                      </span>
                    )}
                  </div>

                  <div className="flex items-baseline gap-1.5 pb-3 border-b border-[var(--fmkal-border-glass)]">
                    <span className="text-3xl font-bold tracking-tight text-[var(--fmkal-text-primary)]">
                      {formatKrw(plan.monthlyPriceKrw)}
                    </span>
                    <span className="text-xs text-[var(--fmkal-text-muted)]">
                      / {t('billing.perMonth')}
                    </span>
                  </div>

                  <ul className="flex flex-col gap-2.5 text-xs text-[var(--fmkal-text-secondary)]">
                    {featureList.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        <Check
                          size={14}
                          className="shrink-0 mt-0.5 text-[var(--fmkal-accent-emerald)]"
                          aria-hidden="true"
                        />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="pt-5 mt-4">
                  <GlassButton
                    type="button"
                    variant={
                      isCurrent || isPending
                        ? 'glass'
                        : isRecommended
                          ? 'primary'
                          : 'emerald'
                    }
                    className="w-full justify-center"
                    disabled={isCurrent || isPending || isDemo || busyPlan !== null}
                    loading={busyPlan === plan.id}
                    leftIcon={
                      isCurrent ? (
                        <CheckCircle2 size={15} />
                      ) : isPending ? (
                        <Clock size={15} />
                      ) : (
                        <Zap size={15} />
                      )
                    }
                    onClick={() => handlePlanButtonClick(plan.id)}
                  >
                    {isCurrent
                      ? t('billing.currentPlanButton')
                      : isPending
                        ? t('billing.requestPendingButton')
                        : !isSuperAdmin && plan.id !== SubscriptionPlan.FREE
                          ? t('billing.requestUpgradeButton')
                          : t('billing.selectPlanButton')}
                  </GlassButton>
                </div>
              </AmbientGlowCard>
            );
          })}
        </div>
      )}

      {/* Side-by-Side Feature Comparison Matrix */}
      <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="lg">
        <h3 className="text-base font-semibold text-[var(--fmkal-text-primary)] mb-3">
          {t('billing.compare.title')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--fmkal-surface-divider)] text-[var(--fmkal-text-muted)]">
                <th className="py-2.5 pr-4 font-medium">
                  {t('billing.compare.feature')}
                </th>
                <th className="py-2.5 px-3 text-center font-semibold">Free</th>
                <th className="py-2.5 px-3 text-center font-semibold">Plus</th>
                <th className="py-2.5 px-3 text-center font-semibold text-[var(--fmkal-cyber-electric)]">
                  Pro ★
                </th>
                <th className="py-2.5 px-3 text-center font-semibold">
                  Family
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
              {comparisonRows.map((row) => (
                <tr key={row.label}>
                  <td className="py-2.5 pr-4 text-[var(--fmkal-text-secondary)]">
                    {row.label}
                  </td>
                  {row.values.map((val, idx) => (
                    <td key={idx} className="py-2.5 px-3 text-center">
                      {typeof val === 'boolean' ? (
                        val ? (
                          <Check
                            size={14}
                            className="inline text-[var(--fmkal-accent-emerald)]"
                          />
                        ) : (
                          <Minus
                            size={14}
                            className="inline text-[var(--fmkal-text-muted)] opacity-50"
                          />
                        )
                      ) : (
                        <span className="font-semibold text-[var(--fmkal-text-primary)]">
                          {val}
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </AmbientGlowCard>

      {/* Family Admin Panel (shown when user has Family plan or is Super Admin) */}
      {family?.isEligible && (
        <AmbientGlowCard glow="purple" padding="lg">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
                <Users
                  size={18}
                  className="text-[var(--fmkal-glow-purple)]"
                  aria-hidden="true"
                />
              </div>
              <div>
                <h3 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                  {t('billing.familyPanelTitle')}
                </h3>
                <p className="text-xs text-[var(--fmkal-text-secondary)]">
                  {t('billing.familyPanelSubtitle')}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-xl px-3 py-1.5 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]">
                {t('billing.familyMembersCount', {
                  used: family.members.length,
                  max: family.maxUsers,
                })}
              </span>
              <span className="rounded-xl px-3 py-1.5 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]">
                {t('billing.familyDevicesCount', {
                  used: family.totalDevicesUsed,
                  max: family.maxTotalDevices,
                })}
              </span>
            </div>
          </div>

          {/* Real Family Shared Space Card */}
          {family.familySharedGroupName && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 mb-4 border border-[var(--fmkal-glow-purple)]/40 bg-[var(--fmkal-surface-glass-strong)]">
              <div className="flex items-center gap-2.5 text-xs">
                <FolderHeart
                  size={16}
                  className="text-[var(--fmkal-glow-purple)]"
                />
                <div>
                  <div className="font-semibold text-[var(--fmkal-text-primary)]">
                    {t('billing.features.familySharedSpace')}:{' '}
                    {family.familySharedGroupName}
                  </div>
                  <div className="text-[var(--fmkal-text-muted)]">
                    {t('billing.familySharedSpaceDesc')}
                  </div>
                </div>
              </div>
              <GlassButton
                type="button"
                size="sm"
                variant="glass"
                onClick={() => {
                  window.location.hash = '#/cloud/sharing';
                }}
              >
                {t('billing.openSharedSpace')}
              </GlassButton>
            </div>
          )}

          {family.isOwner &&
            family.members.length + family.pendingSentInvites.length <
              family.maxUsers && (
              <form
                onSubmit={(e) => void handleSendFamilyInvite(e)}
                className="flex flex-wrap items-end gap-3 mb-4"
              >
                <div className="flex-1 min-w-[220px]">
                  <GlassInput
                    label={t('billing.inviteFamilyMemberLabel')}
                    placeholder={t('billing.addFamilyMemberPlaceholder')}
                    value={familyIdentifier}
                    onChange={(e) => setFamilyIdentifier(e.target.value)}
                    disabled={familyBusy}
                  />
                </div>
                <GlassButton
                  type="submit"
                  variant="primary"
                  loading={familyBusy}
                  disabled={!familyIdentifier.trim() || familyBusy}
                  leftIcon={<UserPlus size={15} />}
                >
                  {t('billing.sendInviteButton')}
                </GlassButton>
              </form>
            )}

          {/* Pending Sent Invites */}
          {family.isOwner && family.pendingSentInvites.length > 0 && (
            <div className="mb-4 flex flex-col gap-2">
              <div className="text-xs font-medium text-[var(--fmkal-text-muted)]">
                {t('billing.pendingInvitesLabel')}
              </div>
              {family.pendingSentInvites.map((inv) => (
                <div
                  key={inv.id}
                  className="flex items-center justify-between gap-2 rounded-xl px-3.5 py-2 border border-dashed border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-xs"
                >
                  <span className="text-[var(--fmkal-text-secondary)]">
                    @{inv.inviteeUsername} • {t('billing.invitePendingStatus')}
                  </span>
                  <button
                    type="button"
                    disabled={familyBusy}
                    onClick={() => void handleCancelSentInvite(inv.id)}
                    className="text-[var(--fmkal-accent-danger)] hover:underline cursor-pointer"
                  >
                    {t('common.cancel')}
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {family.members.map((member) => (
              <div
                key={member.id}
                className="flex items-center justify-between gap-3 rounded-xl px-4 py-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                      {member.displayName}
                    </span>
                    {member.isOwner && (
                      <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-cyber-electric)]">
                        {t('billing.familyOwnerBadge')}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-[var(--fmkal-text-muted)] truncate">
                    @{member.username} • {member.email}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-medium px-2.5 py-1 rounded-lg bg-[var(--fmkal-surface-glass-strong)] text-[var(--fmkal-text-secondary)]">
                    {member.activeDevicesCount} / {member.maxDevicesPerUser}{' '}
                    {t('billing.devicesShort')}
                  </span>

                  {family.isOwner && !member.isOwner && (
                    <button
                      type="button"
                      disabled={familyBusy}
                      onClick={() => void handleRemoveFamilyMember(member.id)}
                      title={t('billing.removeFamilyMember')}
                      aria-label={t('billing.removeFamilyMember')}
                      className="p-1.5 rounded-lg text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </AmbientGlowCard>
      )}

      {/* Upgrade Request Modal (Regular Users -> Super Admin Approval) */}
      <CyberGlassModal
        open={upgradeModalPlan !== null}
        onClose={() => setUpgradeModalPlan(null)}
        title={t('billing.upgradeModalTitle')}
        subtitle={
          upgradeModalPlan
            ? t('billing.upgradeModalSubtitle', {
                plan: SUBSCRIPTION_PLANS[upgradeModalPlan].name,
                price: formatKrw(
                  SUBSCRIPTION_PLANS[upgradeModalPlan].monthlyPriceKrw,
                ),
              })
            : undefined
        }
        headerIcon={<Crown size={18} />}
      >
        <form
          onSubmit={(e) => void handleSubmitUpgradeRequest(e)}
          className="flex flex-col gap-4"
        >
          <p className="text-xs text-[var(--fmkal-text-secondary)]">
            {t('billing.upgradeModalInfo')}
          </p>
          <GlassInput
            label={t('billing.upgradeNoteLabel')}
            placeholder={t('billing.upgradeNotePlaceholder')}
            value={upgradeNote}
            onChange={(e) => setUpgradeNote(e.target.value)}
            maxLength={300}
          />
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton
              type="button"
              variant="glass"
              onClick={() => setUpgradeModalPlan(null)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              loading={busyPlan !== null}
            >
              {t('billing.submitUpgradeRequest')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Downgrade Confirmation Modal (Leaving Family Plan) */}
      <CyberGlassModal
        open={downgradeConfirmPlan !== null}
        onClose={() => setDowngradeConfirmPlan(null)}
        title={t('billing.downgradeModalTitle')}
        headerIcon={<AlertTriangle size={18} />}
      >
        <div className="flex flex-col gap-4">
          <p className="text-xs text-[var(--fmkal-text-secondary)]">
            {t('billing.downgradeModalWarning')}
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <GlassButton
              type="button"
              variant="glass"
              onClick={() => setDowngradeConfirmPlan(null)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="button"
              variant="danger"
              loading={busyPlan !== null}
              onClick={() => {
                if (downgradeConfirmPlan) {
                  void executeDirectPlanSwitch(downgradeConfirmPlan);
                }
              }}
            >
              {t('common.confirm')}
            </GlassButton>
          </div>
        </div>
      </CyberGlassModal>
    </div>
  );
}
