import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  HardDrive,
  Laptop,
  Loader2,
  Lock,
  Mail,
  MemoryStick,
  Play,
  RefreshCw,
  Save,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import type {
  BackupJobLogDto,
  CleanupRunResponse,
  RetentionPolicyDto,
  SystemMetricsDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import type { CyberGlassModalState } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  getRetentionPolicy,
  getSystemMetrics,
  listBackups,
  runBackupNow,
  runCleanupNow,
  sendTestEmail,
  updateRetentionPolicy,
} from './systemApi';

type SystemTab = 'monitor' | 'backups' | 'retention';

function formatBytes(sizeBytes: string | number | null): string {
  if (sizeBytes === null) {
    return '—';
  }
  const value = typeof sizeBytes === 'string' ? Number(sizeBytes) : sizeBytes;
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const exponent = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  );
  const scaled = value / 1024 ** exponent;
  return `${scaled >= 100 || exponent === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[exponent]}`;
}

function formatUptime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const days = Math.floor(safe / 86400);
  const hours = Math.floor((safe % 86400) / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (days > 0) {
    return `${days}d ${hours}h ${mins}m`;
  }
  if (hours > 0) {
    return `${hours}h ${mins}m`;
  }
  return `${mins}m`;
}

export function SystemMonitorPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();

  const isSuperAdmin = user?.role === UserRole.SUPER_ADMIN;
  const isAdmin = isSuperAdmin || user?.role === UserRole.ADMIN;

  const [activeTab, setActiveTab] = useState<SystemTab>('monitor');
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshingMetrics, setRefreshingMetrics] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Data state
  const [metrics, setMetrics] = useState<SystemMetricsDto | null>(null);
  const [backups, setBackups] = useState<readonly BackupJobLogDto[]>([]);
  const [policy, setPolicy] = useState<RetentionPolicyDto | null>(null);

  // Backups & Cleanup action state
  const [runningBackup, setRunningBackup] = useState<boolean>(false);
  const [savingPolicy, setSavingPolicy] = useState<boolean>(false);
  const [runningCleanup, setRunningCleanup] = useState<boolean>(false);
  const [cleanupResult, setCleanupResult] =
    useState<CleanupRunResponse | null>(null);

  // Retention form fields
  const [trashDays, setTrashDays] = useState<string>('30');
  const [maxVersions, setMaxVersions] = useState<string>('10');
  const [backupEnabled, setBackupEnabled] = useState<boolean>(false);
  const [backupIntervalHours, setBackupIntervalHours] = useState<string>('24');
  const [backupSubdir, setBackupSubdir] = useState<string>('backups');

  // Super Admin SMTP Test state
  const [testEmailTo, setTestEmailTo] = useState<string>('');
  const [sendingEmail, setSendingEmail] = useState<boolean>(false);
  const [emailSentSuccess, setEmailSentSuccess] = useState<boolean>(false);

  // Cyber-Glass Approval Modal (for regular ADMINs)
  const [approvalOpen, setApprovalOpen] = useState<boolean>(false);
  const [approvalPin, setApprovalPin] = useState<string>('');
  const [approvalState, setApprovalState] =
    useState<CyberGlassModalState>('default');
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const pendingActionRef = useRef<((pin?: string) => Promise<void>) | null>(
    null,
  );

  const resolveError = useCallback(
    (error: unknown): string => {
      const fallback = t('common.errorGeneric');
      if (isApiError(error) && i18n.exists(error.messageKey)) {
        return t(error.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const formatDateTime = useCallback(
    (isoString: string | null): string => {
      if (!isoString) {
        return '—';
      }
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return isoString;
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
    },
    [i18n.language],
  );

  const refreshMetricsOnly = useCallback(
    async (silent = false): Promise<void> => {
      if (!isAdmin) {
        return;
      }
      if (!silent) {
        setRefreshingMetrics(true);
      }
      try {
        const m = await getSystemMetrics();
        setMetrics(m);
      } catch (error: unknown) {
        if (!silent) {
          setBannerError(resolveError(error));
        }
      } finally {
        if (!silent) {
          setRefreshingMetrics(false);
        }
      }
    },
    [isAdmin, resolveError],
  );

  const loadAll = useCallback(async (): Promise<void> => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setBannerError(null);
    try {
      const [m, b, p] = await Promise.all([
        getSystemMetrics(),
        listBackups(),
        getRetentionPolicy(),
      ]);
      setMetrics(m);
      setBackups(b);
      setPolicy(p);
      setTrashDays(String(p.trashRetentionDays));
      setMaxVersions(String(p.maxFileVersions));
      setBackupEnabled(p.backupEnabled);
      setBackupIntervalHours(String(p.backupIntervalHours));
      setBackupSubdir(p.backupTargetSubdir);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, resolveError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 10-second live metrics refresh on monitor tab
  useEffect(() => {
    if (!isAdmin || activeTab !== 'monitor') {
      return;
    }
    const timer = window.setInterval(() => {
      void refreshMetricsOnly(true);
    }, 10000);
    return () => {
      window.clearInterval(timer);
    };
  }, [activeTab, isAdmin, refreshMetricsOnly]);

  // --- Super Admin Approval Wrapper ---
  const runAdminMutation = useCallback(
    (action: (pin?: string) => Promise<void>): void => {
      setBannerError(null);
      if (isSuperAdmin) {
        void action(undefined).catch((err: unknown) => {
          setBannerError(resolveError(err));
        });
        return;
      }
      pendingActionRef.current = action;
      setApprovalPin('');
      setApprovalError(null);
      setApprovalState('default');
      setApprovalOpen(true);
    },
    [isSuperAdmin, resolveError],
  );

  const closeApprovalModal = (): void => {
    if (approvalState === 'verifying') {
      return;
    }
    setApprovalOpen(false);
    setApprovalPin('');
    setApprovalError(null);
    setApprovalState('default');
    pendingActionRef.current = null;
  };

  const handleSubmitApprovalPin = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmedPin = approvalPin.trim();
    const action = pendingActionRef.current;
    if (!trimmedPin || !action) {
      return;
    }
    setApprovalState('verifying');
    setApprovalError(null);
    try {
      await action(trimmedPin);
      setApprovalState('verified');
      window.setTimeout(() => {
        setApprovalOpen(false);
        setApprovalPin('');
        setApprovalState('default');
        pendingActionRef.current = null;
      }, 450);
    } catch (error: unknown) {
      setApprovalState('error');
      setApprovalError(resolveError(error));
    }
  };

  // --- Actions ---
  const handleRunBackup = (): void => {
    runAdminMutation(async (pin) => {
      setRunningBackup(true);
      try {
        await runBackupNow(pin);
        const updated = await listBackups();
        setBackups(updated);
      } finally {
        setRunningBackup(false);
      }
    });
  };

  const handleSaveRetention = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    runAdminMutation(async (pin) => {
      setSavingPolicy(true);
      try {
        const updated = await updateRetentionPolicy(
          {
            trashRetentionDays: Math.max(1, Number(trashDays) || 30),
            maxFileVersions: Math.max(1, Number(maxVersions) || 10),
            backupEnabled,
            backupIntervalHours: Math.max(1, Number(backupIntervalHours) || 24),
            backupTargetSubdir: backupSubdir.trim() || 'backups',
          },
          pin,
        );
        setPolicy(updated);
      } finally {
        setSavingPolicy(false);
      }
    });
  };

  const handleRunCleanup = (): void => {
    runAdminMutation(async (pin) => {
      setRunningCleanup(true);
      setCleanupResult(null);
      try {
        const res = await runCleanupNow(pin);
        setCleanupResult(res);
        const p = await getRetentionPolicy();
        setPolicy(p);
      } finally {
        setRunningCleanup(false);
      }
    });
  };

  const handleSendTestEmail = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!isSuperAdmin || !testEmailTo.trim()) {
      return;
    }
    setSendingEmail(true);
    setEmailSentSuccess(false);
    setBannerError(null);
    try {
      await sendTestEmail(testEmailTo.trim());
      setEmailSentSuccess(true);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setSendingEmail(false);
    }
  };

  if (!isAdmin) {
    return (
      <AmbientGlowCard glow="crimson" padding="lg">
        <div className="flex items-center gap-3 text-sm text-[var(--fmkal-accent-danger)]">
          <Lock size={18} aria-hidden="true" />
          <span>{t('errors.forbidden')}</span>
        </div>
      </AmbientGlowCard>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Server
              size={20}
              className="text-[var(--fmkal-glow-cyan)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('system.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('system.subtitle')}
            </p>
          </div>
        </div>

        {activeTab === 'monitor' && (
          <GlassButton
            variant="glass"
            size="sm"
            loading={refreshingMetrics}
            onClick={() => void refreshMetricsOnly(false)}
            leftIcon={<RefreshCw size={14} />}
          >
            {t('system.refreshMetrics')}
          </GlassButton>
        )}

        {activeTab === 'backups' && (
          <GlassButton
            variant="primary"
            size="sm"
            loading={runningBackup}
            onClick={handleRunBackup}
            leftIcon={<Play size={14} />}
          >
            {runningBackup
              ? t('system.runningBackup')
              : t('system.runBackupNow')}
          </GlassButton>
        )}
      </section>

      {/* 3 Glassy Tabs */}
      <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="sm">
        <div
          role="tablist"
          aria-label={t('system.title')}
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'monitor'}
            onClick={() => setActiveTab('monitor')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'monitor'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            <Activity size={14} aria-hidden="true" />
            {t('system.monitorTab')}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'backups'}
            onClick={() => setActiveTab('backups')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'backups'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            <Database size={14} aria-hidden="true" />
            {t('system.backupsTab')} ({backups.length})
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'retention'}
            onClick={() => setActiveTab('retention')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'retention'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            <Sparkles size={14} aria-hidden="true" />
            {t('system.retentionTab')}
          </button>
        </div>
      </AmbientGlowCard>

      {/* Error Banner */}
      {bannerError && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <AlertTriangle
            size={16}
            className="text-[var(--fmkal-accent-danger)] shrink-0"
            aria-hidden="true"
          />
          <span>{bannerError}</span>
        </div>
      )}

      {loading ? (
        <AmbientGlowCard glow="cyan" padding="lg">
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : activeTab === 'monitor' && metrics ? (
        /* TAB 1: LIVE SYSTEM MONITOR */
        <div className="flex flex-col gap-5">
          {/* Metric Cards Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* CPU */}
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
              <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span>{t('system.cpuLabel')}</span>
                <Cpu
                  size={16}
                  className="text-[var(--fmkal-glow-cyan)]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 text-2xl font-semibold text-[var(--fmkal-text-primary)]">
                {metrics.cpuLoadAvg[0].toFixed(2)}
              </p>
              <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                {metrics.cpuCores} cores · {metrics.cpuLoadAvg[1].toFixed(2)} /{' '}
                {metrics.cpuLoadAvg[2].toFixed(2)}
              </p>
            </AmbientGlowCard>

            {/* RAM */}
            <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
              <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span>{t('system.ramLabel')}</span>
                <MemoryStick
                  size={16}
                  className="text-[var(--fmkal-glow-purple)]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 text-2xl font-semibold text-[var(--fmkal-text-primary)]">
                {metrics.memoryUsagePercent}%
              </p>
              <div className="mt-2 w-full h-1.5 rounded-full bg-[var(--fmkal-surface-input)] overflow-hidden">
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.min(100, metrics.memoryUsagePercent)}%`,
                    backgroundColor: 'var(--fmkal-glow-purple)',
                  }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--fmkal-text-secondary)]">
                {formatBytes(metrics.memoryUsedBytes)} /{' '}
                {formatBytes(metrics.memoryTotalBytes)}
              </p>
            </AmbientGlowCard>

            {/* GPU / VRAM */}
            <AmbientGlowCard
              glow={metrics.gpu.available ? 'emerald' : 'amber'}
              glowIntensity="subtle"
              padding="md"
            >
              <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span>{t('system.gpuLabel')}</span>
                <Sparkles
                  size={16}
                  className="text-[var(--fmkal-glow-emerald)]"
                  aria-hidden="true"
                />
              </div>
              {metrics.gpu.available ? (
                <>
                  <p className="mt-2 text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                    {metrics.gpu.name}
                  </p>
                  <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                    VRAM: {metrics.gpu.vramUsedMb ?? 0} /{' '}
                    {metrics.gpu.vramTotalMb ?? 0} MB (
                    {metrics.gpu.utilizationPercent ?? 0}%)
                  </p>
                </>
              ) : (
                <p className="mt-2 text-xs text-[var(--fmkal-text-secondary)]">
                  {t('system.gpuUnavailable')}
                </p>
              )}
            </AmbientGlowCard>

            {/* Uptime */}
            <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
              <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span>{t('system.uptimeLabel')}</span>
                <Clock
                  size={16}
                  className="text-[var(--fmkal-glow-blue)]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 text-2xl font-semibold text-[var(--fmkal-text-primary)]">
                {formatUptime(metrics.uptimeSeconds)}
              </p>
              <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)] truncate">
                {metrics.hostname} · {metrics.platform}
              </p>
            </AmbientGlowCard>
          </div>

          {/* Services Status */}
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="md">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] mb-3">
              {t('system.servicesLabel')}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  { name: 'PostgreSQL', up: metrics.services.database },
                  { name: 'Redis', up: metrics.services.redis },
                  { name: 'ClamAV', up: metrics.services.clamav },
                  { name: 'OnlyOffice', up: metrics.services.onlyoffice },
                ] as const
              ).map((svc) => (
                <div
                  key={svc.name}
                  className="flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-xs"
                >
                  <span className="font-medium text-[var(--fmkal-text-primary)]">
                    {svc.name}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      svc.up
                        ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                        : 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                    }`}
                  >
                    {svc.up ? t('system.serviceUp') : t('system.serviceDown')}
                  </span>
                </div>
              ))}
            </div>
          </AmbientGlowCard>

          {/* v2 Distributed Storage Gateway */}
          {metrics.v2Gateway && (
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] inline-flex items-center gap-1.5">
                  <Laptop
                    size={14}
                    className="text-[var(--fmkal-glow-cyan)]"
                    aria-hidden="true"
                  />
                  <span>{t('system.v2Gateway.title')}</span>
                </h2>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full bg-[var(--fmkal-accent-emerald)] shadow-[0_0_6px_var(--fmkal-accent-emerald)]"
                  />
                  {t('system.v2Gateway.gatewayOnline')}
                </span>
              </div>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('system.v2Gateway.connectedAgents')}
                  </p>
                  <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-[var(--fmkal-text-primary)]">
                    {metrics.v2Gateway.connectedAgents} /{' '}
                    {metrics.v2Gateway.totalDevices}
                  </p>
                </div>
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('system.v2Gateway.pendingOps')}
                  </p>
                  <p
                    className={`mt-1 text-lg font-semibold font-mono tabular-nums ${
                      metrics.v2Gateway.pendingOps > 0
                        ? 'text-[var(--fmkal-accent-warning)]'
                        : 'text-[var(--fmkal-text-primary)]'
                    }`}
                  >
                    {metrics.v2Gateway.pendingOps}
                  </p>
                </div>
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('system.v2Gateway.activeSyncGroups')}
                  </p>
                  <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-[var(--fmkal-text-primary)]">
                    {metrics.v2Gateway.activeSyncGroups}
                  </p>
                </div>
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('system.v2Gateway.activeDeviceShares')}
                  </p>
                  <p className="mt-1 text-lg font-semibold font-mono tabular-nums text-[var(--fmkal-text-primary)]">
                    {metrics.v2Gateway.activeDeviceShares}
                  </p>
                </div>
              </div>
            </AmbientGlowCard>
          )}

          {/* Storage Pools */}
          <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="md">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] mb-3">
              {t('system.storagePoolsLabel')}
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {metrics.storagePools.map((pool) => (
                <div
                  key={pool.id}
                  className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] flex flex-col gap-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--fmkal-text-primary)] inline-flex items-center gap-1.5">
                      <HardDrive size={14} aria-hidden="true" />
                      {pool.name}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium ${
                        pool.mounted
                          ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                          : 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                      }`}
                    >
                      {pool.mounted
                        ? t('files.poolMounted')
                        : t('files.poolUnmounted')}
                    </span>
                  </div>
                  <p className="font-mono text-[11px] text-[var(--fmkal-text-muted)] truncate">
                    {pool.mountPath}
                  </p>
                  <p className="text-[var(--fmkal-text-secondary)]">
                    {formatBytes(pool.freeBytes)} /{' '}
                    {formatBytes(pool.totalBytes)}
                  </p>
                </div>
              ))}
            </div>
          </AmbientGlowCard>
        </div>
      ) : activeTab === 'backups' ? (
        /* TAB 2: BACKUPS */
        <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
          <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3">
            {t('system.backupHistory')}
          </h2>

          {backups.length === 0 ? (
            <p className="py-10 text-center text-sm text-[var(--fmkal-text-secondary)]">
              {t('system.noBackups')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                  {backups.map((job) => {
                    const statusLabel =
                      job.status === 'SUCCESS'
                        ? t('system.statusSuccess')
                        : job.status === 'FAILED'
                          ? t('system.statusFailed')
                          : t('system.statusRunning');
                    const statusClass =
                      job.status === 'SUCCESS'
                        ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                        : job.status === 'FAILED'
                          ? 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                          : 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]';

                    return (
                      <tr key={job.id}>
                        <td className="py-3 pr-3 font-medium text-[var(--fmkal-text-primary)]">
                          {job.trigger === 'MANUAL'
                            ? t('system.triggerManual')
                            : t('system.triggerScheduled')}
                        </td>
                        <td className="py-3 pr-3">
                          <span
                            className={`px-2 py-0.5 rounded-full font-medium ${statusClass}`}
                          >
                            {statusLabel}
                          </span>
                        </td>
                        <td className="py-3 pr-3 font-mono text-[var(--fmkal-text-muted)] truncate max-w-[200px]">
                          {job.targetPath}
                        </td>
                        <td className="py-3 pr-3 text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          DB: {formatBytes(job.dbDumpSizeBytes)} ·{' '}
                          {formatBytes(job.filesBackupBytes)}
                        </td>
                        <td className="py-3 text-right text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {formatDateTime(job.startedAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </AmbientGlowCard>
      ) : (
        /* TAB 3: RETENTION, CLEANUP & SMTP TEST (SUPER_ADMIN) */
        <div className="flex flex-col gap-5">
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                {t('system.retentionTitle')}
              </h2>
              <GlassButton
                variant="danger"
                size="sm"
                loading={runningCleanup}
                onClick={handleRunCleanup}
                leftIcon={<Trash2 size={14} />}
              >
                {runningCleanup
                  ? t('system.runningCleanup')
                  : t('system.runCleanupNow')}
              </GlassButton>
            </div>

            {cleanupResult && (
              <div className="mb-4 flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>
                  {t('system.cleanupResult')} ({cleanupResult.purgedTrashFiles}{' '}
                  / {cleanupResult.purgedTrashFolders} /{' '}
                  {cleanupResult.prunedVersions} ·{' '}
                  {formatBytes(cleanupResult.freedBytes)})
                </span>
              </div>
            )}

            <form
              onSubmit={handleSaveRetention}
              className="grid grid-cols-1 sm:grid-cols-2 gap-4"
            >
              <GlassInput
                size="sm"
                type="number"
                min={1}
                label={t('system.trashRetentionDays')}
                value={trashDays}
                onChange={(e) => setTrashDays(e.target.value)}
              />
              <GlassInput
                size="sm"
                type="number"
                min={1}
                label={t('system.maxFileVersions')}
                value={maxVersions}
                onChange={(e) => setMaxVersions(e.target.value)}
              />
              <GlassInput
                size="sm"
                type="number"
                min={1}
                label={t('system.backupIntervalHours')}
                value={backupIntervalHours}
                onChange={(e) => setBackupIntervalHours(e.target.value)}
              />
              <GlassInput
                size="sm"
                label={t('system.backupTargetSubdir')}
                value={backupSubdir}
                onChange={(e) => setBackupSubdir(e.target.value)}
              />
              <label className="sm:col-span-2 inline-flex items-center gap-2.5 text-xs font-medium text-[var(--fmkal-text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={backupEnabled}
                  onChange={(e) => setBackupEnabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--fmkal-accent-emerald)]"
                />
                <span>{t('system.backupEnabled')}</span>
              </label>

              <div className="sm:col-span-2 flex items-center justify-between gap-2 pt-1">
                {policy?.lastCleanupAt ? (
                  <span className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {formatDateTime(policy.lastCleanupAt)}
                  </span>
                ) : (
                  <span />
                )}
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={savingPolicy}
                  leftIcon={<Save size={14} />}
                >
                  {t('system.saveRetention')}
                </GlassButton>
              </div>
            </form>
          </AmbientGlowCard>

          {/* SUPER_ADMIN ONLY: SMTP Test Email */}
          {isSuperAdmin && (
            <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3 flex items-center gap-2">
                <Mail size={15} aria-hidden="true" />
                <span>{t('system.smtpTestTitle')}</span>
              </h2>

              {emailSentSuccess && (
                <div className="mb-3 flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                  <CheckCircle2 size={14} aria-hidden="true" />
                  <span>{t('system.testEmailSent')}</span>
                </div>
              )}

              <form
                onSubmit={(e) => void handleSendTestEmail(e)}
                className="flex flex-wrap items-end gap-3"
              >
                <div className="flex-1 min-w-[220px]">
                  <GlassInput
                    size="sm"
                    type="email"
                    placeholder={t('system.smtpTestEmailPlaceholder')}
                    value={testEmailTo}
                    onChange={(e) => setTestEmailTo(e.target.value)}
                    required
                  />
                </div>
                <GlassButton
                  type="submit"
                  variant="emerald"
                  size="sm"
                  loading={sendingEmail}
                  leftIcon={<Send size={14} />}
                >
                  {sendingEmail
                    ? t('system.sendingTestEmail')
                    : t('system.sendTestEmail')}
                </GlassButton>
              </form>
            </AmbientGlowCard>
          )}
        </div>
      )}

      {/* Cyber-Glass Super Admin Approval Modal (for regular ADMINs) */}
      <CyberGlassModal
        open={approvalOpen}
        onClose={closeApprovalModal}
        closeAriaLabel={t('common.close')}
        state={approvalState}
        maxWidth="sm"
        headerIcon={<ShieldCheck size={20} />}
        title={t('admin.approvalModalTitle')}
        subtitle={t('admin.approvalModalSubtitle')}
      >
        <form
          onSubmit={(e) => void handleSubmitApprovalPin(e)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            type="password"
            placeholder={t('admin.approvalPinPlaceholder')}
            value={approvalPin}
            onChange={(e) => setApprovalPin(e.target.value)}
            errorText={approvalError ?? undefined}
            required
            autoFocus
          />
          <div className="flex items-center justify-end gap-2">
            <GlassButton
              variant="ghost"
              size="sm"
              disabled={approvalState === 'verifying'}
              onClick={closeApprovalModal}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="emerald"
              size="sm"
              loading={approvalState === 'verifying'}
              leftIcon={<ShieldCheck size={14} />}
            >
              {t('admin.approvalConfirm')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>
    </div>
  );
}
