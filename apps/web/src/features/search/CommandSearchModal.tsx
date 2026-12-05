import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  BookOpen,
  Calendar,
  File as FileIcon,
  FileText,
  Folder,
  FolderKanban,
  Home,
  Image,
  Laptop,
  Loader2,
  Lock,
  MessageSquare,
  Music,
  ScanSearch,
  Search,
  Settings,
  Share2,
  ShieldCheck,
  Video,
} from 'lucide-react';
import type { GlobalSearchResult } from '@fmkal/shared';
import { CyberGlassModal, GlassInput } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { globalSearch } from '../dashboard/dashboardApi';

export interface CommandSearchModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onNavigate: (navId: string, folderId?: string | null) => void;
}

interface QuickModuleShortcut {
  readonly id: string;
  readonly labelKey:
    | 'nav.dashboard'
    | 'nav.files'
    | 'nav.devices'
    | 'nav.photos'
    | 'nav.videoCenter'
    | 'nav.music'
    | 'nav.ebooks'
    | 'nav.documents'
    | 'productivity.title'
    | 'nav.calendar'
    | 'nav.chat'
    | 'nav.vault'
    | 'smartTools.title'
    | 'nav.sharing'
    | 'nav.security'
    | 'nav.settings'
    | 'activity.title';
  readonly icon: ReactNode;
}

interface SelectableResult {
  readonly key: string;
  readonly navId: string;
  readonly folderId?: string | null;
}

const QUICK_MODULES: readonly QuickModuleShortcut[] = [
  { id: 'dashboard', labelKey: 'nav.dashboard', icon: <Home size={15} /> },
  { id: 'files', labelKey: 'nav.files', icon: <FolderKanban size={15} /> },
  { id: 'devices', labelKey: 'nav.devices', icon: <Laptop size={15} /> },
  { id: 'photos', labelKey: 'nav.photos', icon: <Image size={15} /> },
  { id: 'video', labelKey: 'nav.videoCenter', icon: <Video size={15} /> },
  { id: 'music', labelKey: 'nav.music', icon: <Music size={15} /> },
  { id: 'ebooks', labelKey: 'nav.ebooks', icon: <BookOpen size={15} /> },
  { id: 'documents', labelKey: 'nav.documents', icon: <FileText size={15} /> },
  { id: 'notes', labelKey: 'productivity.title', icon: <Calendar size={15} /> },
  { id: 'chat', labelKey: 'nav.chat', icon: <MessageSquare size={15} /> },
  { id: 'vault', labelKey: 'nav.vault', icon: <Lock size={15} /> },
  { id: 'smart-tools', labelKey: 'smartTools.title', icon: <ScanSearch size={15} /> },
  { id: 'sharing', labelKey: 'nav.sharing', icon: <Share2 size={15} /> },
  { id: 'activity', labelKey: 'activity.title', icon: <Activity size={15} /> },
  { id: 'security', labelKey: 'nav.security', icon: <ShieldCheck size={15} /> },
  { id: 'settings', labelKey: 'nav.settings', icon: <Settings size={15} /> },
];

function formatBytes(sizeBytes: string): string {
  const value = Number(sizeBytes);
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const exponent = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  );
  const scaled = value / 1024 ** exponent;
  return `${scaled >= 100 || exponent === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[exponent]}`;
}

