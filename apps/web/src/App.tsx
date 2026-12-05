import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  Calendar,
  Crown,
  FileText,
  FolderKanban,
  Home,
  Image,
  Languages,
  Laptop,
  LayoutGrid,
  Lock,
  LogOut,
  Megaphone,
  MessageSquare,
  Moon,
  Music,
  ScanSearch,
  Search,
  Settings,
  Share2,
  Sun,
  Video,
  X,
} from 'lucide-react';
import type {
  ApiResponse,
  SystemAnnouncementDto,
  SystemHealthStatus,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  FloatingGlassDock,
  GlassButton,
  applyTheme,
  getStoredTheme,
  subscribeThemeChange,
} from './design-system';
import type { FloatingDockNavItem, ThemeId } from './design-system';
import {
  SUPPORTED_LOCALES,
  getAppLocale,
  setAppLocale,
} from './i18n';
import type { SupportedLocale } from './i18n';
import { useAuth } from './stores/authStore';
import { useMusicPlayer } from './stores/musicPlayerStore';
import { SetupWizardPage } from './features/setup/SetupWizardPage';
import { LoginPage } from './features/auth/LoginPage';
import { FileManagerPage } from './features/files/FileManagerPage';
import { DevicesPage } from './features/devices/DevicesPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { CommandSearchModal } from './features/search/CommandSearchModal';
import { NotificationPopover } from './features/notifications/NotificationPopover';
import { SharingCenterPage } from './features/sharing/SharingCenterPage';
import { PublicSharePage } from './features/sharing/PublicSharePage';
import { PublicDeviceSharePage } from './features/devices/PublicDeviceSharePage';
import { PhotosPage } from './features/photos/PhotosPage';
import { revokeCachedThumbnails } from './features/photos/photosApi';
import { clearFileThumbCache } from './features/files/FileManagerPage';
import { VideoCenterPage } from './features/video/VideoCenterPage';
import { MusicPage } from './features/music/MusicPage';
import { FloatingMiniPlayer } from './features/music/FloatingMiniPlayer';
import { EbooksPage } from './features/ebooks/EbooksPage';
import { DocumentCenterPage } from './features/documents/DocumentCenterPage';
import { ProductivityHubPage } from './features/productivity/ProductivityHubPage';
import { ChatPage } from './features/chat/ChatPage';
import { VaultPage } from './features/vault/VaultPage';
import { SmartToolsPage } from './features/storage/SmartToolsPage';
import { ControlHubPage } from './features/settings/ControlHubPage';
import type { ControlHubTab } from './features/settings/ControlHubPage';

interface RouteState {
  readonly activeNav: string;
  readonly controlHubTab: ControlHubTab;
  readonly selectedFolderId: string | null;
}

const VALID_CONTROL_TABS: readonly ControlHubTab[] = [
  'settings',
  'billing',
  'security',
  'activity',
  'storage',
  'admin',
  'system',
];

function isControlHubTab(value: string): value is ControlHubTab {
  return (VALID_CONTROL_TABS as readonly string[]).includes(value);
}

