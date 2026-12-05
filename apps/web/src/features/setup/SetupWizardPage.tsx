import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  EyeOff,
  Folder,
  HardDrive,
  KeyRound,
  Languages,
  Lock,
  Mail,
  Moon,
  ShieldCheck,
  Sun,
  User,
} from 'lucide-react';
import type {
  SetupCompleteRequest,
  SetupVerifyTokenRequest,
} from '@fmkal/shared';
import {
  CyberGlassModal,
  GlassButton,
  GlassInput,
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

type WizardStep = 0 | 1 | 2;
type SetupStoragePoolType = 'LOCAL_FOLDER' | 'EXTERNAL_SSD';

const DEFAULT_LOCAL_PATH = '/mnt/fmkal/main';
const DEFAULT_SSD_PATH = '/mnt/fmkal-storage';

export function SetupWizardPage() {
  const { t, i18n } = useTranslation();
  const { markInitialized } = useAuth();

  const [theme, setTheme] = useState<ThemeId>(() => getStoredTheme());
  const [locale, setLocale] = useState<SupportedLocale>(() => getAppLocale());

  const [step, setStep] = useState<WizardStep>(0);
  const [modalState, setModalState] = useState<CyberGlassModalState>('default');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Step 0
  const [setupToken, setSetupToken] = useState<string>('');

  // Step 1
  const [username, setUsername] = useState<string>('');
  const [email, setEmail] = useState<string>('');
  const [displayName, setDisplayName] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);

  // Step 2
  const [masterApprovalPin, setMasterApprovalPin] = useState<string>('');
  const [showMasterPin, setShowMasterPin] = useState<boolean>(false);
  const [storagePoolType, setStoragePoolType] =
    useState<SetupStoragePoolType>('LOCAL_FOLDER');
  const [storagePoolName, setStoragePoolName] = useState<string>('');
  const [storageMountPath, setStorageMountPath] =
    useState<string>(DEFAULT_LOCAL_PATH);

  const handleSelectStoragePoolType = (nextType: SetupStoragePoolType): void => {
    setStoragePoolType(nextType);
    if (nextType === 'LOCAL_FOLDER' && storageMountPath === DEFAULT_SSD_PATH) {
      setStorageMountPath(DEFAULT_LOCAL_PATH);
    } else if (
      nextType === 'EXTERNAL_SSD' &&
      storageMountPath === DEFAULT_LOCAL_PATH
    ) {
      setStorageMountPath(DEFAULT_SSD_PATH);
    }
  };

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

  const handleVerifyToken = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = setupToken.trim();
    if (!trimmed) {
      setModalState('error');
      setErrorMessage(t('setup.invalidSetupToken'));
      return;
    }

    setErrorMessage(null);
    setModalState('verifying');
    setIsSubmitting(true);

    try {
      const payload: SetupVerifyTokenRequest = { setupToken: trimmed };
      await apiRequest<unknown>('/setup/verify-token', {
        method: 'POST',
        body: payload,
        skipAuthRefresh: true,
        skipAuthHeader: true,
      });
      setModalState('default');
      setStep(1);
    } catch (error: unknown) {
      setModalState('error');
      setErrorMessage(resolveError(error, t('setup.invalidSetupToken')));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleNextToStorage = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!username.trim() || !email.trim() || !displayName.trim()) {
      setModalState('error');
      setErrorMessage(t('setup.errors.requiredFields'));
      return;
    }
    if (password.length < 8) {
      setModalState('error');
      setErrorMessage(t('setup.errors.passwordTooShort'));
      return;
    }
    setErrorMessage(null);
    setModalState('default');
    setStep(2);
  };

  const handleCompleteSetup = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (masterApprovalPin.length < 6) {
      setModalState('error');
      setErrorMessage(t('setup.errors.masterPinTooShort'));
      return;
    }
    if (!storagePoolName.trim() || !storageMountPath.trim()) {
      setModalState('error');
      setErrorMessage(t('setup.errors.requiredFields'));
      return;
    }

    setErrorMessage(null);
    setModalState('verifying');
    setIsSubmitting(true);

    try {
      const payload: SetupCompleteRequest = {
        setupToken: setupToken.trim(),
        username: username.trim(),
        email: email.trim(),
        displayName: displayName.trim(),
        password,
        masterApprovalPin,
        storagePoolName: storagePoolName.trim(),
        storagePoolType,
        storageMountPath: storageMountPath.trim(),
      };

      await apiRequest<unknown>('/setup/complete', {
        method: 'POST',
        body: payload,
        skipAuthRefresh: true,
        skipAuthHeader: true,
      });

      setModalState('verified');
      setSuccessMessage(t('setup.setupSuccess'));
      markInitialized();
    } catch (error: unknown) {
      setModalState('error');
      setErrorMessage(resolveError(error, t('common.errorGeneric')));
    } finally {
      setIsSubmitting(false);
    }
  };

  const stepItems: ReadonlyArray<{
    readonly index: WizardStep;
    readonly label: string;
  }> = [
    { index: 0, label: t('setup.stepToken') },
    { index: 1, label: t('setup.stepSuperAdmin') },
    { index: 2, label: t('setup.stepStoragePool') },
  ];

  return (
    <div className="min-h-screen relative flex flex-col">
      <div className="fixed top-4 right-4 z-[1010] flex items-center gap-2">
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

      <CyberGlassModal
        open
        closeOnBackdropClick={false}
        closeOnEscape={false}
        maxWidth="lg"
        state={modalState}
        title={t('setup.wizardTitle')}
        subtitle={t('setup.welcomeSubtitle')}
        headerIcon={<ShieldCheck size={20} />}
        footer={
          <div className="w-full flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <Lock size={13} aria-hidden="true" />
              {t('security.securedE2e')}
            </span>
            <span>
              {t('brand.cloud')} • v
              {typeof __FMKAL_APP_VERSION__ === 'string'
                ? __FMKAL_APP_VERSION__
                : '2.0.0.0'}
            </span>
          </div>
        }
      >
        <div className="flex flex-col gap-5">
          {/* Step Progress Indicator */}
          <nav aria-label={t('setup.wizardTitle')}>
            <ol className="grid grid-cols-3 gap-2">
              {stepItems.map((item) => {
                const isActive = step === item.index;
                const isDone = step > item.index || modalState === 'verified';
                return (
                  <li
                    key={item.index}
                    aria-current={isActive ? 'step' : undefined}
                    className="flex items-center gap-2 rounded-xl px-3 py-2 border text-xs font-medium transition-colors"
                    style={{
                      borderColor: isActive
                        ? 'var(--fmkal-cyber-electric)'
                        : isDone
                          ? 'var(--fmkal-accent-emerald)'
                          : 'var(--fmkal-border-glass)',
                      background: isActive
                        ? 'var(--fmkal-accent-electric-soft)'
                        : isDone
                          ? 'var(--fmkal-accent-emerald-soft)'
                          : 'var(--fmkal-surface-input)',
                      color: isActive
                        ? 'var(--fmkal-text-primary)'
                        : isDone
                          ? 'var(--fmkal-accent-emerald)'
                          : 'var(--fmkal-text-secondary)',
                    }}
                  >
                    <span className="shrink-0">
                      {isDone ? (
                        <CheckCircle2 size={14} aria-hidden="true" />
                      ) : (
                        `${item.index + 1}.`
                      )}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </li>
                );
              })}
            </ol>
          </nav>

          {errorMessage !== null && (
            <div
              role="alert"
              className="rounded-xl px-4 py-3 text-sm border"
              style={{
                background: 'var(--fmkal-accent-danger-soft)',
                borderColor: 'var(--fmkal-accent-danger)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              {errorMessage}
            </div>
          )}

          {successMessage !== null && (
            <div
              role="status"
              className="rounded-xl px-4 py-3 text-sm border flex items-center gap-2"
              style={{
                background: 'var(--fmkal-accent-emerald-soft)',
                borderColor: 'var(--fmkal-accent-emerald)',
                color: 'var(--fmkal-text-primary)',
              }}
            >
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Step 0: Setup Token Verification */}
          {step === 0 && (
            <form onSubmit={handleVerifyToken} className="flex flex-col gap-4">
              <GlassInput
                label={t('setup.tokenLabel')}
                placeholder={t('setup.tokenPlaceholder')}
                helperText={t('setup.tokenHelp')}
                value={setupToken}
                onChange={(e) => {
                  setSetupToken(e.target.value);
                  if (modalState === 'error') {
                    setModalState('default');
                    setErrorMessage(null);
                  }
                }}
                leftIcon={<KeyRound size={16} />}
                autoComplete="off"
                required
                disabled={isSubmitting}
              />

              <div className="flex justify-end pt-2">
                <GlassButton
                  type="submit"
                  variant="primary"
                  loading={isSubmitting}
                  rightIcon={<ArrowRight size={16} />}
                >
                  {isSubmitting ? t('security.verifying') : t('setup.verifyToken')}
                </GlassButton>
              </div>
            </form>
          )}

          {/* Step 1: Super Admin Account */}
          {step === 1 && (
            <form
              onSubmit={handleNextToStorage}
              className="flex flex-col gap-4"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <GlassInput
                  label={t('setup.usernameLabel')}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  leftIcon={<User size={16} />}
                  autoComplete="username"
                  minLength={3}
                  maxLength={32}
                  required
                />

                <GlassInput
                  label={t('setup.displayNameLabel')}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  leftIcon={<User size={16} />}
                  autoComplete="name"
                  minLength={2}
                  maxLength={80}
                  required
                />
              </div>

              <GlassInput
                type="email"
                label={t('setup.emailLabel')}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                leftIcon={<Mail size={16} />}
                autoComplete="email"
                maxLength={255}
                required
              />

              <GlassInput
                type={showPassword ? 'text' : 'password'}
                label={t('setup.passwordLabel')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                leftIcon={<Lock size={16} />}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
                rightSlot={
                  <button
                    type="button"
                    className="p-1 text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={t('setup.passwordLabel')}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
              />

              <div className="flex items-center justify-between pt-2">
                <GlassButton
                  type="button"
                  variant="glass"
                  leftIcon={<ArrowLeft size={16} />}
                  onClick={() => {
                    setErrorMessage(null);
                    setModalState('default');
                    setStep(0);
                  }}
                >
                  {t('common.back')}
                </GlassButton>

                <GlassButton
                  type="submit"
                  variant="primary"
                  rightIcon={<ArrowRight size={16} />}
                >
                  {t('common.next')}
                </GlassButton>
              </div>
            </form>
          )}

          {/* Step 2: Master Approval PIN & External Storage Pool */}
          {step === 2 && (
            <form
              onSubmit={handleCompleteSetup}
              className="flex flex-col gap-4"
            >
              <GlassInput
                type={showMasterPin ? 'text' : 'password'}
                label={t('setup.masterPinLabel')}
                helperText={t('setup.masterPinHelp')}
                value={masterApprovalPin}
                onChange={(e) => setMasterApprovalPin(e.target.value)}
                leftIcon={<ShieldCheck size={16} />}
                autoComplete="new-password"
                minLength={6}
                maxLength={128}
                required
                disabled={isSubmitting}
                rightSlot={
                  <button
                    type="button"
                    className="p-1 text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                    onClick={() => setShowMasterPin((prev) => !prev)}
                    aria-label={t('setup.masterPinLabel')}
                  >
                    {showMasterPin ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                }
              />

              {/* Storage Pool Type Selector: Local Folder vs External SSD */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('setup.storageTypeLabel')}
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => handleSelectStoragePoolType('LOCAL_FOLDER')}
                    className="flex items-start gap-3 rounded-xl p-3 border text-left transition-all cursor-pointer"
                    style={{
                      borderColor:
                        storagePoolType === 'LOCAL_FOLDER'
                          ? 'var(--fmkal-cyber-electric)'
                          : 'var(--fmkal-border-glass)',
                      background:
                        storagePoolType === 'LOCAL_FOLDER'
                          ? 'var(--fmkal-accent-electric-soft)'
                          : 'var(--fmkal-surface-input)',
                    }}
                  >
                    <Folder
                      size={18}
                      className="shrink-0 mt-0.5"
                      style={{
                        color:
                          storagePoolType === 'LOCAL_FOLDER'
                            ? 'var(--fmkal-cyber-electric)'
                            : 'var(--fmkal-text-muted)',
                      }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--fmkal-text-primary)]">
                        {t('setup.storageTypeLocal')}
                      </div>
                      <div className="text-[11px] text-[var(--fmkal-text-muted)] mt-0.5">
                        {t('setup.storageTypeLocalDesc')}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => handleSelectStoragePoolType('EXTERNAL_SSD')}
                    className="flex items-start gap-3 rounded-xl p-3 border text-left transition-all cursor-pointer"
                    style={{
                      borderColor:
                        storagePoolType === 'EXTERNAL_SSD'
                          ? 'var(--fmkal-cyber-electric)'
                          : 'var(--fmkal-border-glass)',
                      background:
                        storagePoolType === 'EXTERNAL_SSD'
                          ? 'var(--fmkal-accent-electric-soft)'
                          : 'var(--fmkal-surface-input)',
                    }}
                  >
                    <HardDrive
                      size={18}
                      className="shrink-0 mt-0.5"
                      style={{
                        color:
                          storagePoolType === 'EXTERNAL_SSD'
                            ? 'var(--fmkal-cyber-electric)'
                            : 'var(--fmkal-text-muted)',
                      }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--fmkal-text-primary)]">
                        {t('setup.storageTypeExternal')}
                      </div>
                      <div className="text-[11px] text-[var(--fmkal-text-muted)] mt-0.5">
                        {t('setup.storageTypeExternalDesc')}
                      </div>
                    </div>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <GlassInput
                  label={t('setup.storageNameLabel')}
                  placeholder={
                    storagePoolType === 'LOCAL_FOLDER'
                      ? t('setup.storageNamePlaceholderLocal')
                      : t('setup.storageNamePlaceholderExternal')
                  }
                  value={storagePoolName}
                  onChange={(e) => setStoragePoolName(e.target.value)}
                  leftIcon={
                    storagePoolType === 'LOCAL_FOLDER' ? (
                      <Folder size={16} />
                    ) : (
                      <HardDrive size={16} />
                    )
                  }
                  minLength={2}
                  maxLength={80}
                  required
                  disabled={isSubmitting}
                />

                <GlassInput
                  label={
                    storagePoolType === 'LOCAL_FOLDER'
                      ? t('setup.storageFolderPathLabel')
                      : t('setup.storagePathLabel')
                  }
                  helperText={
                    storagePoolType === 'LOCAL_FOLDER'
                      ? t('setup.storageFolderPathHelp')
                      : t('setup.storagePathHelp')
                  }
                  value={storageMountPath}
                  onChange={(e) => setStorageMountPath(e.target.value)}
                  leftIcon={
                    storagePoolType === 'LOCAL_FOLDER' ? (
                      <Folder size={16} />
                    ) : (
                      <HardDrive size={16} />
                    )
                  }
                  maxLength={512}
                  required
                  disabled={isSubmitting}
                />
              </div>

              <div className="flex items-center justify-between pt-2">
                <GlassButton
                  type="button"
                  variant="glass"
                  leftIcon={<ArrowLeft size={16} />}
                  disabled={isSubmitting}
                  onClick={() => {
                    setErrorMessage(null);
                    setModalState('default');
                    setStep(1);
                  }}
                >
                  {t('common.back')}
                </GlassButton>

                <GlassButton
                  type="submit"
                  variant="emerald"
                  loading={isSubmitting}
                  rightIcon={<CheckCircle2 size={16} />}
                >
                  {isSubmitting
                    ? t('setup.completing')
                    : t('setup.completeSetup')}
                </GlassButton>
              </div>
            </form>
          )}
        </div>
      </CyberGlassModal>
    </div>
  );
}