export function CommandSearchModal({
  open,
  onClose,
  onNavigate,
}: CommandSearchModalProps) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState<string>('');
  const [result, setResult] = useState<GlobalSearchResult | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Focus input & reset state on open
  useEffect(() => {
    if (!open) {
      setQuery('');
      setResult(null);
      setError(null);
      setLoading(false);
      setActiveIndex(0);
      return;
    }

    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);

    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [open]);

  // Debounced global search API call
  useEffect(() => {
    if (!open) {
      return;
    }
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      void globalSearch(trimmed, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) {
            setResult(data);
            setActiveIndex(0);
          }
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) {
            return;
          }
          const fallback = t('common.errorGeneric');
          if (isApiError(err) && i18n.exists(err.messageKey)) {
            setError(t(err.messageKey, { defaultValue: fallback }));
          } else {
            setError(fallback);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, 240);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [i18n, open, query, t]);

  const trimmedQuery = query.trim();

  const matchingModules = useMemo(() => {
    if (trimmedQuery.length === 0) {
      return QUICK_MODULES.slice(0, 6);
    }
    const q = trimmedQuery.toLowerCase();
    return QUICK_MODULES.filter((mod) => {
      const label = t(mod.labelKey).toLowerCase();
      return label.includes(q) || mod.id.includes(q);
    });
  }, [t, trimmedQuery]);

  // Flat ordered list of selectable items for ArrowUp / ArrowDown / Enter navigation
  const selectableItems = useMemo<readonly SelectableResult[]>(() => {
    const items: SelectableResult[] = [];
    if (result) {
      result.folders.forEach((folder) => {
        items.push({
          key: `folder:${folder.id}`,
          navId: 'files',
          folderId: folder.id,
        });
      });
      result.files.forEach((file) => {
        items.push({
          key: `file:${file.id}`,
          navId: 'files',
          folderId: file.folderId,
        });
      });
      (result.deviceFiles ?? []).forEach((entry) => {
        items.push({
          key: `device-file:${entry.entryId}`,
          navId: 'devices',
        });
      });
    }
    matchingModules.forEach((mod) => {
      items.push({
        key: `module:${mod.id}`,
        navId: mod.id,
      });
    });
    return items;
  }, [matchingModules, result]);

  useEffect(() => {
    setActiveIndex(0);
  }, [selectableItems.length]);

  const handleSelectNavigation = (
    navId: string,
    folderId?: string | null,
  ): void => {
    onNavigate(navId, folderId);
    onClose();
  };

  // Keyboard navigation: ArrowDown, ArrowUp, Enter, Ctrl+K
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onClose();
        return;
      }
      if (selectableItems.length === 0) {
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % selectableItems.length);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex(
          (prev) =>
            (prev - 1 + selectableItems.length) % selectableItems.length,
        );
      } else if (event.key === 'Enter') {
        const chosen = selectableItems[activeIndex];
        if (chosen) {
          event.preventDefault();
          onNavigate(chosen.navId, chosen.folderId);
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeIndex, onClose, onNavigate, open, selectableItems]);

  const activeKey = selectableItems[activeIndex]?.key ?? null;

  const hasRemoteResults =
    (result?.folders.length ?? 0) > 0 ||
    (result?.files.length ?? 0) > 0 ||
    (result?.deviceFiles?.length ?? 0) > 0;
  const hasAnyResults = hasRemoteResults || matchingModules.length > 0;

  return (
    <CyberGlassModal
      open={open}
      onClose={onClose}
      closeAriaLabel={t('common.close')}
      state={error ? 'error' : 'default'}
      maxWidth="lg"
      headerIcon={<Search size={18} />}
      title={t('search.title')}
    >
      <div className="flex flex-col gap-4">
        <GlassInput
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('search.placeholder')}
          leftIcon={<Search size={16} />}
          rightSlot={
            <kbd className="px-2 py-0.5 mr-2 rounded-md text-[11px] font-mono bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-muted)]">
              {t('search.shortcutHint')}
            </kbd>
          }
          aria-label={t('search.placeholder')}
        />

        {trimmedQuery.length === 1 && (
          <p className="text-xs text-[var(--fmkal-text-muted)] px-1">
            {t('search.minCharsHint')}
          </p>
        )}

        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]"
          >
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="max-h-[52vh] overflow-y-auto flex flex-col gap-4 pr-1">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-[var(--fmkal-text-secondary)]">
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              <span>{t('common.loading')}</span>
            </div>
          )}

          {/* Matching Folders */}
          {result && result.folders.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] px-1">
                {t('search.foldersSection')}
              </h3>
              <ul className="flex flex-col gap-1">
                {result.folders.map((folder) => {
                  const key = `folder:${folder.id}`;
                  const isActive = activeKey === key;
                  return (
                    <li key={folder.id}>
                      <button
                        type="button"
                        onClick={() =>
                          handleSelectNavigation('files', folder.id)
                        }
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left border transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]'
                            : 'border-transparent hover:bg-[var(--fmkal-surface-pill-hover)]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Folder
                            size={16}
                            className="text-[var(--fmkal-glow-amber)] shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                              {folder.name}
                            </p>
                            <p className="text-[11px] text-[var(--fmkal-text-muted)] truncate">
                              {folder.relativePath}
                            </p>
                          </div>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Matching Files */}
          {result && result.files.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] px-1">
                {t('search.filesSection')}
              </h3>
              <ul className="flex flex-col gap-1">
                {result.files.map((file) => {
                  const key = `file:${file.id}`;
                  const isActive = activeKey === key;
                  return (
                    <li key={file.id}>
                      <button
                        type="button"
                        onClick={() =>
                          handleSelectNavigation('files', file.folderId)
                        }
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left border transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]'
                            : 'border-transparent hover:bg-[var(--fmkal-surface-pill-hover)]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileIcon
                            size={16}
                            className="text-[var(--fmkal-glow-cyan)] shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                              {file.name}
                            </p>
                            <p className="text-[11px] text-[var(--fmkal-text-muted)] truncate">
                              {file.relativePath}
                            </p>
                          </div>
                        </div>
                        <span className="text-xs text-[var(--fmkal-text-muted)] shrink-0">
                          {formatBytes(file.sizeBytes)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Matching Connected Device Files (v2) */}
          {result?.deviceFiles && result.deviceFiles.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] px-1">
                {t('search.deviceFilesSection')}
              </h3>
              <ul className="flex flex-col gap-1">
                {result.deviceFiles.map((entry) => {
                  const key = `device-file:${entry.entryId}`;
                  const isActive = activeKey === key;
                  return (
                    <li key={entry.entryId}>
                      <button
                        type="button"
                        onClick={() => handleSelectNavigation('devices')}
                        className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left border transition-colors cursor-pointer ${
                          isActive
                            ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]'
                            : 'border-transparent hover:bg-[var(--fmkal-surface-pill-hover)]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {entry.isDir ? (
                            <Folder
                              size={16}
                              className="text-[var(--fmkal-glow-amber)] shrink-0"
                              aria-hidden="true"
                            />
                          ) : (
                            <FileIcon
                              size={16}
                              className="text-[var(--fmkal-glow-emerald)] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                              {entry.name}
                            </p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]">
                                <Laptop size={10} aria-hidden="true" />
                                {entry.deviceName}
                              </span>
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                                {entry.rootLabel}
                              </span>
                            </div>
                          </div>
                        </div>
                        {!entry.isDir && (
                          <span className="text-xs text-[var(--fmkal-text-muted)] shrink-0">
                            {formatBytes(entry.sizeBytes)}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* Quick Module Shortcuts */}
          {matchingModules.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] px-1">
                {t('search.modulesSection')}
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {matchingModules.map((mod) => {
                  const key = `module:${mod.id}`;
                  const isActive = activeKey === key;
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => handleSelectNavigation(mod.id)}
                      className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-left text-xs font-medium border transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-text-primary)]'
                          : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)] hover:border-[var(--fmkal-border-strong)] hover:bg-[var(--fmkal-surface-pill-hover)]'
                      }`}
                    >
                      <span
                        className="text-[var(--fmkal-accent-electric)] shrink-0"
                        aria-hidden="true"
                      >
                        {mod.icon}
                      </span>
                      <span className="truncate">{t(mod.labelKey)}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* No Results */}
          {!loading && trimmedQuery.length >= 2 && !hasAnyResults && (
            <p className="py-8 text-center text-sm text-[var(--fmkal-text-secondary)]">
              {t('search.noResults')}
            </p>
          )}
        </div>
      </div>
    </CyberGlassModal>
  );
}
