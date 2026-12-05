import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Check,
  CheckCircle2,
  Crown,
  Laptop,
  Loader2,
  Shield,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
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
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  addFamilyMember,
  getFamilyOverview,
  getMySubscription,
  listBillingPlans,
  removeFamilyMember,
  selectSubscriptionPlan,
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

  const [plans, setPlans] = useState<readonly SubscriptionPlanSpec[]>(DEFAULT_PLANS);
  const [summary, setSummary] = useState<UserSubscriptionSummaryDto | null>(null);
  const [family, setFamily] = useState<FamilyPlanOverviewDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyPlan, setBusyPlan] = useState<SubscriptionPlan | null>(null);
  const [familyIdentifier, setFamilyIdentifier] = useState<string>('');
  const [familyBusy, setFamilyBusy] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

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

  const handleSelectPlan = async (plan: SubscriptionPlan): Promise<void> => {
    if (isDemo || busyPlan !== null) return;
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
    }
  };

  const handleAddFamilyMember = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = familyIdentifier.trim();
    if (!trimmed || familyBusy) return;
    setFamilyBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const updatedFamily = await addFamilyMember(trimmed);
      setFamily(updatedFamily);
      setFamilyIdentifier('');
      const updatedSub = await getMySubscription().catch(() => summary);
      if (updatedSub) setSummary(updatedSub);
      setStatusMessage(t('billing.familyMemberAdded'));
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
                    {formatKrw(summary.planSpec.monthlyPriceKrw)} / {t('billing.perMonth')}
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

        {summary?.familyOwnerUsername && (
          <div className="mt-4 rounded-xl px-3.5 py-2.5 text-xs border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)]">
            {t('billing.inheritedFamilyNote', {
              owner: summary.familyOwnerUsername,
            })}
          </div>
        )}
      </AmbientGlowCard>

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
                  {/* Top Row: Name & Badge */}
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

                  {/* Price */}
                  <div className="flex items-baseline gap-1.5 pb-3 border-b border-[var(--fmkal-border-glass)]">
                    <span className="text-3xl font-bold tracking-tight text-[var(--fmkal-text-primary)]">
                      {formatKrw(plan.monthlyPriceKrw)}
                    </span>
                    <span className="text-xs text-[var(--fmkal-text-muted)]">
                      / {t('billing.perMonth')}
                    </span>
                  </div>

                  {/* Features List */}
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

                {/* Action Button */}
                <div className="pt-5 mt-4">
                  <GlassButton
                    type="button"
                    variant={
                      isCurrent
                        ? 'glass'
                        : isRecommended
                          ? 'primary'
                          : 'emerald'
                    }
                    className="w-full justify-center"
                    disabled={isCurrent || isDemo || busyPlan !== null}
                    loading={busyPlan === plan.id}
                    leftIcon={
                      isCurrent ? (
                        <CheckCircle2 size={15} />
                      ) : (
                        <Zap size={15} />
                      )
                    }
                    onClick={() => void handleSelectPlan(plan.id)}
                  >
                    {isCurrent
                      ? t('billing.currentPlanButton')
                      : t('billing.selectPlanButton')}
                  </GlassButton>
                </div>
              </AmbientGlowCard>
            );
          })}
        </div>
      )}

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

            <div className="flex items-center gap-3 text-xs">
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

          {family.isOwner && family.members.length < family.maxUsers && (
            <form
              onSubmit={(e) => void handleAddFamilyMember(e)}
              className="flex flex-wrap items-end gap-3 mb-4"
            >
              <div className="flex-1 min-w-[220px]">
                <GlassInput
                  label={t('billing.addFamilyMemberLabel')}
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
                {t('billing.addFamilyMemberButton')}
              </GlassButton>
            </form>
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
    </div>
  );
}
