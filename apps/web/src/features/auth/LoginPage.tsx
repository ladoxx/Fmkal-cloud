import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Languages,
  Lock,
  LogIn,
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
import { isApiError } from '../../lib/apiClient';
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
  const isVerifyingOtpRef = useRef<boolean>(false);

  useEffect(() => {
    return subscribeThemeChange((nextTheme) => {
      setTheme(nextTheme);
    });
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
    setOtpModalState('default');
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
    </div>
  );
}
