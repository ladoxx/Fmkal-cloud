import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { SecurityAuditItem } from '@fmkal/shared';
import { AmbientGlowCard, GlassButton } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { getActivityFeed } from '../dashboard/dashboardApi';

export function ActivityCenterPage() {
  const { t, i18n } = useTranslation();

  const [items, setItems] = useState<readonly SecurityAuditItem[]>([]);
  const [selectedAction, setSelectedAction] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadFeed = useCallback(
    async (actionFilter?: string): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const data = await getActivityFeed(actionFilter || undefined);
        setItems(data);
      } catch (err: unknown) {
        const fallback = t('common.errorGeneric');
        if (isApiError(err) && i18n.exists(err.messageKey)) {
          setError(t(err.messageKey, { defaultValue: fallback }));
        } else {
          setError(fallback);
        }
      } finally {
        setLoading(false);
      }
    },
    [i18n, t],
  );

  useEffect(() => {
    void loadFeed(selectedAction);
  }, [loadFeed, selectedAction]);

  const formatDateTime = useCallback(
    (isoString: string): string => {
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return isoString;
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'medium',
      }).format(date);
    },
    [i18n.language],
  );

  const [cachedActions, setCachedActions] = useState<readonly string[]>([]);

  useEffect(() => {
    if (selectedAction !== '' || items.length === 0) {
      return;
    }
    const set = new Set<string>();
    items.forEach((item) => {
      if (item.action) {
        set.add(item.action);
      }
    });
    setCachedActions(Array.from(set).slice(0, 8));
  }, [items, selectedAction]);

  const distinctActions = useMemo(() => {
    if (cachedActions.length > 0) {
      return cachedActions;
    }
    const set = new Set<string>();
    items.forEach((item) => {
      if (item.action) {
        set.add(item.action);
      }
    });
    return Array.from(set).slice(0, 8);
  }, [cachedActions, items]);

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Activity
              size={20}
              className="text-[var(--fmkal-glow-cyan)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('activity.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('activity.subtitle')}
            </p>
          </div>
        </div>

        <GlassButton
          variant="glass"
          size="sm"
          loading={loading}
          onClick={() => void loadFeed(selectedAction)}
          leftIcon={<RefreshCw size={14} />}
        >
          {t('common.refresh')}
        </GlassButton>
      </section>

      {/* Filter Bar */}
      {(distinctActions.length > 0 || selectedAction.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 px-1">
          <button
            type="button"
            onClick={() => setSelectedAction('')}
            className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer border ${
              selectedAction === ''
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)] border-transparent'
                : 'bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-secondary)] border-[var(--fmkal-border-subtle)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            {t('activity.filterAll')}
          </button>

          {distinctActions.map((action) => (
            <button
              key={action}
              type="button"
              onClick={() => setSelectedAction(action)}
              className={`px-3 py-1.5 rounded-full text-xs font-mono transition-colors cursor-pointer border ${
                selectedAction === action
                  ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)] border-transparent'
                  : 'bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-secondary)] border-[var(--fmkal-border-subtle)] hover:text-[var(--fmkal-text-primary)]'
              }`}
            >
              {action}
            </button>
          ))}
        </div>
      )}

      {/* Error */}
      {error && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <AlertTriangle
            size={16}
            className="text-[var(--fmkal-accent-danger)] shrink-0"
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      )}

      {/* Glassy Table */}
      <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="none">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        ) : items.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-12 text-center px-6">
            <Activity
              size={28}
              className="text-[var(--fmkal-text-muted)]"
              aria-hidden="true"
            />
            <p className="text-sm text-[var(--fmkal-text-secondary)]">
              {t('activity.noActivity')}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[var(--fmkal-surface-divider)] text-xs uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                  <th className="py-3 px-4 font-medium">
                    {t('securityCenter.actionColumn')}
                  </th>
                  <th className="py-3 px-4 font-medium">
                    {t('securityCenter.ipColumn')}
                  </th>
                  <th className="py-3 px-4 font-medium">
                    {t('securityCenter.dateColumn')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fmkal-surface-divider)] text-sm">
                {items.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs px-2 py-0.5 rounded-md bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)]">
                          {item.action}
                        </span>
                        {item.approvedByMasterPin && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                            <ShieldCheck size={12} aria-hidden="true" />
                            {t('activity.approvedBadge')}
                          </span>
                        )}
                      </div>
                      {item.userAgent && (
                        <p className="mt-1 text-[11px] text-[var(--fmkal-text-muted)] truncate max-w-md">
                          {item.userAgent}
                        </p>
                      )}
                    </td>

                    <td className="py-3 px-4 font-mono text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                      {item.ipAddress ?? '—'}
                    </td>

                    <td className="py-3 px-4 text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                      {formatDateTime(item.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AmbientGlowCard>
    </div>
  );
}