function parseHashRoute(rawHash: string): RouteState {
  const cleaned = rawHash.replace(/^#\/?/, '');
  if (!cleaned) {
    return {
      activeNav: 'dashboard',
      controlHubTab: 'settings',
      selectedFolderId: null,
    };
  }

  const [pathPart, queryPart] = cleaned.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  const query = new URLSearchParams(queryPart ?? '');

  const navSegment = segments[0] === 'cloud' ? (segments[1] ?? 'dashboard') : segments[0];
  const subSegment = segments[0] === 'cloud' ? segments[2] : segments[1];

  if (navSegment === 'settings') {
    const tab: ControlHubTab =
      subSegment && isControlHubTab(subSegment) ? subSegment : 'settings';
    return {
      activeNav: 'settings',
      controlHubTab: tab,
      selectedFolderId: null,
    };
  }

  if (navSegment && isControlHubTab(navSegment)) {
    return {
      activeNav: 'settings',
      controlHubTab: navSegment,
      selectedFolderId: null,
    };
  }

  const folderId = navSegment === 'files' ? query.get('folder') : null;
  return {
    activeNav: navSegment || 'dashboard',
    controlHubTab: 'settings',
    selectedFolderId: folderId,
  };
}

function buildHashRoute(route: RouteState): string {
  if (route.activeNav === 'settings') {
    return route.controlHubTab === 'settings'
      ? '#/cloud/settings'
      : `#/cloud/settings/${route.controlHubTab}`;
  }
  if (route.activeNav === 'files' && route.selectedFolderId) {
    return `#/cloud/files?folder=${encodeURIComponent(route.selectedFolderId)}`;
  }
  return `#/cloud/${route.activeNav}`;
}

function parsePublicShareToken(rawHash: string): string | null {
  const cleaned = rawHash.replace(/^#\/?/, '');
  const [pathPart] = cleaned.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  if (segments[0] === 'public' && segments[1]) {
    return decodeURIComponent(segments[1]);
  }
  return null;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'FM';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function App() {
  const { t, i18n } = useTranslation();
  const { user, initialized, isBootstrapping, isAuthenticated, logout } = useAuth();
  const { currentTrack } = useMusicPlayer();

  const [publicToken, setPublicToken] = useState<string | null>(() =>
    parsePublicShareToken(window.location.hash),
  );
  const [deviceShareToken] = useState<string | null>(() => {
    const token = new URLSearchParams(window.location.search).get('deviceShare');
    return token && token.trim().length > 0 ? token.trim() : null;
  });
  const [route, setRoute] = useState<RouteState>(() =>
    parseHashRoute(window.location.hash),
  );
  const [theme, setTheme] = useState<ThemeId>(() => getStoredTheme());
  const locale: SupportedLocale = SUPPORTED_LOCALES.includes(
    i18n.language as SupportedLocale,
  )
    ? (i18n.language as SupportedLocale)
    : getAppLocale();
  const [health, setHealth] = useState<SystemHealthStatus | null>(null);
  const [searchOpen, setSearchOpen] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [announcement, setAnnouncement] = useState<SystemAnnouncementDto | null>(
    null,
  );
  const [announcementDismissed, setAnnouncementDismissed] =
    useState<boolean>(false);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    let cancelled = false;
    void fetch('/api/v1/health/announcement')
      .then((res) => (res.ok ? res.json() : null))
      .then((payload: ApiResponse<SystemAnnouncementDto> | null) => {
        if (!cancelled && payload?.success && payload.data) {
          setAnnouncement(payload.data);
        }
      })
      .catch(() => {
        // ignore announcement fetch errors
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const { activeNav, controlHubTab, selectedFolderId } = route;

  const updateRoute = useCallback((next: RouteState): void => {
    setRoute(next);
    const nextHash = buildHashRoute(next);
    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  }, []);

  // Listen for browser Back/Forward & manual hash edits
  useEffect(() => {
    const handleHashChange = (): void => {
      setPublicToken(parsePublicShareToken(window.location.hash));
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, []);

  useEffect(() => {
    return subscribeThemeChange((nextTheme) => {
      setTheme(nextTheme);
    });
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    let cancelled = false;
    async function loadHealth(): Promise<void> {
      try {
        const res = await fetch('/api/v1/health');
        if (!res.ok) return;
        const payload = (await res.json()) as ApiResponse<SystemHealthStatus>;
        if (!cancelled && payload.success && payload.data) {
          setHealth(payload.data);
        }
      } catch {
        // Handled by loading/disconnected UI state
      }
    }
    void loadHealth();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  // Close mobile menu drawer on Escape
  useEffect(() => {
    if (!mobileMenuOpen) {
      return;
    }
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [mobileMenuOpen]);

  // Public Remote Device Share links work without authentication
  if (deviceShareToken) {
    return <PublicDeviceSharePage token={deviceShareToken} />;
  }

  // Public Share / File Drop links work without authentication
  if (publicToken) {
    return <PublicSharePage token={publicToken} />;
  }

  if (isBootstrapping) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <AmbientGlowCard glow="emerald" glowIntensity="strong" padding="lg">
          <div className="flex flex-col items-center gap-4 min-w-[220px]">
            <img
              src={theme === 'light-glass' ? '/fmkal-logo-light.png' : '/fmkal-logo.png'}
              alt={t('brand.cloud')}
              className="h-12 w-auto object-contain select-none"
            />
            <div className="w-44 h-1.5 rounded-full overflow-hidden bg-[var(--fmkal-surface-input)]">
              <div className="h-full w-full fmkal-skeleton" />
            </div>
            <p className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
              {t('common.loading')}
            </p>
          </div>
        </AmbientGlowCard>
      </div>
    );
  }

  if (initialized === false) {
    return <SetupWizardPage />;
  }

  if (!isAuthenticated || !user) {
    return <LoginPage />;
  }

  const handleNavigate = (navId: string, folderId?: string | null): void => {
    if (isControlHubTab(navId)) {
      updateRoute({
        activeNav: 'settings',
        controlHubTab: navId,
        selectedFolderId: null,
      });
      return;
    }
    updateRoute({
      activeNav: navId,
      controlHubTab: 'settings',
      selectedFolderId: navId === 'files' ? (folderId ?? null) : null,
    });
  };

  const handleToggleTheme = (): void => {
    const next: ThemeId = theme === 'dark-glass' ? 'light-glass' : 'dark-glass';
    applyTheme(next);
  };

  const handleCycleLocale = (): void => {
    const idx = SUPPORTED_LOCALES.indexOf(locale);
    const next = SUPPORTED_LOCALES[(idx + 1) % SUPPORTED_LOCALES.length];
    void setAppLocale(next);
  };

  const handleLogoutClean = async (): Promise<void> => {
    revokeCachedThumbnails();
    clearFileThumbCache();
    await logout();
  };

  const dockActiveNav =
    activeNav === 'settings' && controlHubTab === 'billing'
      ? 'billing'
      : activeNav === 'calendar' ||
          activeNav === 'tasks' ||
          activeNav === 'bookmarks' ||
          activeNav === 'clipboard'
        ? 'notes'
        : activeNav;

  // Streamlined 3-group left dock: Core Media & Storage | Workspace & Collab | Security & Control
  const navItems: FloatingDockNavItem[] = [
    { id: 'dashboard', label: t('nav.dashboard'), icon: <Home size={18} /> },
    { id: 'files', label: t('nav.files'), icon: <FolderKanban size={18} /> },
    { id: 'devices', label: t('nav.devices'), icon: <Laptop size={18} /> },
    { id: 'photos', label: t('nav.photos'), icon: <Image size={18} /> },
    { id: 'video', label: t('nav.videoCenter'), icon: <Video size={18} /> },
    { id: 'music', label: t('nav.music'), icon: <Music size={18} /> },
    { id: 'ebooks', label: t('nav.ebooks'), icon: <BookOpen size={18} /> },
    { id: 'documents', label: t('nav.documents'), icon: <FileText size={18} />, dividerBefore: true },
    { id: 'notes', label: t('productivity.title'), icon: <Calendar size={18} /> },
    { id: 'chat', label: t('nav.chat'), icon: <MessageSquare size={18} /> },
    { id: 'sharing', label: t('nav.sharing'), icon: <Share2 size={18} /> },
    { id: 'vault', label: t('nav.vault'), icon: <Lock size={18} />, dividerBefore: true },
    { id: 'smart-tools', label: t('smartTools.title'), icon: <ScanSearch size={18} /> },
    { id: 'billing', label: t('nav.billing'), icon: <Crown size={18} /> },
    { id: 'settings', label: t('nav.settings'), icon: <Settings size={18} /> },
  ];

  const mobileNavItems = [
    { id: 'dashboard', label: t('nav.dashboard'), icon: <Home size={18} /> },
    { id: 'files', label: t('nav.files'), icon: <FolderKanban size={18} /> },
    { id: 'devices', label: t('nav.devices'), icon: <Laptop size={18} /> },
    { id: 'photos', label: t('nav.photos'), icon: <Image size={18} /> },
  ] as const;

  const usedBytesNum = Number(user.usedBytes) || 0;
  const quotaBytesNum = user.quotaBytes === null ? null : Number(user.quotaBytes);
  const quotaPercent =
    quotaBytesNum !== null && quotaBytesNum > 0
      ? Math.min(100, Math.round((usedBytesNum / quotaBytesNum) * 100))
      : 0;

  return (
    <div className="min-h-screen flex p-4 md:p-6 gap-4 md:gap-6">
      {/* Sticky Desktop Floating Dock */}
      <div className="hidden md:flex sticky top-4 self-start shrink-0">
        <FloatingGlassDock
          items={navItems}
          activeItemId={dockActiveNav}
          onSelectItem={(id) => handleNavigate(id)}
          navAriaLabel={t('nav.dashboard')}
          toggleExpandAriaLabel={t('nav.expandDock')}
          quota={{
            usedBytes: usedBytesNum,
            quotaBytes: quotaBytesNum,
            centerLabel: quotaBytesNum === null ? '∞' : `${quotaPercent}%`,
            ariaLabel:
              quotaBytesNum === null
                ? t('status.quotaUnlimited')
                : t('status.storageUsed'),
            tooltip:
              quotaBytesNum === null
                ? t('status.quotaUnlimited')
                : t('status.storageUsed'),
          }}
          user={{
            displayName: user.displayName,
            initials: getInitials(user.displayName),
            isOnline: true,
            ariaLabel: t('nav.settings'),
            onClick: () => handleNavigate('settings'),
          }}
        />
      </div>

      <main
        className={`flex-1 min-w-0 flex flex-col gap-5 md:gap-6 ${
          currentTrack ? 'pb-48 md:pb-28' : 'pb-24 md:pb-0'
        }`}
      >
        <header className="sticky top-3 md:top-4 z-30 flex items-center justify-between gap-2 md:gap-3 rounded-2xl px-3 md:px-4 py-2.5 md:py-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] backdrop-blur-xl fmkal-glass-chrome">
          <button
            type="button"
            onClick={() => handleNavigate('dashboard')}
            className="flex items-center gap-2 shrink-0 cursor-pointer"
            aria-label={t('brand.cloud')}
          >
            <img
              src={theme === 'light-glass' ? '/fmkal-logo-light.png' : '/fmkal-logo.png'}
              alt={t('brand.cloud')}
              className="h-7 md:h-8 w-auto object-contain select-none"
            />
          </button>

          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="flex items-center gap-2.5 min-w-0 flex-1 max-w-md text-left rounded-xl px-3 py-2 bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)] hover:border-[var(--fmkal-accent-electric)]/60 transition-colors cursor-pointer"
            aria-label={t('search.title')}
          >
            <Search size={15} className="text-[var(--fmkal-accent-electric)] shrink-0" />
            <span className="text-xs sm:text-sm text-[var(--fmkal-text-muted)] truncate flex-1">
              {t('nav.searchPlaceholder')}
            </span>
            <kbd className="hidden sm:inline-block text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)]">
              {t('search.shortcutHint')}
            </kbd>
          </button>

          <div className="flex items-center gap-1.5 md:gap-2 shrink-0">
            <NotificationPopover />

            <GlassButton
              variant="glass"
              size="sm"
              onClick={handleCycleLocale}
              leftIcon={<Languages size={15} />}
              aria-label={t('locale.selectLanguage')}
              title={t(`locale.${locale}`)}
            >
              <span className="hidden xl:inline">{t(`locale.${locale}`)}</span>
            </GlassButton>

            <GlassButton
              variant="glass"
              size="sm"
              onClick={handleToggleTheme}
              leftIcon={theme === 'dark-glass' ? <Sun size={15} /> : <Moon size={15} />}
              aria-label={t('theme.switchTheme')}
              title={theme === 'dark-glass' ? t('theme.lightGlass') : t('theme.darkGlass')}
            >
              <span className="hidden xl:inline">
                {theme === 'dark-glass' ? t('theme.lightGlass') : t('theme.darkGlass')}
              </span>
            </GlassButton>
          </div>
        </header>

        {announcement?.active && announcement.text && !announcementDismissed && (
          <div
            role="status"
            className="mb-4 flex items-center justify-between gap-3 rounded-2xl px-4 py-2.5 text-xs sm:text-sm border backdrop-blur-xl"
            style={{
              background:
                announcement.level === 'danger'
                  ? 'var(--fmkal-accent-danger-soft)'
                  : announcement.level === 'warning'
                    ? 'var(--fmkal-accent-warning-soft)'
                    : 'var(--fmkal-accent-electric-soft)',
              borderColor:
                announcement.level === 'danger'
                  ? 'var(--fmkal-accent-danger)'
                  : announcement.level === 'warning'
                    ? 'var(--fmkal-accent-warning)'
                    : 'var(--fmkal-cyber-electric)',
              color: 'var(--fmkal-text-primary)',
            }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Megaphone size={15} className="shrink-0" aria-hidden="true" />
              <span className="truncate font-medium">{announcement.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setAnnouncementDismissed(true)}
              aria-label={t('common.close')}
              className="p-1 rounded-lg hover:bg-black/10 cursor-pointer shrink-0"
            >
              <X size={14} />
            </button>
          </div>
        )}

        <div key={activeNav} className="fmkal-page-enter flex-1 flex flex-col">
        {activeNav === 'files' ? (
          <FileManagerPage
            initialFolderId={selectedFolderId}
            onFolderChange={(folderId) =>
              updateRoute({
                ...route,
                activeNav: 'files',
                selectedFolderId: folderId,
              })
            }
            onOpenDevices={() => handleNavigate('devices')}
          />
        ) : activeNav === 'devices' ? (
          <DevicesPage />
        ) : activeNav === 'photos' ? (
          <PhotosPage />
        ) : activeNav === 'video' ? (
          <VideoCenterPage onOpenSharing={() => handleNavigate('sharing')} />
        ) : activeNav === 'music' ? (
          <MusicPage />
        ) : activeNav === 'ebooks' ? (
          <EbooksPage />
        ) : activeNav === 'documents' ? (
          <DocumentCenterPage />
        ) : activeNav === 'notes' ||
          activeNav === 'calendar' ||
          activeNav === 'tasks' ||
          activeNav === 'bookmarks' ||
          activeNav === 'clipboard' ? (
          <ProductivityHubPage
            initialTab={
              activeNav as 'notes' | 'calendar' | 'tasks' | 'bookmarks' | 'clipboard'
            }
          />
        ) : activeNav === 'chat' ? (
          <ChatPage />
        ) : activeNav === 'vault' || activeNav === 'password-vault' ? (
          <VaultPage />
        ) : activeNav === 'smart-tools' ? (
          <SmartToolsPage />
        ) : activeNav === 'sharing' ? (
          <SharingCenterPage />
        ) : activeNav === 'settings' ? (
          <ControlHubPage
            key={controlHubTab}
            initialTab={controlHubTab}
            onTabChange={(tab) => handleNavigate(tab)}
            onLogout={() => void handleLogoutClean()}
          />
        ) : (
          <DashboardPage
            onNavigate={(id, folderId) => handleNavigate(id, folderId)}
            health={health}
          />
        )}
        </div>
      </main>

      {/* Mobile Fixed Glass Bottom Navigation Bar */}
      <nav
        aria-label={t('nav.dashboard')}
        className="md:hidden fixed bottom-0 inset-x-0 z-30 flex items-center justify-around px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] border-t border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-dock)] backdrop-blur-2xl fmkal-glass-chrome"
      >
        {mobileNavItems.map((item) => {
          const isCurrent = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                handleNavigate(item.id);
              }}
              aria-current={isCurrent ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-[56px] px-2.5 py-1 rounded-xl text-[10px] font-medium transition-colors cursor-pointer ${
                isCurrent
                  ? 'text-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)]'
                  : 'text-[var(--fmkal-text-secondary)]'
              }`}
            >
              {isCurrent && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[var(--fmkal-accent-electric)]"
                />
              )}
              {item.icon}
              <span className="truncate max-w-[64px]">{item.label}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          aria-expanded={mobileMenuOpen}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-[56px] px-2.5 py-1 rounded-xl text-[10px] font-medium transition-colors cursor-pointer ${
            mobileMenuOpen
              ? 'text-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)]'
              : 'text-[var(--fmkal-text-secondary)]'
          }`}
        >
          {mobileMenuOpen && (
            <span
              aria-hidden="true"
              className="absolute top-0 left-1/2 -translate-x-1/2 w-6 h-0.5 rounded-full bg-[var(--fmkal-accent-electric)]"
            />
          )}
          <LayoutGrid size={18} />
          <span className="truncate max-w-[64px]">{t('nav.allModules')}</span>
        </button>
      </nav>

      {/* Mobile All-Modules Glass Drawer (Ebooks, Vault, Music, Video, Chat, Settings, etc.) */}
      {mobileMenuOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 flex items-end bg-[var(--fmkal-bg-backdrop)] backdrop-blur-sm"
          onClick={() => setMobileMenuOpen(false)}
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('nav.allModules')}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-h-[80dvh] overflow-y-auto rounded-t-3xl border-t border-[var(--fmkal-border-strong)] bg-[var(--fmkal-surface-modal)] backdrop-blur-2xl px-5 pt-3 pb-[max(5rem,calc(4.5rem+env(safe-area-inset-bottom)))] shadow-[var(--fmkal-shadow-modal)]"
          >
            <div
              aria-hidden="true"
              className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--fmkal-border-strong)]"
            />
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                {t('nav.allModules')}
              </h2>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label={t('common.close')}
                className="p-1.5 rounded-xl bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {navItems.map((item) => {
                const isCurrent = dockActiveNav === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      handleNavigate(item.id);
                    }}
                    className={`flex flex-col items-center justify-center gap-2 p-3 rounded-2xl border text-center transition-colors cursor-pointer ${
                      isCurrent
                        ? 'border-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]'
                        : 'border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-primary)]'
                    }`}
                  >
                    {item.icon}
                    <span className="text-[11px] font-medium leading-tight line-clamp-2">
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="mt-4 pt-3 border-t border-[var(--fmkal-surface-divider)]">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  void handleLogoutClean();
                }}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-2xl border border-[var(--fmkal-accent-danger)]/35 bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)] text-xs font-semibold cursor-pointer transition-colors"
              >
                <LogOut size={15} aria-hidden="true" />
                <span>{t('common.logout')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <CommandSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onNavigate={(navId, folderId) => {
          handleNavigate(navId, folderId);
          setSearchOpen(false);
        }}
      />

      <FloatingMiniPlayer />
    </div>
  );
}
