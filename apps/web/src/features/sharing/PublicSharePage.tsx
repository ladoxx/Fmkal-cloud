import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  File as FileIcon,
  Folder,
  Loader2,
  Lock,
  Upload,
} from 'lucide-react';
import type { ApiResponse, PublicLinkInfoResponse } from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
  getStoredTheme,
} from '../../design-system';

export interface PublicSharePageProps {
  readonly token: string;
}

export function PublicSharePage({ token }: PublicSharePageProps) {
  const { t, i18n } = useTranslation();
  const theme = getStoredTheme();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [info, setInfo] = useState<PublicLinkInfoResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const loadInfo = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/public/${encodeURIComponent(token)}`);
      const payload = (await res
        .json()
        .catch(() => null)) as ApiResponse<PublicLinkInfoResponse> | null;
      if (!res.ok || !payload?.success || !payload.data) {
        const key = payload?.error?.messageKey;
        const fallback = t('publicShare.linkUnavailable');
        setError(
          key && i18n.exists(key) ? t(key, { defaultValue: fallback }) : fallback,
        );
        return;
      }
      setInfo(payload.data);
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setLoading(false);
    }
  }, [i18n, t, token]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleDownload = async (e?: FormEvent<HTMLFormElement>): Promise<void> => {
    e?.preventDefault();
    if (!info) {
      return;
    }
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch(
        `/api/v1/public/${encodeURIComponent(token)}/download`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            password: password.trim() || undefined,
          }),
        },
      );
      if (!res.ok) {
        const errPayload = (await res
          .json()
          .catch(() => null)) as ApiResponse<unknown> | null;
        const key = errPayload?.error?.messageKey;
        const fallback = t('publicShare.downloadFailed');
        setError(
          key && i18n.exists(key) ? t(key, { defaultValue: fallback }) : fallback,
        );
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = info.resourceName || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setSuccessMsg(t('publicShare.downloadStarted'));
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const handleDropFiles = async (
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const selected = event.target.files;
    if (!selected || selected.length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const form = new FormData();
      Array.from(selected).forEach((f) => form.append('files', f));
      const headers: Record<string, string> = {};
      if (password.trim()) {
        headers['x-link-password'] = password.trim();
      }
      const res = await fetch(
        `/api/v1/public/${encodeURIComponent(token)}/drop`,
        {
          method: 'POST',
          headers,
          body: form,
        },
      );
      const payload = (await res
        .json()
        .catch(() => null)) as ApiResponse<unknown[]> | null;
      if (!res.ok || !payload?.success) {
        const key = payload?.error?.messageKey;
        const fallback = t('publicShare.uploadFailed');
        setError(
          key && i18n.exists(key) ? t(key, { defaultValue: fallback }) : fallback,
        );
        return;
      }
      setSuccessMsg(
        t('publicShare.uploadSuccess', { count: selected.length }),
      );
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
      event.target.value = '';
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 md:p-6">
      <div className="w-full max-w-md">
        <AmbientGlowCard glow="cyan" glowIntensity="strong" padding="lg">
          <div className="flex flex-col gap-5">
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
                {t('publicShare.title')}
              </span>
            </header>

            {loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-[var(--fmkal-text-secondary)]">
                <Loader2 size={18} className="animate-spin" />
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
                />
                <span>{error ?? t('publicShare.linkUnavailable')}</span>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex items-center gap-3 p-3.5 rounded-2xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] shrink-0">
                    {info.isFileDrop ? (
                      <Folder size={20} />
                    ) : (
                      <FileIcon size={20} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                      {info.resourceName}
                    </p>
                    <p className="text-xs text-[var(--fmkal-text-muted)]">
                      {info.isFileDrop
                        ? t('publicShare.fileDropBadge')
                        : t('publicShare.sharedFileBadge')}
                    </p>
                  </div>
                </div>

                {error && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 p-3 rounded-xl bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-accent-danger)]"
                  >
                    <AlertTriangle size={14} className="shrink-0" />
                    <span>{error}</span>
                  </div>
                )}

                {successMsg && (
                  <div className="flex items-center gap-2 p-3 rounded-xl bg-[var(--fmkal-accent-emerald-soft)] text-xs text-[var(--fmkal-accent-emerald)]">
                    <CheckCircle2 size={14} className="shrink-0" />
                    <span>{successMsg}</span>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    if (!info.isFileDrop) {
                      void handleDownload(e);
                    } else {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  className="flex flex-col gap-3"
                >
                  {info.requiresPassword && (
                    <GlassInput
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      label={t('sharing.linkPasswordOptional')}
                      placeholder="••••••••"
                      leftIcon={<Lock size={15} />}
                      required
                    />
                  )}

                  {info.isFileDrop ? (
                    <>
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        className="hidden"
                        onChange={(e) => void handleDropFiles(e)}
                      />
                      <GlassButton
                        type="button"
                        variant="primary"
                        size="md"
                        loading={busy}
                        onClick={() => fileInputRef.current?.click()}
                        leftIcon={<Upload size={16} />}
                      >
                        {t('publicShare.uploadButton')}
                      </GlassButton>
                    </>
                  ) : (
                    <GlassButton
                      type="submit"
                      variant="primary"
                      size="md"
                      loading={busy}
                      leftIcon={<Download size={16} />}
                    >
                      {t('files.download')}
                    </GlassButton>
                  )}
                </form>
              </div>
            )}
          </div>
        </AmbientGlowCard>
      </div>
    </div>
  );
}
