import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  Cpu,
  Crown,
  HardDrive,
  Languages,
  LogOut,
  Moon,
  Settings,
  Shield,
  ShieldCheck,
  Sun,
  User as UserIcon,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  applyTheme,
  getStoredTheme,
  subscribeThemeChange,
} from '../../design-system';
import type { ThemeId } from '../../design-system';
import { SUPPORTED_LOCALES, getAppLocale, setAppLocale } from '../../i18n';
import type { SupportedLocale } from '../../i18n';
import { useAuth } from '../../stores/authStore';
import { SecurityCenterPage } from '../security/SecurityCenterPage';
import { ActivityCenterPage } from '../activity/ActivityCenterPage';
import { AdminPanelPage } from '../admin/AdminPanelPage';
import { BillingPlansPage } from '../billing/BillingPlansPage';
import { SystemMonitorPage } from '../system/SystemMonitorPage';

export type ControlHubTab =
  | 'settings'
  | 'billing'
  | 'security'
  | 'activity'
  | 'storage'
  | 'admin'
  | 'system';

export interface ControlHubPageProps {
  readonly initialTab?: ControlHubTab;
  readonly onTabChange?: (tab: ControlHubTab) => void;
  readonly onLogout?: () => void;
}

export function ControlHubPage({
  initialTab = 'settings',
  onTabChange,
  onLogout,
}: ControlHubPageProps) {
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  const isAdmin =
    user?.role === UserRole.SUPER_ADMIN || user?.role === UserRole.ADMIN;

  const [activeTab, setActiveTab] = useState<ControlHubTab>(initialTab);
  const [theme, setTheme] = useState<ThemeId>(() => getStoredTheme());
  const locale: SupportedLocale = SUPPORTED_LOCALES.includes(
    i18n.language as SupportedLocale,
  )
    ? (i18n.language as SupportedLocale)
    : getAppLocale();

  useEffect(() => {
    return subscribeThemeChange((nextTheme) => {
      setTheme(nextTheme);
    });
  }, []);

  const handleSelectTheme = (next: ThemeId): void => {
    setTheme(next);
    applyTheme(next);
  };

  const handleSelectLocale = (next: SupportedLocale): void => {
    void setAppLocale(next);
  };

  const tabs: ReadonlyArray<{
    readonly id: ControlHubTab;
    readonly label: string;
    readonly icon: React.ReactNode;
  }> = [
    { id: 'settings', label: t('nav.settings'), icon: <Settings size={15} /> },
    { id: 'billing', label: t('nav.billing'), icon: <Crown size={15} /> },
    { id: 'security', label: t('nav.security'), icon: <ShieldCheck size={15} /> },
    { id: 'activity', label: t('activity.title'), icon: <Activity size={15} /> },
    ...(isAdmin
      ? [
          {
            id: 'storage' as const,
            label: t('admin.storageTab'),
            icon: <HardDrive size={15} />,
          },
          { id: 'admin' as const, label: t('nav.admin'), icon: <Shield size={15} /> },
          { id: 'system' as const, label: t('system.title'), icon: <Cpu size={15} /> },
        ]
      : []),
  ];

  const resolvedTab: ControlHubTab =
    !isAdmin &&
    (activeTab === 'admin' || activeTab === 'system' || activeTab === 'storage')
      ? 'settings'
      : activeTab;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2 p-2 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] backdrop-blur-xl">
        {tabs.map((tab) => (
          <GlassButton
            key={tab.id}
            variant={resolvedTab === tab.id ? 'primary' : 'ghost'}
            size="sm"
            leftIcon={tab.icon}
            onClick={() => {
              setActiveTab(tab.id);
              onTabChange?.(tab.id);
            }}
          >
            {tab.label}
          </GlassButton>
        ))}
      </div>

      {resolvedTab === 'billing' ? (
        <BillingPlansPage />
      ) : resolvedTab === 'security' ? (
        <SecurityCenterPage />
      ) : resolvedTab === 'activity' ? (
        <ActivityCenterPage />
      ) : resolvedTab === 'storage' && isAdmin ? (
        <AdminPanelPage initialTab="storage" />
      ) : resolvedTab === 'admin' && isAdmin ? (
        <AdminPanelPage
          initialTab={
            user?.role === UserRole.SUPER_ADMIN ? 'overview' : 'users'
          }
        />
      ) : resolvedTab === 'system' && isAdmin ? (
        <SystemMonitorPage />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <AmbientGlowCard glow="cyan" padding="lg">
            <div className="flex items-center gap-3 mb-4">
              <UserIcon size={18} className="text-[var(--fmkal-glow-cyan)]" />
              <h2 className="text-base font-semibold">{t('nav.settings')}</h2>
            </div>
            {user && (
              <div className="flex flex-col gap-2 text-sm text-[var(--fmkal-text-secondary)]">
                <div>
                  <span className="text-[var(--fmkal-text-muted)]">{t('admin.displayName')}: </span>
                  <span className="text-[var(--fmkal-text-primary)] font-medium">{user.displayName}</span>
                </div>
                <div>
                  <span className="text-[var(--fmkal-text-muted)]">{t('admin.username')}: </span>
                  <span className="text-[var(--fmkal-text-primary)]">@{user.username}</span>
                </div>
                <div>
                  <span className="text-[var(--fmkal-text-muted)]">{t('admin.email')}: </span>
                  <span className="text-[var(--fmkal-text-primary)]">{user.email}</span>
                </div>
                <div>
                  <span className="text-[var(--fmkal-text-muted)]">{t('admin.role')}: </span>
                  <span className="text-[var(--fmkal-text-primary)] font-medium">{user.role}</span>
                </div>
                <div className="pt-3 mt-2 border-t border-[var(--fmkal-surface-divider)]">
                  <GlassButton
                    variant="danger"
                    size="sm"
                    leftIcon={<LogOut size={14} />}
                    onClick={() => {
                      if (onLogout) {
                        onLogout();
                      } else {
                        void logout();
                      }
                    }}
                  >
                    {t('common.logout')}
                  </GlassButton>
                </div>
              </div>
            )}
          </AmbientGlowCard>

          <AmbientGlowCard glow="purple" padding="lg">
            <div className="flex flex-col gap-5">
              <div>
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  {theme === 'dark-glass' ? <Moon size={16} /> : <Sun size={16} />}
                  {t('theme.switchTheme')}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <GlassButton
                    variant={theme === 'dark-glass' ? 'primary' : 'glass'}
                    size="sm"
                    leftIcon={<Moon size={14} />}
                    onClick={() => handleSelectTheme('dark-glass')}
                  >
                    {t('theme.darkGlass')}
                  </GlassButton>
                  <GlassButton
                    variant={theme === 'light-glass' ? 'primary' : 'glass'}
                    size="sm"
                    leftIcon={<Sun size={14} />}
                    onClick={() => handleSelectTheme('light-glass')}
                  >
                    {t('theme.lightGlass')}
                  </GlassButton>
                </div>
              </div>

              <div>
                <h3 className="text-sm font-semibold mb-3 flex items-center gap-2">
                  <Languages size={16} />
                  {t('locale.selectLanguage')}
                </h3>
                <div className="flex flex-wrap gap-2">
                  {SUPPORTED_LOCALES.map((loc) => (
                    <GlassButton
                      key={loc}
                      variant={locale === loc ? 'primary' : 'glass'}
                      size="sm"
                      onClick={() => handleSelectLocale(loc)}
                    >
                      {t(`locale.${loc}`)}
                    </GlassButton>
                  ))}
                </div>
              </div>
            </div>
          </AmbientGlowCard>

          {isAdmin && (
            <AmbientGlowCard glow="emerald" padding="lg" className="md:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <HardDrive
                    size={20}
                    className="mt-0.5 text-[var(--fmkal-accent-emerald)] shrink-0"
                  />
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                      {t('admin.storageCardTitle')}
                    </h3>
                    <p className="text-xs text-[var(--fmkal-text-secondary)] mt-1">
                      {t('admin.storageCardDesc')}
                    </p>
                  </div>
                </div>
                <GlassButton
                  variant="primary"
                  size="sm"
                  leftIcon={<HardDrive size={14} />}
                  onClick={() => {
                    setActiveTab('storage');
                    onTabChange?.('storage');
                  }}
                >
                  {t('admin.storageTab')}
                </GlassButton>
              </div>
            </AmbientGlowCard>
          )}
        </div>
      )}
    </div>
  );
}
