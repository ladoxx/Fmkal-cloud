import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  File as FileIcon,
  Loader2,
  Lock,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { PublicDeviceShareInfoDto } from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
  getStoredTheme,
  subscribeThemeChange,
} from '../../design-system';
import type { ThemeId } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import {
  downloadPublicDeviceShare,
  getPublicDeviceShareInfo,
} from './devicesApi';

export interface PublicDeviceSharePageProps {
  readonly token: string;
}

export function PublicDeviceSharePage({ token }: PublicDeviceSharePageProps) {
  const { t, i18n } = useTranslation();
  const [theme, setTheme] = useState<ThemeId>(() => getStoredTheme());

  const [info, setInfo] = useState<PublicDeviceShareInfoDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    return subscribeThemeChange((nextTheme) => {
      setTheme(nextTheme);
    });
  }, []);

  const resolveError = useCallback(
    (err: unknown, fallback: string): string => {
      if (isApiError(err) && i18n.exists(err.messageKey)) {
        return t(err.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const loadInfo = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const data = await getPublicDeviceShareInfo(token);
      setInfo(data);
    } catch (err: unknown) {
      setError(resolveError(err, t('publicShare.linkUnavailable')));
    } finally {
      setLoading(false);
    }
  }, [resolveError, t, token]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleDownload = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!info || !info.isOnline || info.remainingDownloads === 0 || busy) {
      return;
    }

    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      await downloadPublicDeviceShare(
        token,
        info.fileName,
        password.trim() || undefined,
      );
      setSuccessMsg(t('publicShare.downloadStarted'));
      setInfo((prev) => {
        if (!prev || prev.remainingDownloads === null) {
          return prev;
        }
        return {
          ...prev,
          remainingDownloads: Math.max(0, prev.remainingDownloads - 1),
        };
      });
    } catch (err: unknown) {
      setError(resolveError(err, t('publicShare.downloadFailed')));
    } finally {
      setBusy(false);
    }
  };

  const formattedExpiry = info?.expiresAt
    ? (() => {
        const parsed = new Date(info.expiresAt);
        if (Number.isNaN(parsed.getTime())) {
          return t('devices.share.expiryNever');
        }
        return parsed.toLocaleString(i18n.language, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
      })()
    : t('devices.share.expiryNever');

  const downloadsExhausted = info?.remainingDownloads === 0;
  const canDownload = Boolean(info?.isOnline) && !downloadsExhausted;

  return (
    <div className="min-h-screen flex items-center justify-center p-4 md:p-6">
      <div className="w-full max-w-md">
        <AmbientGlowCard glow="cyan" glowIntensity="strong" padding="lg">
          <div className="flex flex-col gap-5">
            {/* Brand Header */}
            <header className="flex flex-col items-center text-center gap-2">
              <img
                src={
                  theme === 'light-glass'
                    ? '/fmkal-logo-light.png'
                    : '/fmkal-logo.png'
                }
                alt={t('brand.cloud')}
                className="h-12 w-auto object-contain select-none"
              />
              <span className="text-xs font-medium uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                {t('devices.share.publicTitle')}
              </span>
            </header>

            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-[var(--fmkal-text-secondary)]">
                <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : !info ? (
              <div
                role="alert"
                className="flex items-center gap-2.5 p-3.5 rounded-xl bg-[var(--fmkal-accent-danger-soft)] border border-[var(--fmkal-accent-danger)] text-sm text-[var(--fmkal-text-primary)]"
              >
                <AlertTriangle
                  size={16}
                  className="text-[var(--fmkal-accent-danger)] shrink-0"
                  aria-hidden="true"
                />
                <span>{error ?? t('publicShare.linkUnavailable')}</span>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {/* File Summary Card */}
                <div className="flex flex-col gap-3 p-3.5 rounded-2xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] shrink-0">
                      <FileIcon size={20} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p
                        className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate"
                        title={info.fileName}
                      >
                        {info.fileName}
                      </p>
                      <div className="mt-1">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                            info.isOnline
                              ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/40 text-[var(--fmkal-accent-emerald)]'
                              : 'bg-[var(--fmkal-accent-warning-soft)] border-[var(--fmkal-accent-warning)]/40 text-[var(--fmkal-accent-warning)]'
                          }`}
                        >
                          {info.isOnline ? (
                            <Wifi size={11} aria-hidden="true" />
                          ) : (
                            <WifiOff size={11} aria-hidden="true" />
                          )}
                          {info.isOnline
                            ? t('devices.share.deviceOnline')
                            : t('devices.share.deviceOffline')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Expiry & Remaining Downloads Info */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)] text-[11px] text-[var(--fmkal-text-secondary)]">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-subtle)]">
                      <Clock size={11} aria-hidden="true" />
                      {formattedExpiry}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-subtle)]">
                      <Download size={11} aria-hidden="true" />
                      {info.remainingDownloads !== null
                        ? t('devices.share.remainingDownloads', {
                            count: info.remainingDownloads,
                          })
                        : t('devices.share.unlimitedDownloads')}
                    </span>
                  </div>
                </div>

                {!info.isOnline && (
                  <div className="flex items-center gap-2 p-3 rounded-xl border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-xs text-[var(--fmkal-text-primary)]">
                    <WifiOff
                      size={14}
                      className="text-[var(--fmkal-accent-warning)] shrink-0"
                      aria-hidden="true"
                    />
                    <span>{t('devices.share.offlineNotice')}</span>
                  </div>
                )}

                {downloadsExhausted && (
                  <div className="flex items-center gap-2 p-3 rounded-xl border border-[var(--fmkal-accent-danger)]/35 bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-accent-danger)]">
                    <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    <span>{t('devices.share.limitReached')}</span>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 p-3 rounded-xl bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-accent-danger)]"
                  >
                    <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}

                {successMsg && (
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-[var(--fmkal-accent-emerald-soft)] text-xs text-[var(--fmkal-accent-emerald)]">
                    <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
                    <span>{successMsg}</span>
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleDownload(e)}
                  className="flex flex-col gap-3"
                >
                  {info.requiresPassword && (
                    <GlassInput
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      label={t('devices.share.enterPasswordLabel')}
                      placeholder="••••••••"
                      leftIcon={<Lock size={15} aria-hidden="true" />}
                      disabled={!canDownload || busy}
                      required
                    />
                  )}

                  <GlassButton
                    type="submit"
                    variant="primary"
                    size="md"
                    loading={busy}
                    disabled={!canDownload}
                    leftIcon={<Download size={16} aria-hidden="true" />}
                  >
                    {t('devices.browser.download')}
                  </GlassButton>
                </form>
              </div>
            )}
          </div>
        </AmbientGlowCard>
      </div>
    </div>
  );
}
