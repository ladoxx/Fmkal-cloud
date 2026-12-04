import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  HardDrive,
  Info,
  Loader2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type { NotificationItemDto } from '@fmkal/shared';
import { GlassButton } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { getNotifications } from '../dashboard/dashboardApi';

interface StoredNotificationState {
  readIds: string[];
  dismissedIds: string[];
}

const MAX_STORED_IDS = 300;

function getStorageKey(userId: string | undefined): string {
  return `fmkal_notif_state_v1:${userId ?? 'anon'}`;
}

function loadStoredState(userId: string | undefined): StoredNotificationState {
  try {
    const raw = window.localStorage.getItem(getStorageKey(userId));
    if (!raw) {
      return { readIds: [], dismissedIds: [] };
    }
    const parsed = JSON.parse(raw) as Partial<StoredNotificationState>;
    return {
      readIds: Array.isArray(parsed.readIds)
        ? parsed.readIds.filter((x): x is string => typeof x === 'string')
        : [],
      dismissedIds: Array.isArray(parsed.dismissedIds)
        ? parsed.dismissedIds.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return { readIds: [], dismissedIds: [] };
  }
}

function saveStoredState(
  userId: string | undefined,
  state: StoredNotificationState,
): void {
  try {
    const trimmed: StoredNotificationState = {
      readIds: state.readIds.slice(-MAX_STORED_IDS),
      dismissedIds: state.dismissedIds.slice(-MAX_STORED_IDS),
    };
    window.localStorage.setItem(getStorageKey(userId), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

function renderNotificationIcon(type: NotificationItemDto['type']): ReactNode {
  switch (type) {
    case 'security':
      return (
        <ShieldAlert
          size={15}
          className="text-[var(--fmkal-accent-danger)] shrink-0"
          aria-hidden="true"
        />
      );
    case 'storage':
      return (
        <HardDrive
          size={15}
          className="text-[var(--fmkal-accent-warning)] shrink-0"
          aria-hidden="true"
        />
      );
    case 'activity':
      return (
        <Activity
          size={15}
          className="text-[var(--fmkal-glow-cyan)] shrink-0"
          aria-hidden="true"
        />
      );
    default:
      return (
        <Info
          size={15}
          className="text-[var(--fmkal-glow-purple)] shrink-0"
          aria-hidden="true"
        />
      );
  }
}

export function NotificationPopover() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const [open, setOpen] = useState<boolean>(false);
  const [items, setItems] = useState<readonly NotificationItemDto[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [readIds, setReadIds] = useState<readonly string[]>(() =>
    loadStoredState(user?.id).readIds,
  );
  const [dismissedIds, setDismissedIds] = useState<readonly string[]>(() =>
    loadStoredState(user?.id).dismissedIds,
  );
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Sync persisted state if active user changes
  useEffect(() => {
    const stored = loadStoredState(user?.id);
    setReadIds(stored.readIds);
    setDismissedIds(stored.dismissedIds);
  }, [user?.id]);

  const persist = useCallback(
    (nextRead: readonly string[], nextDismissed: readonly string[]): void => {
      saveStoredState(user?.id, {
        readIds: [...nextRead],
        dismissedIds: [...nextDismissed],
      });
    },
    [user?.id],
  );

  const loadNotifications = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const data = await getNotifications();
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
  }, [i18n, t]);

  // Initial load for badge count
  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  // Refresh when opened
  useEffect(() => {
    if (open) {
      void loadNotifications();
    }
  }, [open, loadNotifications]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) {
      return;
    }

    const handleMouseDown = (event: MouseEvent): void => {
      const target = event.target as Node | null;
      if (
        containerRef.current &&
        target &&
        !containerRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const readSet = useMemo(() => new Set(readIds), [readIds]);
  const dismissedSet = useMemo(() => new Set(dismissedIds), [dismissedIds]);

  const visibleItems = useMemo(
    () => items.filter((item) => !dismissedSet.has(item.id)),
    [dismissedSet, items],
  );

  const unreadCount = useMemo(
    () => visibleItems.filter((item) => !readSet.has(item.id)).length,
    [readSet, visibleItems],
  );

  const handleMarkRead = useCallback(
    (id: string): void => {
      if (readSet.has(id)) {
        return;
      }
      const nextRead = [...readIds, id];
      setReadIds(nextRead);
      persist(nextRead, dismissedIds);
    },
    [dismissedIds, persist, readIds, readSet],
  );

  const handleMarkAllRead = useCallback((): void => {
    const merged = Array.from(
      new Set([...readIds, ...visibleItems.map((i) => i.id)]),
    );
    setReadIds(merged);
    persist(merged, dismissedIds);
  }, [dismissedIds, persist, readIds, visibleItems]);

  const handleDismiss = useCallback(
    (id: string): void => {
      const nextDismissed = Array.from(new Set([...dismissedIds, id]));
      const nextRead = Array.from(new Set([...readIds, id]));
      setDismissedIds(nextDismissed);
      setReadIds(nextRead);
      persist(nextRead, nextDismissed);
    },
    [dismissedIds, persist, readIds],
  );

  const handleClearAll = useCallback((): void => {
    const ids = visibleItems.map((i) => i.id);
    const nextDismissed = Array.from(new Set([...dismissedIds, ...ids]));
    const nextRead = Array.from(new Set([...readIds, ...ids]));
    setDismissedIds(nextDismissed);
    setReadIds(nextRead);
    persist(nextRead, nextDismissed);
  }, [dismissedIds, persist, readIds, visibleItems]);

  const formatDateTime = useCallback(
    (isoString: string): string => {
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return isoString;
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(date);
    },
    [i18n.language],
  );

  const resolveTitle = useCallback(
    (item: NotificationItemDto): string => {
      const fallback =
        item.type === 'security'
          ? t('notifications.securityAlert')
          : item.type === 'storage'
            ? t('notifications.quotaWarning')
            : t('notifications.systemEvent');

      if (i18n.exists(item.titleKey)) {
        return t(item.titleKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  return (
    <div ref={containerRef} className="relative">
      <GlassButton
        variant="glass"
        size="sm"
        onClick={() => setOpen((prev) => !prev)}
        aria-label={t('notifications.title')}
        aria-expanded={open}
        aria-haspopup="dialog"
        leftIcon={<Bell size={15} />}
      >
        {unreadCount > 0 && (
          <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-semibold bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </GlassButton>

      {open && (
        <div
          role="dialog"
          aria-label={t('notifications.title')}
          className="fixed sm:absolute left-4 right-4 sm:left-auto sm:right-0 mt-2 sm:w-96 z-50 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)] backdrop-blur-2xl shadow-[var(--fmkal-shadow-modal)] overflow-hidden"
        >
          <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[var(--fmkal-surface-divider)]">
            <div className="flex items-center gap-2 min-w-0">
              <Bell
                size={15}
                className="text-[var(--fmkal-accent-electric)] shrink-0"
                aria-hidden="true"
              />
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                {t('notifications.title')}
              </h2>
              {unreadCount > 0 && (
                <span className="text-[11px] font-semibold px-1.5 py-0.5 rounded-full bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                  {unreadCount}
                </span>
              )}
            </div>

            {visibleItems.length > 0 && (
              <div className="flex items-center gap-1 shrink-0">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    title={t('notifications.markAllRead')}
                    aria-label={t('notifications.markAllRead')}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                  >
                    <CheckCheck size={13} aria-hidden="true" />
                    <span className="hidden sm:inline">
                      {t('notifications.markAllRead')}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleClearAll}
                  title={t('notifications.clearAll')}
                  aria-label={t('notifications.clearAll')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span className="hidden sm:inline">
                    {t('notifications.clearAll')}
                  </span>
                </button>
              </div>
            )}
          </header>

          <div className="max-h-96 overflow-y-auto p-2">
            {loading && visibleItems.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--fmkal-text-secondary)]">
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : error ? (
              <div
                role="alert"
                className="flex items-center gap-2 p-3 rounded-xl text-xs bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]"
              >
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{error}</span>
              </div>
            ) : visibleItems.length === 0 ? (
              <p className="py-8 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('notifications.empty')}
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {visibleItems.map((item) => {
                  const isRead = readSet.has(item.id);
                  return (
                    <li
                      key={item.id}
                      onClick={() => handleMarkRead(item.id)}
                      className={`group flex items-start gap-2.5 p-2.5 rounded-xl transition-colors cursor-pointer ${
                        isRead
                          ? 'opacity-65 hover:opacity-100 hover:bg-[var(--fmkal-surface-pill-hover)]'
                          : 'bg-[var(--fmkal-surface-input)] hover:bg-[var(--fmkal-surface-pill-hover)]'
                      }`}
                    >
                      <div className="relative mt-0.5 w-7 h-7 rounded-lg flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-subtle)] shrink-0">
                        {renderNotificationIcon(item.type)}
                        {!isRead && (
                          <span
                            className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--fmkal-accent-electric)]"
                            aria-hidden="true"
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate">
                          {resolveTitle(item)}
                        </p>
                        <p className="mt-0.5 text-[11px] font-mono text-[var(--fmkal-text-secondary)] truncate">
                          {item.action}
                        </p>
                        <p className="mt-1 text-[11px] text-[var(--fmkal-text-muted)]">
                          {formatDateTime(item.createdAt)}
                        </p>
                      </div>

                      <div
                        className="flex items-center gap-1 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {!isRead && (
                          <button
                            type="button"
                            onClick={() => handleMarkRead(item.id)}
                            title={t('notifications.markRead')}
                            aria-label={t('notifications.markRead')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-emerald)] hover:bg-[var(--fmkal-surface-glass)] transition-colors cursor-pointer"
                          >
                            <Check size={13} />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDismiss(item.id)}
                          title={t('notifications.dismiss')}
                          aria-label={t('notifications.dismiss')}
                          className="p-1.5 rounded-lg text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-surface-glass)] transition-colors cursor-pointer"
                        >
                          <X size={13} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
