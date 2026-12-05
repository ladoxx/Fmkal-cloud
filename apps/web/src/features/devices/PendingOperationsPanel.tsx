import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FolderPlus,
  HardDrive,
  Laptop,
  Loader2,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { DeviceOpStatus, DeviceOpType } from '@fmkal/shared';
import type { PendingDeviceOperationDto } from '@fmkal/shared';
import { AmbientGlowCard, GlassButton, useToast } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import {
  cancelDeviceOperation,
  deleteDeviceOperation,
  listDeviceOperations,
} from './devicesApi';

export interface PendingOperationsPanelProps {
  readonly deviceId?: string;
  readonly refreshSignal?: number;
  readonly onChanged?: () => void;
  readonly compactEmpty?: boolean;
}

function formatOperationTime(iso: string | null | undefined, locale: string): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizeDisplayPath(raw: string | null | undefined): string {
  if (!raw) {
    return '/';
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

export function PendingOperationsPanel({
  deviceId,
  refreshSignal = 0,
  onChanged,
  compactEmpty = false,
}: PendingOperationsPanelProps) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const contentId = useId();
  const requestIdRef = useRef<number>(0);

  const [operations, setOperations] = useState<PendingDeviceOperationDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<boolean>(true);
  const [busyOpIds, setBusyOpIds] = useState<ReadonlySet<string>>(
    () => new Set(),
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

  const setOpBusy = useCallback((opId: string, busy: boolean): void => {
    setBusyOpIds((prev) => {
      const next = new Set(prev);
      if (busy) {
        next.add(opId);
      } else {
        next.delete(opId);
      }
      return next;
    });
  }, []);

  const loadOperations = useCallback(
    async (isManualRefresh = false): Promise<void> => {
      const reqId = ++requestIdRef.current;
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorBanner(null);
      try {
        const list = await listDeviceOperations({
          deviceId: deviceId || undefined,
        });
        if (reqId !== requestIdRef.current) {
          return;
        }
        setOperations(list);
      } catch (error: unknown) {
        if (reqId !== requestIdRef.current) {
          return;
        }
        setErrorBanner(resolveError(error));
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [deviceId, resolveError],
  );

  useEffect(() => {
    void loadOperations(refreshSignal > 0);
  }, [loadOperations, refreshSignal]);

  const counts = useMemo(() => {
    let pending = 0;
    let conflict = 0;
    for (const op of operations) {
      if (op.status === DeviceOpStatus.PENDING) {
        pending += 1;
      } else if (op.status === DeviceOpStatus.CONFLICT) {
        conflict += 1;
      }
    }
    return { pending, conflict };
  }, [operations]);

  const hasPendingOrConflict = counts.pending > 0 || counts.conflict > 0;

  const translateReason = useCallback(
    (code: string | null | undefined): string | null => {
      if (!code) {
        return null;
      }
      switch (code) {
        case 'TARGET_MISSING_ON_DEVICE':
          return t('devices.operations.reasons.targetMissingOnDevice');
        case 'TARGET_MODIFIED_ON_DEVICE':
          return t('devices.operations.reasons.targetModifiedOnDevice');
        case 'DESTINATION_ALREADY_EXISTS':
          return t('devices.operations.reasons.destinationAlreadyExists');
        case 'AUTHORIZATION_REVOKED':
          return t('devices.operations.reasons.authorizationRevoked');
        default:
          return code;
      }
    },
    [t],
  );

  const handleCancel = async (op: PendingDeviceOperationDto): Promise<void> => {
    setOpBusy(op.id, true);
    setErrorBanner(null);
    try {
      const updated = await cancelDeviceOperation(op.id);
      setOperations((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      showToast('success', t('devices.operations.cancelledToast'));
      onChanged?.();
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setOpBusy(op.id, false);
    }
  };

  const handleDelete = async (op: PendingDeviceOperationDto): Promise<void> => {
    setOpBusy(op.id, true);
    setErrorBanner(null);
    try {
      await deleteDeviceOperation(op.id);
      setOperations((prev) => prev.filter((item) => item.id !== op.id));
      showToast('success', t('devices.operations.clearedToast'));
      onChanged?.();
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setOpBusy(op.id, false);
    }
  };

  const renderOpTypeBadge = (opType: DeviceOpType) => {
    switch (opType) {
      case DeviceOpType.MKDIR:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold border border-[var(--fmkal-accent-electric)]/35 bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] shrink-0">
            <FolderPlus size={12} aria-hidden="true" />
            {t('devices.operations.typeMkdir')}
          </span>
        );
      case DeviceOpType.MOVE:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold border border-[var(--fmkal-glow-blue)]/35 bg-[var(--fmkal-glow-blue-soft)] text-[var(--fmkal-glow-blue)] shrink-0">
            <ArrowRightLeft size={12} aria-hidden="true" />
            {t('devices.operations.typeMove')}
          </span>
        );
      case DeviceOpType.DELETE:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold border border-[var(--fmkal-accent-danger)]/35 bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)] shrink-0">
            <Trash2 size={12} aria-hidden="true" />
            {t('devices.operations.typeDelete')}
          </span>
        );
    }
  };

  const renderStatusPill = (status: DeviceOpStatus) => {
    switch (status) {
      case DeviceOpStatus.PENDING:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-warning)]/40 bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)] shrink-0">
            <Clock size={11} aria-hidden="true" />
            {t('devices.operations.statusPending')}
          </span>
        );
      case DeviceOpStatus.RUNNING:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-electric)]/40 bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] shrink-0">
            <Loader2 size={11} className="animate-spin" aria-hidden="true" />
            {t('devices.operations.statusRunning')}
          </span>
        );
      case DeviceOpStatus.APPLIED:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-emerald)]/40 bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
            <CheckCircle2 size={11} aria-hidden="true" />
            {t('devices.operations.statusApplied')}
          </span>
        );
      case DeviceOpStatus.CONFLICT:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-glow-crimson)]/45 bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-glow-crimson)] shrink-0">
            <AlertTriangle size={11} aria-hidden="true" />
            {t('devices.operations.statusConflict')}
          </span>
        );
      case DeviceOpStatus.CANCELLED:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)] shrink-0">
            <Ban size={11} aria-hidden="true" />
            {t('devices.operations.statusCancelled')}
          </span>
        );
      case DeviceOpStatus.FAILED:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-danger)]/45 bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)] shrink-0">
            <XCircle size={11} aria-hidden="true" />
            {t('devices.operations.statusFailed')}
          </span>
        );
    }
  };

  // Hide cleanly when compactEmpty is requested and there are no operations or errors
  if (compactEmpty && !loading && !errorBanner && operations.length === 0) {
    return null;
  }

  // Sleek 1-line empty state so the page stays uncluttered when queue is empty
  if (!loading && !errorBanner && operations.length === 0) {
    return (
      <AmbientGlowCard glow="silver" glowIntensity="subtle" padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-1">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-muted)] shrink-0">
              <Clock size={14} aria-hidden="true" />
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className="text-xs font-semibold text-[var(--fmkal-text-primary)]">
                {t('devices.operations.title')}
              </span>
              <span className="text-xs text-[var(--fmkal-text-muted)]">
                — {t('devices.operations.empty')}
              </span>
            </div>
          </div>

          <GlassButton
            variant="ghost"
            size="sm"
            loading={refreshing}
            onClick={() => void loadOperations(true)}
            leftIcon={<RefreshCw size={13} aria-hidden="true" />}
          >
            {t('devices.refresh')}
          </GlassButton>
        </div>
      </AmbientGlowCard>
    );
  }

  return (
    <AmbientGlowCard
      glow={hasPendingOrConflict ? 'amber' : 'silver'}
      glowIntensity="subtle"
      padding="md"
    >
      <div className="flex flex-col gap-3">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 border ${
                hasPendingOrConflict
                  ? 'bg-[var(--fmkal-accent-warning-soft)] border-[var(--fmkal-accent-warning)]/40 text-[var(--fmkal-accent-warning)]'
                  : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)]'
              }`}
            >
              <Clock size={16} aria-hidden="true" />
            </div>

            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 className="text-sm sm:text-base font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
                {t('devices.operations.title')}
              </h2>

              {counts.pending > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-warning)]/45 bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]">
                  <Clock size={11} aria-hidden="true" />
                  {t('devices.operations.pendingBadge', {
                    count: counts.pending,
                  })}
                </span>
              )}

              {counts.conflict > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-glow-crimson)]/45 bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-glow-crimson)]">
                  <AlertTriangle size={11} aria-hidden="true" />
                  {t('devices.operations.conflictBadge', {
                    count: counts.conflict,
                  })}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <GlassButton
              variant="glass"
              size="sm"
              loading={refreshing}
              disabled={loading}
              onClick={() => void loadOperations(true)}
              leftIcon={<RefreshCw size={13} aria-hidden="true" />}
            >
              <span className="hidden sm:inline">{t('devices.refresh')}</span>
            </GlassButton>

            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              aria-expanded={expanded}
              aria-controls={contentId}
              aria-label={
                expanded
                  ? t('devices.operations.collapse')
                  : t('devices.operations.expand')
              }
              title={
                expanded
                  ? t('devices.operations.collapse')
                  : t('devices.operations.expand')
              }
              className="inline-flex items-center justify-center w-8 h-8 rounded-xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
            >
              {expanded ? (
                <ChevronUp size={15} aria-hidden="true" />
              ) : (
                <ChevronDown size={15} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {/* Error Banner */}
        {errorBanner && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-text-primary)]"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <AlertTriangle
                size={14}
                className="text-[var(--fmkal-accent-danger)] shrink-0"
                aria-hidden="true"
              />
              <span className="truncate">{errorBanner}</span>
            </span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label={t('common.close')}
              className="p-0.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer shrink-0"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Collapsible Operations List */}
        {expanded && (
          <div id={contentId} className="flex flex-col gap-2">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-5 text-xs text-[var(--fmkal-text-secondary)]">
                <Loader2
                  size={15}
                  className="animate-spin text-[var(--fmkal-accent-electric)]"
                  aria-hidden="true"
                />
                <span>{t('common.loading')}</span>
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {operations.map((op) => {
                  const isBusy = busyOpIds.has(op.id);
                  const canCancel = op.status === DeviceOpStatus.PENDING;
                  const canClear =
                    op.status !== DeviceOpStatus.RUNNING &&
                    op.status !== DeviceOpStatus.PENDING;
                  const reasonText = translateReason(op.errorMessage);
                  const displayTime = formatOperationTime(
                    op.executedAt ?? op.createdAt,
                    i18n.language,
                  );

                  return (
                    <li
                      key={op.id}
                      className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/75 hover:bg-[var(--fmkal-surface-pill-hover)]/60 transition-colors"
                    >
                      {/* Left: Action + Path + Device/Root + Reason */}
                      <div className="flex flex-col gap-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {renderOpTypeBadge(op.opType)}

                          <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-xs font-mono text-[var(--fmkal-text-primary)]">
                            <span
                              className="truncate max-w-[260px] sm:max-w-[360px]"
                              title={normalizeDisplayPath(op.targetPath)}
                            >
                              {normalizeDisplayPath(op.targetPath)}
                            </span>

                            {op.opType === DeviceOpType.MOVE &&
                              op.destinationPath && (
                                <>
                                  <ArrowRight
                                    size={12}
                                    className="text-[var(--fmkal-text-muted)] shrink-0"
                                    aria-hidden="true"
                                  />
                                  <span
                                    className="truncate max-w-[260px] sm:max-w-[360px] text-[var(--fmkal-accent-electric)]"
                                    title={normalizeDisplayPath(
                                      op.destinationPath,
                                    )}
                                  >
                                    {normalizeDisplayPath(op.destinationPath)}
                                  </span>
                                </>
                              )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--fmkal-text-muted)]">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-secondary)]">
                            <Laptop size={10} aria-hidden="true" />
                            <span className="max-w-[140px] truncate">
                              {op.deviceName}
                            </span>
                          </span>

                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--fmkal-accent-electric)]/25 bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                            <HardDrive size={10} aria-hidden="true" />
                            <span className="max-w-[140px] truncate">
                              {op.rootLabel}
                            </span>
                          </span>

                          <span className="font-mono">{displayTime}</span>
                        </div>

                        {reasonText && (
                          <div className="flex items-start gap-1.5 text-[11px] text-[var(--fmkal-accent-danger)] mt-0.5">
                            <AlertTriangle
                              size={12}
                              className="shrink-0 mt-0.5"
                              aria-hidden="true"
                            />
                            <span className="break-words">{reasonText}</span>
                          </div>
                        )}
                      </div>

                      {/* Right: Status Pill + Cancel / Clear Action */}
                      <div className="flex items-center justify-between lg:justify-end gap-2 shrink-0 pt-1 lg:pt-0 border-t lg:border-t-0 border-[var(--fmkal-surface-divider)]">
                        {renderStatusPill(op.status)}

                        <div className="flex items-center gap-1.5">
                          {canCancel && (
                            <GlassButton
                              variant="danger"
                              size="sm"
                              loading={isBusy}
                              onClick={() => void handleCancel(op)}
                              leftIcon={<Ban size={12} aria-hidden="true" />}
                            >
                              {t('devices.operations.cancel')}
                            </GlassButton>
                          )}

                          {canClear && (
                            <GlassButton
                              variant="ghost"
                              size="sm"
                              loading={isBusy}
                              onClick={() => void handleDelete(op)}
                              leftIcon={<Trash2 size={12} aria-hidden="true" />}
                            >
                              {t('devices.operations.clear')}
                            </GlassButton>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </AmbientGlowCard>
  );
}
