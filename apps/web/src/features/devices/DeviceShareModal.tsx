import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Download,
  Hash,
  Link2,
  Loader2,
  Lock,
  Share2,
  Trash2,
} from 'lucide-react';
import type { DevicePublicShareDto } from '@fmkal/shared';
import {
  CyberGlassModal,
  GlassButton,
  GlassInput,
  useToast,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import {
  createDeviceShare,
  deleteDeviceShare,
  listDeviceShares,
} from './devicesApi';

export interface DeviceShareModalProps {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly rootId: string;
  readonly relativePath: string;
  readonly fileName: string;
  readonly onClose: () => void;
}

type ExpiryOption = '24' | '168' | '720' | '';

function normalizePath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

function buildShareUrl(token: string): string {
  if (typeof window === 'undefined') {
    return `/?deviceShare=${encodeURIComponent(token)}`;
  }
  return `${window.location.origin}/?deviceShare=${encodeURIComponent(token)}`;
}

export function DeviceShareModal({
  deviceId,
  deviceName,
  rootId,
  relativePath,
  fileName,
  onClose,
}: DeviceShareModalProps) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const expirySelectId = useId();

  const [shares, setShares] = useState<readonly DevicePublicShareDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [creating, setCreating] = useState<boolean>(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Create form fields
  const [password, setPassword] = useState<string>('');
  const [expiryHours, setExpiryHours] = useState<ExpiryOption>('168');
  const [maxDownloadsInput, setMaxDownloadsInput] = useState<string>('');

  const normalizedTargetPath = useMemo(
    () => normalizePath(relativePath),
    [relativePath],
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

  const loadShares = useCallback(async (): Promise<void> => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const allShares = await listDeviceShares();
      const matching = allShares.filter(
        (share) =>
          share.isActive &&
          share.deviceId === deviceId &&
          share.rootId === rootId &&
          normalizePath(share.relativePath) === normalizedTargetPath,
      );
      setShares(matching);
    } catch (error: unknown) {
      setErrorMsg(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [deviceId, rootId, normalizedTargetPath, resolveError]);

  useEffect(() => {
    void loadShares();
  }, [loadShares]);

  const handleCreateShare = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (creating) {
      return;
    }

    const parsedMax = maxDownloadsInput.trim()
      ? Number(maxDownloadsInput.trim())
      : undefined;
    if (
      parsedMax !== undefined &&
      (!Number.isInteger(parsedMax) || parsedMax < 1)
    ) {
      setErrorMsg(t('devices.share.invalidMaxDownloads'));
      return;
    }

    setCreating(true);
    setErrorMsg(null);
    try {
      const created = await createDeviceShare({
        deviceId,
        rootId,
        relativePath,
        ...(password.trim() ? { password: password.trim() } : {}),
        ...(expiryHours ? { expiresInHours: Number(expiryHours) } : {}),
        ...(parsedMax !== undefined ? { maxDownloads: parsedMax } : {}),
      });
      setShares((prev) => [created, ...prev]);
      setPassword('');
      setMaxDownloadsInput('');
      showToast('success', t('devices.share.createdToast'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorMsg(msg);
      showToast('error', msg);
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async (share: DevicePublicShareDto): Promise<void> => {
    const url = buildShareUrl(share.token);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(share.id);
      showToast('success', t('devices.share.linkCopied'));
      window.setTimeout(() => {
        setCopiedId((current) => (current === share.id ? null : current));
      }, 2000);
    } catch {
      showToast('error', t('common.errorGeneric'));
    }
  };

  const handleRevokeShare = async (shareId: string): Promise<void> => {
    if (revokingId) {
      return;
    }
    setRevokingId(shareId);
    setErrorMsg(null);
    try {
      await deleteDeviceShare(shareId);
      setShares((prev) => prev.filter((item) => item.id !== shareId));
      showToast('success', t('devices.share.revokedToast'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorMsg(msg);
      showToast('error', msg);
    } finally {
      setRevokingId(null);
    }
  };

  const formatExpiry = (iso: string | null): string => {
    if (!iso) {
      return t('devices.share.expiryNever');
    }
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) {
      return t('devices.share.expiryNever');
    }
    return date.toLocaleString(i18n.language, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <CyberGlassModal
      open
      onClose={onClose}
      maxWidth="lg"
      title={t('devices.share.modalTitle')}
      subtitle={`${deviceName} · ${fileName}`}
      headerIcon={<Share2 size={18} aria-hidden="true" />}
      closeAriaLabel={t('common.close')}
    >
      <div className="flex flex-col gap-5 max-h-[70dvh] overflow-y-auto overscroll-contain pr-1">
        {errorMsg && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-text-primary)]"
          >
            <AlertTriangle
              size={15}
              className="text-[var(--fmkal-accent-danger)] shrink-0"
              aria-hidden="true"
            />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Create New Public Share Link Form */}
        <form
          onSubmit={(e) => void handleCreateShare(e)}
          className="flex flex-col gap-3.5 rounded-2xl p-4 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/60"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <GlassInput
              type="password"
              size="sm"
              label={t('devices.share.passwordLabel')}
              placeholder={t('devices.share.passwordPlaceholder')}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              leftIcon={<Lock size={14} aria-hidden="true" />}
              disabled={creating}
            />

            <div className="flex flex-col gap-1.5">
              <label
                htmlFor={expirySelectId}
                className="text-xs font-medium text-[var(--fmkal-text-secondary)]"
              >
                {t('devices.share.expiryLabel')}
              </label>
              <select
                id={expirySelectId}
                value={expiryHours}
                onChange={(e) => setExpiryHours(e.target.value as ExpiryOption)}
                disabled={creating}
                className="h-9 w-full rounded-xl px-3 text-xs sm:text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] focus:outline-none focus:border-[var(--fmkal-accent-electric)] transition-colors cursor-pointer disabled:opacity-60"
              >
                <option
                  value="24"
                  className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                >
                  {t('devices.share.expiry24h')}
                </option>
                <option
                  value="168"
                  className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                >
                  {t('devices.share.expiry7d')}
                </option>
                <option
                  value="720"
                  className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                >
                  {t('devices.share.expiry30d')}
                </option>
                <option
                  value=""
                  className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                >
                  {t('devices.share.expiryNever')}
                </option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <GlassInput
              type="number"
              min={1}
              step={1}
              size="sm"
              label={t('devices.share.maxDownloadsLabel')}
              placeholder={t('devices.share.maxDownloadsPlaceholder')}
              value={maxDownloadsInput}
              onChange={(e) => setMaxDownloadsInput(e.target.value)}
              leftIcon={<Hash size={14} aria-hidden="true" />}
              containerClassName="flex-1 min-w-[180px]"
              disabled={creating}
            />

            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={creating}
              leftIcon={<Link2 size={15} aria-hidden="true" />}
            >
              {t('devices.share.createLinkButton')}
            </GlassButton>
          </div>
        </form>

        {/* Active Share Links List */}
        <div className="flex flex-col gap-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)]">
            {t('devices.share.activeLinksTitle', { count: shares.length })}
          </h3>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--fmkal-text-secondary)]">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              <span>{t('common.loading')}</span>
            </div>
          ) : shares.length === 0 ? (
            <div className="rounded-xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/40 px-4 py-5 text-center text-xs text-[var(--fmkal-text-muted)]">
              {t('devices.share.emptyLinks')}
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {shares.map((share) => {
                const shareUrl = buildShareUrl(share.token);
                const isCopied = copiedId === share.id;
                const isRevoking = revokingId === share.id;

                return (
                  <div
                    key={share.id}
                    className="flex flex-col gap-2.5 rounded-xl p-3.5 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)]"
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        readOnly
                        value={shareUrl}
                        aria-label={t('devices.share.shareLinkUrl')}
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-xs font-mono bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)] focus:outline-none focus:border-[var(--fmkal-accent-electric)]"
                      />

                      <GlassButton
                        type="button"
                        variant={isCopied ? 'emerald' : 'glass'}
                        size="sm"
                        onClick={() => void handleCopyLink(share)}
                        leftIcon={
                          isCopied ? (
                            <Check size={13} aria-hidden="true" />
                          ) : (
                            <Copy size={13} aria-hidden="true" />
                          )
                        }
                      >
                        {isCopied
                          ? t('devices.copied')
                          : t('devices.share.copyLink')}
                      </GlassButton>

                      <button
                        type="button"
                        disabled={Boolean(revokingId)}
                        onClick={() => void handleRevokeShare(share.id)}
                        title={t('devices.share.revokeLink')}
                        aria-label={t('devices.share.revokeLink')}
                        className="p-2 rounded-lg border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:border-[var(--fmkal-accent-danger)]/40 hover:bg-[var(--fmkal-accent-danger-soft)] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <Loader2
                            size={14}
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Trash2 size={14} aria-hidden="true" />
                        )}
                      </button>
                    </div>

                    {/* Metadata Badges */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {share.hasPassword && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)] font-medium">
                          <Lock size={10} aria-hidden="true" />
                          {t('devices.share.passwordProtectedBadge')}
                        </span>
                      )}

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)]">
                        <Clock size={10} aria-hidden="true" />
                        {formatExpiry(share.expiresAt)}
                      </span>

                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-[var(--fmkal-accent-electric)]/30 bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] font-mono">
                        <Download size={10} aria-hidden="true" />
                        {share.maxDownloads !== null
                          ? `${share.downloadCount} / ${share.maxDownloads}`
                          : `${share.downloadCount} / ∞`}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </CyberGlassModal>,
    document.body,
  );
}
