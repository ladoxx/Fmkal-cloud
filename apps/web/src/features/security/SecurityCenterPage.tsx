import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  History,
  KeyRound,
  Lock,
  Mail,
  Monitor,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import type {
  ChangePasswordRequest,
  SecurityAuditItem,
  SessionInfo,
  TotpSetupResponse,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
  OtpCodeInput,
} from '../../design-system';
import type { CyberGlassModalState } from '../../design-system';
import { apiRequest, isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';

type TwoFactorModalMode = 'enable' | 'disable' | null;

export function SecurityCenterPage() {
  const { t, i18n } = useTranslation();
  const { user, refreshProfile } = useAuth();

  const isDemo = user?.role === UserRole.DEMO;

  // Sessions & History state
  const [sessions, setSessions] = useState<readonly SessionInfo[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState<boolean>(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [revokingSessionId, setRevokingSessionId] = useState<string | null>(
    null,
  );

  const [history, setHistory] = useState<readonly SecurityAuditItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // 2FA state
  const [twoFactorMode, setTwoFactorMode] = useState<TwoFactorModalMode>(null);
  const [totpSetup, setTotpSetup] = useState<TotpSetupResponse | null>(null);
  const [isInitiating2fa, setIsInitiating2fa] = useState<boolean>(false);
  const [twoFactorBannerError, setTwoFactorBannerError] = useState<
    string | null
  >(null);
  const [otpCode, setOtpCode] = useState<string>('');
  const [disable2faPassword, setDisable2faPassword] = useState<string>('');
  const [otpModalState, setOtpModalState] =
    useState<CyberGlassModalState>('default');
  const [otpModalError, setOtpModalError] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState<boolean>(false);
  const [disableEmailInfo, setDisableEmailInfo] = useState<{
    emailSent: boolean;
    maskedEmail: string;
  } | null>(null);
  const [resendingCode, setResendingCode] = useState<boolean>(false);
  const [resendInfoMsg, setResendInfoMsg] = useState<string | null>(null);
  const isSubmittingOtpRef = useRef<boolean>(false);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [showCurrentPassword, setShowCurrentPassword] =
    useState<boolean>(false);
  const [showNewPassword, setShowNewPassword] = useState<boolean>(false);
  const [isChangingPassword, setIsChangingPassword] = useState<boolean>(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  const resolveError = useCallback(
    (error: unknown, fallback: string): string => {
      if (isApiError(error) && i18n.exists(error.messageKey)) {
        return t(error.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const formatDateTime = useCallback(
    (isoString: string): string => {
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

  const loadSessions = useCallback(async (): Promise<void> => {
    setSessionsLoading(true);
    setSessionsError(null);
    try {
      const data = await apiRequest<SessionInfo[]>('/security/sessions', {
        method: 'GET',
      });
      setSessions(data);
    } catch (error: unknown) {
      setSessionsError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setSessionsLoading(false);
    }
  }, [resolveError, t]);

  const loadHistory = useCallback(async (): Promise<void> => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const data = await apiRequest<SecurityAuditItem[]>(
        '/security/login-history',
        {
          method: 'GET',
        },
      );
      setHistory(data);
    } catch (error: unknown) {
      setHistoryError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setHistoryLoading(false);
    }
  }, [resolveError, t]);

  useEffect(() => {
    void loadSessions();
    void loadHistory();
  }, [loadSessions, loadHistory]);

  const handleStart2faSetup = async (): Promise<void> => {
    if (isDemo) {
      return;
    }
    setTwoFactorBannerError(null);
    setIsInitiating2fa(true);
    try {
      const setupData = await apiRequest<TotpSetupResponse>(
        '/security/2fa/setup',
        {
          method: 'POST',
        },
      );
      setTotpSetup(setupData);
      setOtpCode('');
      setOtpModalError(null);
      setOtpModalState('default');
      setCopiedSecret(false);
      setTwoFactorMode('enable');
    } catch (error: unknown) {
      setTwoFactorBannerError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setIsInitiating2fa(false);
    }
  };

  const handleOpenDisable2fa = (): void => {
    if (isDemo) {
      return;
    }
    setTwoFactorBannerError(null);
    setTotpSetup(null);
    setDisableEmailInfo(null);
    setResendInfoMsg(null);
    setOtpCode('');
    setDisable2faPassword('');
    setOtpModalError(null);
    setOtpModalState('default');
    setTwoFactorMode('disable');
    void apiRequest<{ emailSent: boolean; maskedEmail: string }>(
      '/security/2fa/send-disable-code',
      { method: 'POST' },
    )
      .then((info) => setDisableEmailInfo(info))
      .catch(() => setDisableEmailInfo({ emailSent: false, maskedEmail: '' }));
  };

  const handleResend2faEmail = async (): Promise<void> => {
    if (isDemo || !twoFactorMode || resendingCode) {
      return;
    }
    setResendingCode(true);
    setResendInfoMsg(null);
    setOtpModalError(null);
    try {
      if (twoFactorMode === 'enable') {
        const setupData = await apiRequest<TotpSetupResponse>(
          '/security/2fa/setup',
          { method: 'POST' },
        );
        setTotpSetup(setupData);
        if (setupData.emailSent) {
          setResendInfoMsg(t('auth.codeResent'));
        }
      } else {
        const info = await apiRequest<{ emailSent: boolean; maskedEmail: string }>(
          '/security/2fa/send-disable-code',
          { method: 'POST' },
        );
        setDisableEmailInfo(info);
        if (info.emailSent) {
          setResendInfoMsg(t('auth.codeResent'));
        }
      }
    } catch (error: unknown) {
      setOtpModalError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setResendingCode(false);
    }
  };

  const handleCloseTwoFactorModal = (): void => {
    if (otpModalState === 'verifying') {
      return;
    }
    setTwoFactorMode(null);
    setTotpSetup(null);
    setDisableEmailInfo(null);
    setResendInfoMsg(null);
    setOtpCode('');
    setDisable2faPassword('');
    setOtpModalError(null);
    setOtpModalState('default');
    setCopiedSecret(false);
  };

  const handleCopySecret = async (): Promise<void> => {
    if (!totpSetup?.secret || typeof navigator === 'undefined') {
      return;
    }
    try {
      await navigator.clipboard.writeText(totpSetup.secret);
      setCopiedSecret(true);
    } catch {
      setCopiedSecret(false);
    }
  };

  const handleSubmit2faCode = async (codeToSubmit: string): Promise<void> => {
    if (!twoFactorMode || codeToSubmit.length !== 6) {
      return;
    }
    if (twoFactorMode === 'disable' && disable2faPassword.trim().length === 0) {
      setOtpModalState('error');
      setOtpModalError(t('securityCenter.currentPassword'));
      return;
    }
    if (isSubmittingOtpRef.current || otpModalState === 'verified') {
      return;
    }

    isSubmittingOtpRef.current = true;
    setOtpModalError(null);
    setOtpModalState('verifying');

    const endpoint =
      twoFactorMode === 'enable'
        ? '/security/2fa/enable'
        : '/security/2fa/disable';

    try {
      await apiRequest<unknown>(endpoint, {
        method: 'POST',
        body:
          twoFactorMode === 'disable'
            ? { code: codeToSubmit, password: disable2faPassword }
            : { code: codeToSubmit },
      });
      setOtpModalState('verified');
      await refreshProfile();
      await loadHistory();
    } catch (error: unknown) {
      setOtpModalState('error');
      setOtpModalError(resolveError(error, t('auth.invalidOtp')));
    } finally {
      isSubmittingOtpRef.current = false;
    }
  };

  const handleRevokeSession = async (sessionId: string): Promise<void> => {
    setRevokingSessionId(sessionId);
    setSessionsError(null);
    try {
      await apiRequest<unknown>(
        `/security/sessions/${encodeURIComponent(sessionId)}`,
        {
          method: 'DELETE',
        },
      );
      setSessions((prev) => prev.filter((item) => item.id !== sessionId));
      void loadHistory();
    } catch (error: unknown) {
      setSessionsError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setRevokingSessionId(null);
    }
  };

  const handleChangePassword = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (isDemo || !currentPassword || newPassword.length < 8) {
      return;
    }

    setPasswordError(null);
    setPasswordSuccess(null);
    setIsChangingPassword(true);

    try {
      const payload: ChangePasswordRequest = {
        currentPassword,
        newPassword,
      };
      await apiRequest<unknown>('/security/change-password', {
        method: 'POST',
        body: payload,
      });
      setCurrentPassword('');
      setNewPassword('');
      setPasswordSuccess(t('securityCenter.passwordChanged'));
      void loadHistory();
    } catch (error: unknown) {
      setPasswordError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setIsChangingPassword(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Page Header */}
      <header className="flex flex-col gap-1 px-1">
        <h1 className="text-2xl md:text-3xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
          {t('securityCenter.title')}
        </h1>
        <p className="text-sm text-[var(--fmkal-text-secondary)]">
          {t('securityCenter.subtitle')}
        </p>
      </header>

      {/* Isolated Demo Mode Notice */}
      {isDemo && (
        <div
          role="status"
          className="rounded-2xl px-4 py-3.5 border flex items-start gap-3"
          style={{
            background: 'var(--fmkal-accent-warning-soft)',
            borderColor: 'var(--fmkal-accent-warning)',
            color: 'var(--fmkal-text-primary)',
          }}
        >
          <AlertTriangle
            size={18}
            className="shrink-0 mt-0.5 text-[var(--fmkal-accent-warning)]"
            aria-hidden="true"
          />
          <div className="flex flex-col gap-0.5 text-sm">
            <span className="font-semibold">
              {t('security.demoBannerTitle')}
            </span>
            <span className="text-[var(--fmkal-text-secondary)]">
              {t('securityCenter.demoSecurityLocked')}
            </span>
          </div>
        </div>
      )}

      {/* Top Grid: 2FA Management + Change Password */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 2FA Management Card */}
        <AmbientGlowCard
          glow={user?.totpEnabled ? 'emerald' : 'cyan'}
          padding="lg"
        >
          <div className="flex flex-col gap-5 h-full justify-between">
            <div className="flex flex-col gap-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center border shrink-0"
                    style={{
                      background: user?.totpEnabled
                        ? 'var(--fmkal-accent-emerald-soft)'
                        : 'var(--fmkal-accent-electric-soft)',
                      borderColor: user?.totpEnabled
                        ? 'var(--fmkal-accent-emerald)'
                        : 'var(--fmkal-accent-electric)',
                      color: user?.totpEnabled
                        ? 'var(--fmkal-accent-emerald)'
                        : 'var(--fmkal-accent-electric)',
                    }}
                  >
                    {user?.totpEnabled ? (
                      <ShieldCheck size={20} aria-hidden="true" />
                    ) : (
                      <Shield size={20} aria-hidden="true" />
                    )}
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                      {t('securityCenter.twoFactorSection')}
                    </h2>
                    <p className="text-xs text-[var(--fmkal-text-secondary)]">
                      {t('auth.twoFactorSubtitle')}
                    </p>
                  </div>
                </div>

                <span
                  className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold border shrink-0"
                  style={{
                    background: user?.totpEnabled
                      ? 'var(--fmkal-accent-emerald-soft)'
                      : 'var(--fmkal-surface-input)',
                    borderColor: user?.totpEnabled
                      ? 'var(--fmkal-accent-emerald)'
                      : 'var(--fmkal-border-glass)',
                    color: user?.totpEnabled
                      ? 'var(--fmkal-accent-emerald)'
                      : 'var(--fmkal-text-secondary)',
                  }}
                >
                  {user?.totpEnabled
                    ? t('securityCenter.twoFactorEnabled')
                    : t('securityCenter.twoFactorDisabled')}
                </span>
              </div>

              {twoFactorBannerError !== null && (
                <div
                  role="alert"
                  className="rounded-xl px-3.5 py-2.5 text-xs border"
                  style={{
                    background: 'var(--fmkal-accent-danger-soft)',
                    borderColor: 'var(--fmkal-accent-danger)',
                    color: 'var(--fmkal-text-primary)',
                  }}
                >
                  {twoFactorBannerError}
                </div>
              )}

              {isDemo && (
                <div className="flex items-center gap-2 rounded-xl px-3.5 py-3 text-xs border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)]">
                  <Lock size={14} className="shrink-0" aria-hidden="true" />
                  <span>{t('securityCenter.demoSecurityLocked')}</span>
                </div>
              )}
            </div>

            {!isDemo && (
              <div className="flex items-center justify-end pt-2 border-t border-[var(--fmkal-surface-divider)]">
                {user?.totpEnabled ? (
                  <GlassButton
                    variant="danger"
                    size="md"
                    leftIcon={<ShieldAlert size={16} />}
                    onClick={handleOpenDisable2fa}
                  >
                    {t('securityCenter.disable2fa')}
                  </GlassButton>
                ) : (
                  <GlassButton
                    variant="primary"
                    size="md"
                    loading={isInitiating2fa}
                    leftIcon={<ShieldCheck size={16} />}
                    onClick={() => void handleStart2faSetup()}
                  >
                    {t('securityCenter.setup2fa')}
                  </GlassButton>
                )}
              </div>
            )}
          </div>
        </AmbientGlowCard>

        {/* Change Password Card */}
        <AmbientGlowCard glow="purple" padding="lg">
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center border shrink-0"
                style={{
                  background: 'var(--fmkal-surface-glass-strong)',
                  borderColor: 'var(--fmkal-border-glass)',
                  color: 'var(--fmkal-glow-purple)',
                }}
              >
                <KeyRound size={20} aria-hidden="true" />
              </div>
              <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                {t('securityCenter.changePasswordSection')}
              </h2>
            </div>

            {isDemo ? (
              <div className="flex items-center gap-2 rounded-xl px-3.5 py-3 text-xs border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)]">
                <Lock size={14} className="shrink-0" aria-hidden="true" />
                <span>{t('securityCenter.demoSecurityLocked')}</span>
              </div>
            ) : (
              <form
                onSubmit={handleChangePassword}
                className="flex flex-col gap-4"
              >
                {passwordError !== null && (
                  <div
                    role="alert"
                    className="rounded-xl px-3.5 py-2.5 text-xs border"
                    style={{
                      background: 'var(--fmkal-accent-danger-soft)',
                      borderColor: 'var(--fmkal-accent-danger)',
                      color: 'var(--fmkal-text-primary)',
                    }}
                  >
                    {passwordError}
                  </div>
                )}

                {passwordSuccess !== null && (
                  <div
                    role="status"
                    className="rounded-xl px-3.5 py-2.5 text-xs border flex items-center gap-2"
                    style={{
                      background: 'var(--fmkal-accent-emerald-soft)',
                      borderColor: 'var(--fmkal-accent-emerald)',
                      color: 'var(--fmkal-text-primary)',
                    }}
                  >
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>{passwordSuccess}</span>
                  </div>
                )}

                <GlassInput
                  type={showCurrentPassword ? 'text' : 'password'}
                  label={t('securityCenter.currentPassword')}
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    if (passwordError) setPasswordError(null);
                    if (passwordSuccess) setPasswordSuccess(null);
                  }}
                  leftIcon={<Lock size={15} />}
                  autoComplete="current-password"
                  required
                  disabled={isChangingPassword}
                  rightSlot={
                    <button
                      type="button"
                      className="p-1 text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                      onClick={() => setShowCurrentPassword((prev) => !prev)}
                      aria-label={t('securityCenter.currentPassword')}
                    >
                      {showCurrentPassword ? (
                        <EyeOff size={15} />
                      ) : (
                        <Eye size={15} />
                      )}
                    </button>
                  }
                />

                <GlassInput
                  type={showNewPassword ? 'text' : 'password'}
                  label={t('securityCenter.newPassword')}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    if (passwordError) setPasswordError(null);
                    if (passwordSuccess) setPasswordSuccess(null);
                  }}
                  leftIcon={<KeyRound size={15} />}
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  required
                  disabled={isChangingPassword}
                  rightSlot={
                    <button
                      type="button"
                      className="p-1 text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                      onClick={() => setShowNewPassword((prev) => !prev)}
                      aria-label={t('securityCenter.newPassword')}
                    >
                      {showNewPassword ? (
                        <EyeOff size={15} />
                      ) : (
                        <Eye size={15} />
                      )}
                    </button>
                  }
                />

                <div className="flex justify-end pt-1">
                  <GlassButton
                    type="submit"
                    variant="primary"
                    loading={isChangingPassword}
                  >
                    {t('common.save')}
                  </GlassButton>
                </div>
              </form>
            )}
          </div>
        </AmbientGlowCard>
      </div>

      {/* Active Sessions Card */}
      <AmbientGlowCard glow="blue" padding="lg">
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center border shrink-0"
              style={{
                background: 'var(--fmkal-surface-glass-strong)',
                borderColor: 'var(--fmkal-border-glass)',
                color: 'var(--fmkal-glow-blue)',
              }}
            >
              <Monitor size={20} aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
              {t('securityCenter.sessionsSection')}
            </h2>
          </div>

          {sessionsError !== null && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2.5 text-xs border"
              style={{
                background: 'var(--fmkal-accent-danger-soft)',
                borderColor: 'var(--fmkal-accent-danger)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              {sessionsError}
            </div>
          )}

          {sessionsLoading ? (
            <p className="text-sm text-[var(--fmkal-text-muted)] py-4">
              {t('common.loading')}
            </p>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-[var(--fmkal-text-muted)] py-4">
              {t('securityCenter.noSessions')}
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-[var(--fmkal-surface-divider)]">
              {sessions.map((session) => (
                <li
                  key={session.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <Monitor
                      size={18}
                      className="mt-0.5 shrink-0 text-[var(--fmkal-text-secondary)]"
                      aria-hidden="true"
                    />
                    <div className="flex flex-col gap-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                          {session.deviceName}
                        </span>
                        {session.isCurrent && (
                          <span
                            className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold border"
                            style={{
                              background: 'var(--fmkal-accent-emerald-soft)',
                              borderColor: 'var(--fmkal-accent-emerald)',
                              color: 'var(--fmkal-accent-emerald)',
                            }}
                          >
                            {t('securityCenter.currentDevice')}
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-[var(--fmkal-text-secondary)]">
                        {session.ipAddress} · {formatDateTime(session.createdAt)}
                      </span>
                    </div>
                  </div>

                  {!session.isCurrent && (
                    <GlassButton
                      variant="danger"
                      size="sm"
                      loading={revokingSessionId === session.id}
                      leftIcon={<Trash2 size={14} />}
                      onClick={() => void handleRevokeSession(session.id)}
                    >
                      {t('securityCenter.revokeSession')}
                    </GlassButton>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </AmbientGlowCard>

      {/* Login & Security History Card */}
      <AmbientGlowCard glow="teal" padding="lg">
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center border shrink-0"
              style={{
                background: 'var(--fmkal-surface-glass-strong)',
                borderColor: 'var(--fmkal-border-glass)',
                color: 'var(--fmkal-glow-teal)',
              }}
            >
              <History size={20} aria-hidden="true" />
            </div>
            <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
              {t('securityCenter.loginHistorySection')}
            </h2>
          </div>

          {historyError !== null && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2.5 text-xs border"
              style={{
                background: 'var(--fmkal-accent-danger-soft)',
                borderColor: 'var(--fmkal-accent-danger)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              {historyError}
            </div>
          )}

          {historyLoading ? (
            <p className="text-sm text-[var(--fmkal-text-muted)] py-4">
              {t('common.loading')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--fmkal-surface-divider)] text-xs uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                    <th scope="col" className="py-2.5 pr-4 font-medium">
                      {t('securityCenter.actionColumn')}
                    </th>
                    <th scope="col" className="py-2.5 px-4 font-medium">
                      {t('securityCenter.ipColumn')}
                    </th>
                    <th scope="col" className="py-2.5 pl-4 font-medium">
                      {t('securityCenter.dateColumn')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                  {history.map((item) => (
                    <tr key={item.id}>
                      <td className="py-3 pr-4 font-medium text-[var(--fmkal-text-primary)]">
                        {item.action}
                      </td>
                      <td className="py-3 px-4 text-[var(--fmkal-text-secondary)] font-mono text-xs">
                        {item.ipAddress ?? '—'}
                      </td>
                      <td className="py-3 pl-4 text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                        {formatDateTime(item.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </AmbientGlowCard>

      {/* Cyber-Glass Modal for Enable / Disable 2FA */}
      <CyberGlassModal
        open={twoFactorMode !== null}
        onClose={handleCloseTwoFactorModal}
        closeAriaLabel={t('common.close')}
        state={otpModalState}
        maxWidth="md"
        title={
          twoFactorMode === 'enable'
            ? t('securityCenter.enable2fa')
            : t('securityCenter.disable2fa')
        }
        subtitle={
          twoFactorMode === 'enable'
            ? t('securityCenter.enterCodeToEnable')
            : t('security.otpPrompt')
        }
        headerIcon={
          otpModalState === 'verified' ? (
            <CheckCircle2 size={20} />
          ) : (
            <ShieldCheck size={20} />
          )
        }
        footer={
          <div className="w-full flex items-center justify-between gap-3">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={handleCloseTwoFactorModal}
              disabled={otpModalState === 'verifying'}
            >
              {otpModalState === 'verified'
                ? t('common.close')
                : t('common.cancel')}
            </GlassButton>

            {otpModalState !== 'verified' && (
              <GlassButton
                variant={twoFactorMode === 'disable' ? 'danger' : 'primary'}
                size="sm"
                loading={otpModalState === 'verifying'}
                disabled={otpCode.length !== 6}
                onClick={() => void handleSubmit2faCode(otpCode)}
              >
                {otpModalState === 'verifying'
                  ? t('security.verifying')
                  : twoFactorMode === 'enable'
                    ? t('common.enable')
                    : t('common.disable')}
              </GlassButton>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-5 py-1">
          {twoFactorMode === 'enable' && totpSetup !== null && (
            <div className="flex flex-col gap-3">
              <div
                className="rounded-2xl p-3.5 border text-xs flex items-start gap-2.5"
                style={{
                  background: totpSetup.emailSent
                    ? 'var(--fmkal-accent-emerald-soft)'
                    : 'var(--fmkal-accent-warning-soft)',
                  borderColor: totpSetup.emailSent
                    ? 'var(--fmkal-accent-emerald)'
                    : 'var(--fmkal-accent-warning)',
                  color: 'var(--fmkal-text-primary)',
                }}
              >
                <Mail size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
                <div className="flex flex-col gap-1">
                  <span>
                    {totpSetup.emailSent
                      ? `${t('securityCenter.emailCodeSent')}${totpSetup.maskedEmail ? ` (${totpSetup.maskedEmail})` : ''}`
                      : t('securityCenter.smtpNotConfigured2fa')}
                  </span>
                </div>
              </div>

              <details className="rounded-2xl p-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-xs">
                <summary className="cursor-pointer font-medium text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] select-none">
                  {t('securityCenter.secretKeyLabel')}
                </summary>
                <div className="mt-3 flex flex-col gap-2.5">
                  <div className="flex items-center justify-end">
                    <GlassButton
                      variant="glass"
                      size="sm"
                      onClick={() => void handleCopySecret()}
                      leftIcon={
                        copiedSecret ? <Check size={13} /> : <Copy size={13} />
                      }
                      aria-label={t('securityCenter.secretKeyLabel')}
                    >
                      {copiedSecret ? t('common.confirm') : 'Kopyala'}
                    </GlassButton>
                  </div>
                  <code className="block w-full rounded-xl px-3 py-2 text-xs font-mono tracking-wider break-all bg-[var(--fmkal-surface-glass-strong)] text-[var(--fmkal-accent-electric)] border border-[var(--fmkal-border-subtle)]">
                    {totpSetup.secret}
                  </code>
                </div>
              </details>
            </div>
          )}

          {twoFactorMode === 'disable' && disableEmailInfo !== null && (
            <div
              className="rounded-2xl p-3.5 border text-xs flex items-start gap-2.5"
              style={{
                background: disableEmailInfo.emailSent
                  ? 'var(--fmkal-accent-emerald-soft)'
                  : 'var(--fmkal-accent-warning-soft)',
                borderColor: disableEmailInfo.emailSent
                  ? 'var(--fmkal-accent-emerald)'
                  : 'var(--fmkal-accent-warning)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              <Mail size={15} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {disableEmailInfo.emailSent
                  ? `${t('securityCenter.emailCodeSent')}${disableEmailInfo.maskedEmail ? ` (${disableEmailInfo.maskedEmail})` : ''}`
                  : t('securityCenter.smtpNotConfigured2fa')}
              </span>
            </div>
          )}

          {twoFactorMode === 'disable' && (
            <div className="space-y-1.5">
              <label
                htmlFor="disable-2fa-password"
                className="block text-xs font-medium text-[var(--fmkal-text-secondary)]"
              >
                {t('securityCenter.currentPassword')}
              </label>
              <input
                id="disable-2fa-password"
                type="password"
                autoComplete="current-password"
                value={disable2faPassword}
                onChange={(e) => {
                  setDisable2faPassword(e.target.value);
                  if (otpModalState === 'error') {
                    setOtpModalState('default');
                    setOtpModalError(null);
                  }
                }}
                disabled={
                  otpModalState === 'verifying' || otpModalState === 'verified'
                }
                className="w-full rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-glass-strong)] text-[var(--fmkal-text-primary)] border border-[var(--fmkal-border-subtle)] focus:outline-none focus:border-[var(--fmkal-accent-electric)]"
                placeholder="••••••••"
              />
            </div>
          )}

          <div className="flex flex-col items-center gap-3">
            <OtpCodeInput
              length={6}
              value={otpCode}
              onChange={(nextValue) => {
                setOtpCode(nextValue);
                if (otpModalState === 'error') {
                  setOtpModalState('default');
                  setOtpModalError(null);
                }
              }}
              onComplete={(completedCode) => {
                void handleSubmit2faCode(completedCode);
              }}
              disabled={
                otpModalState === 'verifying' || otpModalState === 'verified'
              }
              invalid={otpModalState === 'error'}
              autoFocus
              groupAriaLabel={t('securityCenter.twoFactorSection')}
              getDigitAriaLabel={(digit, total) =>
                `${t('securityCenter.twoFactorSection')} ${digit}/${total}`
              }
            />

            {otpModalState === 'verifying' && (
              <p
                role="status"
                className="text-xs text-[var(--fmkal-accent-electric)]"
              >
                {t('security.verifying')}
              </p>
            )}

            {otpModalState === 'verified' && (
              <p
                role="status"
                className="text-xs text-[var(--fmkal-accent-emerald)] flex items-center gap-1.5"
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>{t('security.verifiedSuccess')}</span>
              </p>
            )}

            {otpModalState !== 'verified' && (
              <button
                type="button"
                disabled={resendingCode || otpModalState === 'verifying'}
                onClick={() => void handleResend2faEmail()}
                className="text-xs font-medium text-[var(--fmkal-accent-electric)] hover:underline disabled:opacity-50 cursor-pointer"
              >
                {t('auth.resendCode')}
              </button>
            )}

            {resendInfoMsg !== null && (
              <p
                role="status"
                className="text-xs text-[var(--fmkal-accent-emerald)] text-center"
              >
                {resendInfoMsg}
              </p>
            )}

            {otpModalError !== null && (
              <p
                role="alert"
                className="text-xs text-[var(--fmkal-accent-danger)] text-center"
              >
                {otpModalError}
              </p>
            )}
          </div>
        </div>
      </CyberGlassModal>
    </div>
  );
}
