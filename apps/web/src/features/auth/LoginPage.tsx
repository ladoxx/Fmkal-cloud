import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Languages,
  Lock,
  LogIn,
  Mail,
  Moon,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
  OtpCodeInput,
  applyTheme,
  getStoredTheme,
  subscribeThemeChange,
} from '../../design-system';
import type { CyberGlassModalState, ThemeId } from '../../design-system';
import {
  SUPPORTED_LOCALES,
  getAppLocale,
  setAppLocale,
} from '../../i18n';
import type { SupportedLocale } from '../../i18n';
import { apiRequest, isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';

const REMEMBERED_IDENTIFIER_KEY = 'fmkal.remembered_identifier';

function readRememberedIdentifier(): string {
  try {
    return window.localStorage.getItem(REMEMBERED_IDENTIFIER_KEY) ?? '';
  } catch {
    return '';
  }
}

export function LoginPage() {
  const { t, i18n } = useTranslation();
  const { login, verify2fa } = useAuth();

  const [theme, setTheme] = useState<ThemeId>(() => getStoredTheme());
  const [locale, setLocale] = useState<SupportedLocale>(() => getAppLocale());

  const [identifier, setIdentifier] = useState<string>(() =>
    readRememberedIdentifier(),
  );
  const [rememberMe, setRememberMe] = useState<boolean>(
    () => readRememberedIdentifier().length > 0,
  );
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  // 2FA Modal state
  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState<string>('');
  const [otpModalState, setOtpModalState] =
    useState<CyberGlassModalState>('default');
  const [otpError, setOtpError] = useState<string | null>(null);
  const [resendingOtp, setResendingOtp] = useState<boolean>(false);
  const [resendOtpMsg, setResendOtpMsg] = useState<string | null>(null);
  const isVerifyingOtpRef = useRef<boolean>(false);

  // Forgot / Reset Password Modal state
  const [forgotOpen, setForgotOpen] = useState<boolean>(false);
  const [forgotStep, setForgotStep] = useState<'request' | 'reset'>('request');
  const [forgotIdentifier, setForgotIdentifier] = useState<string>('');
  const [resetTokenInput, setResetTokenInput] = useState<string>('');
  const [resetNewPassword, setResetNewPassword] = useState<string>('');
  const [forgotBusy, setForgotBusy] = useState<boolean>(false);
  const [forgotMessage, setForgotMessage] = useState<string | null>(null);
  const [forgotError, setForgotError] = useState<string | null>(null);

  useEffect(() => {
    return subscribeThemeChange((nextTheme) => {
      setTheme(nextTheme);
    });
  }, []);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const tokenFromUrl = params.get('resetToken')?.trim();
      if (tokenFromUrl) {
        setResetTokenInput(tokenFromUrl);
        setForgotStep('reset');
        setForgotOpen(true);
        params.delete('resetToken');
        const nextSearch = params.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      // Ignore URL parsing issues
    }
  }, []);

  const handleToggleTheme = (): void => {
    const next: ThemeId = theme === 'dark-glass' ? 'light-glass' : 'dark-glass';
    applyTheme(next);
  };

  const handleCycleLocale = (): void => {
    const idx = SUPPORTED_LOCALES.indexOf(locale);
    const next = SUPPORTED_LOCALES[(idx + 1) % SUPPORTED_LOCALES.length];
    setLocale(next);
    void setAppLocale(next);
  };

  const resolveError = (error: unknown, fallback: string): string => {
    if (isApiError(error) && i18n.exists(error.messageKey)) {
      return t(error.messageKey, { defaultValue: fallback });
    }
    return fallback;
  };

  const handleLoginSubmit = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier || !password) {
      setLoginError(t('auth.invalidCredentials'));
      return;
    }

    setLoginError(null);
    setIsSubmitting(true);

    try {
      const response = await login({
        identifier: trimmedIdentifier,
        password,
      });

      // Only store non-sensitive username/email when "Remember me" is enabled (never password or tokens)
      try {
        if (rememberMe) {
          window.localStorage.setItem(
            REMEMBERED_IDENTIFIER_KEY,
            trimmedIdentifier,
          );
        } else {
          window.localStorage.removeItem(REMEMBERED_IDENTIFIER_KEY);
        }
      } catch {
        // Ignore storage quota / privacy mode errors
      }

      if (response.requires2fa && response.challengeToken) {
        setChallengeToken(response.challengeToken);
        setOtpCode('');
        setOtpError(null);
        setOtpModalState('default');
      }
    } catch (error: unknown) {
      setLoginError(resolveError(error, t('auth.invalidCredentials')));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifyOtp = async (codeToVerify: string): Promise<void> => {
    if (!challengeToken || codeToVerify.length !== 6) {
      return;
    }
    if (isVerifyingOtpRef.current || otpModalState === 'verified') {
      return;
    }

    isVerifyingOtpRef.current = true;
    setOtpError(null);
    setOtpModalState('verifying');

    try {
      await verify2fa({
        challengeToken,
        code: codeToVerify,
      });
      setOtpModalState('verified');
    } catch (error: unknown) {
      setOtpModalState('error');
      setOtpError(resolveError(error, t('auth.invalidOtp')));
    } finally {
      isVerifyingOtpRef.current = false;
    }
  };

  const handleClose2faModal = (): void => {
    if (otpModalState === 'verifying') {
      return;
    }
    setChallengeToken(null);
    setOtpCode('');
    setOtpError(null);
    setResendOtpMsg(null);
    setOtpModalState('default');
  };

  const handleResend2faOtp = async (): Promise<void> => {
    if (!challengeToken || resendingOtp) {
      return;
    }
    setResendingOtp(true);
    setResendOtpMsg(null);
    setOtpError(null);
    try {
      const res = await apiRequest<{ sent: boolean }>('/auth/resend-2fa', {
        method: 'POST',
        body: { challengeToken },
      });
      if (res.sent) {
        setResendOtpMsg(t('auth.codeResent'));
      } else {
        setOtpError(t('securityCenter.smtpNotConfigured2fa'));
      }
    } catch (error: unknown) {
      setOtpError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setResendingOtp(false);
    }
  };

  const handleOpenForgotModal = (): void => {
    setForgotIdentifier(identifier.trim());
    setForgotStep('request');
    setForgotMessage(null);
    setForgotError(null);
    setForgotOpen(true);
  };

  const handleCloseForgotModal = (): void => {
    if (forgotBusy) {
      return;
    }
    setForgotOpen(false);
    setForgotError(null);
    setForgotMessage(null);
    setResetNewPassword('');
  };

  const handleRequestResetCode = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = forgotIdentifier.trim();
    if (!trimmed) {
      return;
    }
    setForgotBusy(true);
    setForgotError(null);
    setForgotMessage(null);
    try {
      await apiRequest<{ sent: boolean }>('/auth/forgot-password', {
        method: 'POST',
        body: { identifier: trimmed },
      });
      setForgotMessage(t('auth.resetCodeSent'));
      setForgotStep('reset');
    } catch (error: unknown) {
      setForgotError(resolveError(error, t('common.errorGeneric')));
    } finally {
      setForgotBusy(false);
    }
  };

  const handleConfirmResetPassword = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const token = resetTokenInput.trim();
    if (!token || resetNewPassword.length < 8) {
      return;
    }
    setForgotBusy(true);
    setForgotError(null);
    setForgotMessage(null);
    try {
      await apiRequest<{ reset: boolean }>('/auth/reset-password', {
        method: 'POST',
        body: {
          token,
          newPassword: resetNewPassword,
        },
      });
      setForgotMessage(t('auth.resetPasswordSuccess'));
      setResetTokenInput('');
      setResetNewPassword('');
    } catch (error: unknown) {
      setForgotError(resolveError(error, t('errors.invalidToken')));
    } finally {
      setForgotBusy(false);
    }
  };

  return (
    <div className="min-h-screen relative flex flex-col items-center justify-center p-4 md:p-6">
      {/* Top-right Locale & Theme Controls */}
      <div className="fixed top-4 right-4 z-20 flex items-center gap-2">
        <GlassButton
          variant="glass"
          size="sm"
          onClick={handleCycleLocale}
          leftIcon={<Languages size={15} />}
          aria-label={t('locale.selectLanguage')}
        >
          {t(`locale.${locale}`)}
        </GlassButton>

        <GlassButton
          variant="glass"
          size="sm"
          onClick={handleToggleTheme}
          leftIcon={
            theme === 'dark-glass' ? <Sun size={15} /> : <Moon size={15} />
          }
          aria-label={t('theme.switchTheme')}
        >
          {theme === 'dark-glass' ? t('theme.lightGlass') : t('theme.darkGlass')}
        </GlassButton>
      </div>

      {/* Main Glassy Login Card */}
      <div className="relative w-full max-w-md">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-6 -z-10 rounded-[36px] blur-3xl opacity-45"
          style={{
            background:
              'radial-gradient(circle at 50% 35%, var(--fmkal-glow-emerald-soft), transparent 72%)',
          }}
        />
        <AmbientGlowCard glow="emerald" glowIntensity="strong" padding="lg">
          <div className="flex flex-col gap-6">
            <header className="flex flex-col items-center text-center gap-3">
              <img
                src={theme === 'light-glass' ? '/fmkal-logo-light.png' : '/fmkal-logo.png'}
                alt={t('brand.cloud')}
                className="h-14 w-auto object-contain select-none"
              />

              <div className="flex flex-col gap-1">
                <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
                  {t('auth.loginTitle')}
                </h1>
                <p className="text-sm text-[var(--fmkal-text-secondary)]">
                  {t('auth.loginSubtitle')}
                </p>
              </div>
            </header>

            {loginError !== null && (
              <div
                role="alert"
                className="rounded-xl px-4 py-3 text-sm border"
                style={{
                  background: 'var(--fmkal-accent-danger-soft)',
                  borderColor: 'var(--fmkal-accent-danger)',
                  color: 'var(--fmkal-text-primary)',
                }}
              >
                {loginError}
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="flex flex-col gap-4">
              <GlassInput
                label={t('auth.identifierLabel')}
                placeholder={t('auth.identifierPlaceholder')}
                value={identifier}
                onChange={(e) => {
                  setIdentifier(e.target.value);
                  if (loginError) {
                    setLoginError(null);
                  }
                }}
                leftIcon={<User size={16} />}
                autoComplete="username"
                required
                disabled={isSubmitting}
              />

              <GlassInput
                type={showPassword ? 'text' : 'password'}
                label={t('auth.passwordLabel')}
                placeholder={t('auth.passwordPlaceholder')}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (loginError) {
                    setLoginError(null);
                  }
                }}
                leftIcon={<Lock size={16} />}
                autoComplete="current-password"
                required
                disabled={isSubmitting}
                rightSlot={
                  <button
                    type="button"
                    className="p-1 text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={t('auth.passwordLabel')}
                    aria-pressed={showPassword}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
              />

              <div className="flex items-center justify-between gap-2">
                <label className="flex items-center gap-2.5 text-sm text-[var(--fmkal-text-secondary)] select-none cursor-pointer w-fit">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setRememberMe(checked);
                      if (!checked) {
                        try {
                          window.localStorage.removeItem(
                            REMEMBERED_IDENTIFIER_KEY,
                          );
                        } catch {
                          // ignore
                        }
                      }
                    }}
                    disabled={isSubmitting}
                    className="h-4 w-4 rounded accent-[var(--fmkal-accent-emerald)] cursor-pointer"
                  />
                  <span>{t('auth.rememberMe')}</span>
                </label>

                <button
                  type="button"
                  onClick={handleOpenForgotModal}
                  disabled={isSubmitting}
                  className="text-xs font-medium text-[var(--fmkal-accent-electric)] hover:underline cursor-pointer"
                >
                  {t('auth.forgotPassword')}
                </button>
              </div>

              <div className="pt-1">
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={isSubmitting}
                  leftIcon={<LogIn size={17} />}
                >
                  {isSubmitting ? t('auth.signingIn') : t('auth.signIn')}
                </GlassButton>
              </div>
            </form>

            <footer className="flex items-center justify-center gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)] text-xs text-[var(--fmkal-text-muted)]">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>{t('security.securedE2e')}</span>
            </footer>
          </div>
        </AmbientGlowCard>
      </div>

      {/* Cyber-Glass 2FA Verification Modal */}
      <CyberGlassModal
        open={challengeToken !== null}
        onClose={handleClose2faModal}
        closeAriaLabel={t('common.close')}
        state={otpModalState}
        maxWidth="md"
        title={t('auth.twoFactorTitle')}
        subtitle={t('auth.twoFactorSubtitle')}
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
              onClick={handleClose2faModal}
              disabled={otpModalState === 'verifying'}
            >
              {t('common.cancel')}
            </GlassButton>

            <GlassButton
              variant={otpModalState === 'verified' ? 'emerald' : 'primary'}
              size="sm"
              loading={otpModalState === 'verifying'}
              disabled={otpCode.length !== 6 || otpModalState === 'verified'}
              onClick={() => void handleVerifyOtp(otpCode)}
            >
              {otpModalState === 'verifying'
                ? t('security.verifying')
                : otpModalState === 'verified'
                  ? t('security.verifiedSuccess')
                  : t('auth.verifyCode')}
            </GlassButton>
          </div>
        }
      >
        <div className="flex flex-col items-center gap-4 py-2">
          <OtpCodeInput
            length={6}
            value={otpCode}
            onChange={(nextValue) => {
              setOtpCode(nextValue);
              if (otpModalState === 'error') {
                setOtpModalState('default');
                setOtpError(null);
              }
            }}
            onComplete={(completedCode) => {
              void handleVerifyOtp(completedCode);
            }}
            disabled={
              otpModalState === 'verifying' || otpModalState === 'verified'
            }
            invalid={otpModalState === 'error'}
            autoFocus
            groupAriaLabel={t('auth.twoFactorTitle')}
            getDigitAriaLabel={(digit, total) =>
              `${t('auth.twoFactorTitle')} ${digit}/${total}`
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
              disabled={resendingOtp || otpModalState === 'verifying'}
              onClick={() => void handleResend2faOtp()}
              className="text-xs font-medium text-[var(--fmkal-accent-electric)] hover:underline disabled:opacity-50 cursor-pointer"
            >
              {t('auth.resendCode')}
            </button>
          )}

          {resendOtpMsg !== null && (
            <p
              role="status"
              className="text-xs text-[var(--fmkal-accent-emerald)] text-center"
            >
              {resendOtpMsg}
            </p>
          )}

          {otpError !== null && (
            <p
              role="alert"
              className="text-xs text-[var(--fmkal-accent-danger)] text-center"
            >
              {otpError}
            </p>
          )}
        </div>
      </CyberGlassModal>

      {/* Forgot / Reset Password Modal */}
      <CyberGlassModal
        open={forgotOpen}
        onClose={handleCloseForgotModal}
        closeAriaLabel={t('common.close')}
        state={forgotError ? 'error' : forgotMessage ? 'verified' : 'default'}
        maxWidth="md"
        title={t('auth.forgotPasswordTitle')}
        subtitle={t('auth.forgotPasswordSubtitle')}
        headerIcon={
          forgotStep === 'request' ? <Mail size={20} /> : <KeyRound size={20} />
        }
      >
        <div className="flex flex-col gap-4 py-1">
          {forgotMessage !== null && (
            <div
              role="status"
              className="rounded-xl px-3.5 py-2.5 text-xs border flex items-start gap-2"
              style={{
                background: 'var(--fmkal-accent-emerald-soft)',
                borderColor: 'var(--fmkal-accent-emerald)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              <CheckCircle2
                size={15}
                className="shrink-0 mt-0.5 text-[var(--fmkal-accent-emerald)]"
              />
              <span>{forgotMessage}</span>
            </div>
          )}

          {forgotError !== null && (
            <div
              role="alert"
              className="rounded-xl px-3.5 py-2.5 text-xs border"
              style={{
                background: 'var(--fmkal-accent-danger-soft)',
                borderColor: 'var(--fmkal-accent-danger)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              {forgotError}
            </div>
          )}

          {forgotStep === 'request' ? (
            <form
              onSubmit={(e) => void handleRequestResetCode(e)}
              className="flex flex-col gap-3"
            >
              <GlassInput
                label={t('auth.identifierLabel')}
                placeholder={t('auth.identifierPlaceholder')}
                value={forgotIdentifier}
                onChange={(e) => setForgotIdentifier(e.target.value)}
                leftIcon={<User size={15} />}
                required
                disabled={forgotBusy}
              />

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setForgotStep('reset');
                    setForgotError(null);
                  }}
                  className="text-xs text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] underline cursor-pointer"
                >
                  {t('auth.haveResetCode')}
                </button>

                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={forgotBusy}
                  leftIcon={<Mail size={14} />}
                >
                  {t('auth.sendResetCode')}
                </GlassButton>
              </div>
            </form>
          ) : (
            <form
              onSubmit={(e) => void handleConfirmResetPassword(e)}
              className="flex flex-col gap-3"
            >
              <GlassInput
                label={t('auth.resetCodeLabel')}
                placeholder={t('auth.resetCodePlaceholder')}
                value={resetTokenInput}
                onChange={(e) => setResetTokenInput(e.target.value)}
                leftIcon={<KeyRound size={15} />}
                required
                disabled={forgotBusy}
              />

              <GlassInput
                type="password"
                label={t('auth.newPasswordLabel')}
                placeholder={t('auth.newPasswordPlaceholder')}
                value={resetNewPassword}
                onChange={(e) => setResetNewPassword(e.target.value)}
                leftIcon={<Lock size={15} />}
                minLength={8}
                required
                disabled={forgotBusy}
              />

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setForgotStep('request');
                    setForgotError(null);
                  }}
                  className="text-xs text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] underline cursor-pointer"
                >
                  {t('common.back')}
                </button>

                <GlassButton
                  type="submit"
                  variant="emerald"
                  size="sm"
                  loading={forgotBusy}
                  disabled={
                    resetTokenInput.trim().length < 8 ||
                    resetNewPassword.length < 8
                  }
                  leftIcon={<KeyRound size={14} />}
                >
                  {t('auth.resetPasswordSubmit')}
                </GlassButton>
              </div>
            </form>
          )}
        </div>
      </CyberGlassModal>
    </div>
  );
}
