import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Laptop,
  Music,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { DeviceStatus, UserRole } from '@fmkal/shared';
import type { UnifiedDeviceEntryDto } from '@fmkal/shared';
import { AmbientGlowCard, GlassButton, useToast } from '../../design-system';
import type { AmbientGlowVariant } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  ensureFolderPermission,
  listSavedBrowserFolders,
  scanBrowserFolderByExtensions,
  type LocalBrowserPhotoItem,
  type SavedBrowserFolder,
} from './browserFolderStorage';
import {
  DeviceMediaPreviewModal,
  isPreviewableDeviceFile,
} from './DeviceMediaPreviewModal';
import { downloadFromDeviceRoot, listUnifiedDeviceFiles } from './devicesApi';

export type DeviceMediaStripKind =
  | 'photos'
  | 'video'
  | 'music'
  | 'ebooks'
  | 'documents';

export interface DeviceMediaStripProps {
  readonly kind: DeviceMediaStripKind;
}

const KIND_EXTENSIONS: Readonly<Record<DeviceMediaStripKind, ReadonlySet<string>>> = {
  photos: new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'svg']),
  video: new Set(['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v']),
  music: new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac']),
  ebooks: new Set(['pdf', 'epub']),
  documents: new Set([
    'pdf',
    'txt',
    'md',
    'doc',
    'docx',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'csv',
    'json',
    'rtf',
    'odt',
  ]),
};

const TEXT_PREVIEW_EXTS = new Set(['txt', 'md', 'csv', 'json', 'log']);

const KIND_GLOW: Readonly<Record<DeviceMediaStripKind, AmbientGlowVariant>> = {
  photos: 'purple',
  video: 'crimson',
  music: 'emerald',
  ebooks: 'teal',
  documents: 'blue',
};

const LOCAL_SECTION_TITLE: Readonly<Record<DeviceMediaStripKind, string>> = {
  photos: 'Bağlı PC Klasörü Fotoğrafları (Bu Cihaz)',
  video: 'Bağlı PC Klasörü Videoları (Bu Cihaz)',
  music: 'Bağlı PC Klasörü Müzikleri (Bu Cihaz)',
  ebooks: 'Bağlı PC Klasörü PDF & E-Kitapları (Bu Cihaz)',
  documents: 'Bağlı PC Klasörü Belgeleri & Notları (Bu Cihaz)',
};

const PAGE_SIZE = 48;

function getExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return '';
  }
  return trimmed.slice(dotIdx + 1).toLowerCase();
}

function formatBytes(sizeBytes: string | number): string {
  const value = typeof sizeBytes === 'number' ? sizeBytes : Number(sizeBytes);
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

interface LocalPreviewState {
  readonly kind: 'image' | 'video' | 'audio' | 'pdf' | 'text';
  readonly name: string;
  readonly folderName: string;
  readonly url?: string;
  readonly textContent?: string;
  readonly file: File;
}

function LocalPhotoThumb({
  file,
  alt,
}: {
  readonly file: File;
  readonly alt: string;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  if (!url) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)]">
        <ImageIcon size={20} aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={url}
      alt={alt}
      loading="lazy"
      className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
    />
  );
}

export function DeviceMediaStrip({ kind }: DeviceMediaStripProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const isDemo = user?.role === UserRole.DEMO;

  const [entries, setEntries] = useState<readonly UnifiedDeviceEntryDto[]>([]);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [previewEntry, setPreviewEntry] =
    useState<UnifiedDeviceEntryDto | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  // Local Browser Folder items (works for photos, videos, music, ebooks, documents/notes)
  const [browserFolders, setBrowserFolders] = useState<SavedBrowserFolder[]>([]);
  const [localItems, setLocalItems] = useState<readonly LocalBrowserPhotoItem[]>([]);
  const [visibleCount, setVisibleCount] = useState<number>(PAGE_SIZE);
  const [needsBrowserPerm, setNeedsBrowserPerm] = useState<boolean>(false);
  const [loadingLocal, setLoadingLocal] = useState<boolean>(false);
  const [localPreview, setLocalPreview] = useState<LocalPreviewState | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const closeLocalPreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setLocalPreview(null);
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  const loadLocalBrowserItems = useCallback(
    async (promptPermission: boolean) => {
      if (isDemo) return;
      setLoadingLocal(true);
      try {
        const saved = await listSavedBrowserFolders();
        setBrowserFolders(saved);
        if (saved.length === 0) {
          setNeedsBrowserPerm(false);
          setLocalItems([]);
          return;
        }

        const allowed = KIND_EXTENSIONS[kind];
        let anyMissingPerm = false;
        const collected: LocalBrowserPhotoItem[] = [];

        for (const folder of saved) {
          const ok = await ensureFolderPermission(
            folder.handle,
            promptPermission,
            'read',
          );
          if (!ok) {
            anyMissingPerm = true;
            continue;
          }
          const items = await scanBrowserFolderByExtensions(
            folder,
            allowed,
            500,
            5,
          );
          collected.push(...items);
        }

        collected.sort((a, b) => b.lastModified - a.lastModified);
        setNeedsBrowserPerm(anyMissingPerm && collected.length === 0);
        setLocalItems(collected);
        setVisibleCount(PAGE_SIZE);
      } catch {
        // Ignore IndexedDB errors on unsupported browsers
      } finally {
        setLoadingLocal(false);
      }
    },
    [isDemo, kind],
  );

  useEffect(() => {
    void loadLocalBrowserItems(false);
  }, [loadLocalBrowserItems]);

  useEffect(() => {
    if (isDemo) {
      setEntries([]);
      return;
    }

    let cancelled = false;
    void listUnifiedDeviceFiles({ kind: 'files' })
      .then((res) => {
        if (!cancelled) {
          setEntries(res.entries);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEntries([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [isDemo]);

  const matchingEntries = useMemo(() => {
    const allowed = KIND_EXTENSIONS[kind];
    return entries.filter((entry) => {
      if (entry.isDir) {
        return false;
      }
      return allowed.has(getExtension(entry.name));
    });
  }, [entries, kind]);

  const hasLocalSection =
    !isDemo &&
    (localItems.length > 0 || (browserFolders.length > 0 && needsBrowserPerm));

  if (isDemo || (matchingEntries.length === 0 && !hasLocalSection)) {
    return null;
  }

  const triggerLocalDownload = (file: File) => {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const handleLocalItemClick = async (item: LocalBrowserPhotoItem) => {
    const ext = getExtension(item.name);

    if (KIND_EXTENSIONS.photos.has(ext)) {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(item.file);
      previewUrlRef.current = url;
      setLocalPreview({
        kind: 'image',
        name: item.name,
        folderName: item.folderName,
        url,
        file: item.file,
      });
      return;
    }

    if (KIND_EXTENSIONS.video.has(ext)) {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(item.file);
      previewUrlRef.current = url;
      setLocalPreview({
        kind: 'video',
        name: item.name,
        folderName: item.folderName,
        url,
        file: item.file,
      });
      return;
    }

    if (KIND_EXTENSIONS.music.has(ext)) {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(item.file);
      previewUrlRef.current = url;
      setLocalPreview({
        kind: 'audio',
        name: item.name,
        folderName: item.folderName,
        url,
        file: item.file,
      });
      return;
    }

    if (ext === 'pdf') {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      const url = URL.createObjectURL(item.file);
      previewUrlRef.current = url;
      setLocalPreview({
        kind: 'pdf',
        name: item.name,
        folderName: item.folderName,
        url,
        file: item.file,
      });
      return;
    }

    if (TEXT_PREVIEW_EXTS.has(ext) && item.sizeBytes <= 2 * 1024 * 1024) {
      try {
        const textContent = await item.file.text();
        setLocalPreview({
          kind: 'text',
          name: item.name,
          folderName: item.folderName,
          textContent,
          file: item.file,
        });
        return;
      } catch {
        // Fallback to download
      }
    }

    triggerLocalDownload(item.file);
  };

  const handleItemClick = async (entry: UnifiedDeviceEntryDto): Promise<void> => {
    if (entry.deviceStatus !== DeviceStatus.ONLINE) {
      showToast('info', t('devices.mediaStrip.offlineNotice'));
      return;
    }

    const ext = getExtension(entry.name);
    if (ext !== 'epub' && isPreviewableDeviceFile(entry.name)) {
      setPreviewEntry(entry);
      return;
    }

    if (downloadingId) {
      return;
    }

    setDownloadingId(entry.entryId);
    try {
      await downloadFromDeviceRoot(
        entry.deviceId,
        entry.rootId,
        entry.relativePath,
        entry.name,
      );
      showToast('success', t('devices.browser.downloadStarted'));
    } catch (error: unknown) {
      const fallback = t('common.errorGeneric');
      const msg =
        isApiError(error) && i18n.exists(error.messageKey)
          ? t(error.messageKey, { defaultValue: fallback })
          : fallback;
      showToast('error', msg);
    } finally {
      setDownloadingId(null);
    }
  };

  const renderKindIcon = () => {
    if (kind === 'photos') {
      return (
        <ImageIcon
          size={15}
          className="text-[var(--fmkal-glow-purple)] shrink-0"
          aria-hidden="true"
        />
      );
    }
    if (kind === 'video') {
      return (
        <Film
          size={15}
          className="text-[var(--fmkal-glow-crimson)] shrink-0"
          aria-hidden="true"
        />
      );
    }
    if (kind === 'music') {
      return (
        <Music
          size={15}
          className="text-[var(--fmkal-glow-emerald)] shrink-0"
          aria-hidden="true"
        />
      );
    }
    if (kind === 'documents') {
      return (
        <FileText
          size={15}
          className="text-[var(--fmkal-cyber-electric)] shrink-0"
          aria-hidden="true"
        />
      );
    }
    return (
      <BookOpen
        size={15}
        className="text-[var(--fmkal-glow-teal)] shrink-0"
        aria-hidden="true"
      />
    );
  };

  const visibleLocalItems = localItems.slice(0, visibleCount);
  const remainingLocalCount = Math.max(0, localItems.length - visibleCount);

  return (
    <>
      {hasLocalSection && (
        <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="sm">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FolderOpen
                  size={15}
                  className="text-[var(--fmkal-accent-emerald)] shrink-0"
                  aria-hidden="true"
                />
                <h2 className="text-xs font-semibold text-[var(--fmkal-text-primary)] truncate">
                  {LOCAL_SECTION_TITLE[kind]}
                </h2>
                {localItems.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
                    {visibleLocalItems.length} / {localItems.length}
                  </span>
                )}
              </div>
              {needsBrowserPerm && (
                <GlassButton
                  size="sm"
                  variant="emerald"
                  loading={loadingLocal}
                  onClick={() => void loadLocalBrowserItems(true)}
                >
                  Klasör İznini Onayla ve Göster
                </GlassButton>
              )}
            </div>

            {visibleLocalItems.length > 0 &&
              (kind === 'photos' ? (
                <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                  {visibleLocalItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleLocalItemClick(item)}
                      className="group relative aspect-square rounded-xl overflow-hidden border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] cursor-pointer"
                      title={`${item.folderName}/${item.relativePath}`}
                    >
                      <LocalPhotoThumb file={item.file} alt={item.name} />
                      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-1.5 py-1 text-[10px] text-white truncate">
                        {item.name}
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                  {visibleLocalItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleLocalItemClick(item)}
                      className="group flex flex-col justify-between gap-2 p-2.5 rounded-xl text-left border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] hover:border-[var(--fmkal-accent-emerald)]/60 hover:bg-[var(--fmkal-surface-pill-hover)] transition-all cursor-pointer"
                      title={`${item.folderName}/${item.relativePath}`}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <span className="mt-0.5">{renderKindIcon()}</span>
                        <span className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate flex-1">
                          {item.name}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--fmkal-text-muted)]">
                        <span className="truncate">{item.folderName}</span>
                        <span className="font-mono shrink-0">
                          {formatBytes(item.sizeBytes)}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              ))}

            {remainingLocalCount > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <GlassButton
                  size="sm"
                  variant="glass"
                  onClick={() =>
                    setVisibleCount((prev) => prev + PAGE_SIZE)
                  }
                >
                  Daha Fazla Göster (+{Math.min(PAGE_SIZE, remainingLocalCount)})
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="emerald"
                  onClick={() => setVisibleCount(localItems.length)}
                >
                  Tümünü Göster ({localItems.length})
                </GlassButton>
              </div>
            )}
          </div>
        </AmbientGlowCard>
      )}

      {matchingEntries.length > 0 && (
        <AmbientGlowCard
          glow={KIND_GLOW[kind]}
          glowIntensity="subtle"
          padding="sm"
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Laptop
                  size={15}
                  className="text-[var(--fmkal-accent-electric)] shrink-0"
                  aria-hidden="true"
                />
                <h2 className="text-xs font-semibold text-[var(--fmkal-text-primary)] truncate">
                  {t('devices.mediaStrip.title')}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] shrink-0">
                  {matchingEntries.length}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setCollapsed((prev) => !prev)}
                aria-expanded={!collapsed}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer shrink-0"
              >
                <span>
                  {collapsed
                    ? t('devices.mediaStrip.expand')
                    : t('devices.mediaStrip.collapse')}
                </span>
                {collapsed ? (
                  <ChevronDown size={13} aria-hidden="true" />
                ) : (
                  <ChevronUp size={13} aria-hidden="true" />
                )}
              </button>
            </div>

            {!collapsed && (
              <div className="flex items-stretch gap-2.5 overflow-x-auto pb-1">
                {matchingEntries.slice(0, 48).map((entry) => {
                  const isOnline = entry.deviceStatus === DeviceStatus.ONLINE;
                  const isDownloadOnly =
                    getExtension(entry.name) === 'epub' ||
                    !isPreviewableDeviceFile(entry.name);
                  return (
                    <button
                      key={entry.entryId}
                      type="button"
                      disabled={downloadingId === entry.entryId}
                      onClick={() => void handleItemClick(entry)}
                      className={`group flex flex-col justify-between gap-2 min-w-[200px] max-w-[230px] shrink-0 p-2.5 rounded-xl text-left border transition-all cursor-pointer ${
                        isOnline
                          ? 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] hover:border-[var(--fmkal-accent-electric)]/50 hover:bg-[var(--fmkal-surface-pill-hover)]'
                          : 'bg-[var(--fmkal-surface-input)]/60 border-[var(--fmkal-border-subtle)] opacity-65'
                      }`}
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <span className="mt-0.5">{renderKindIcon()}</span>
                        <span
                          className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate flex-1"
                          title={entry.name}
                        >
                          {entry.name}
                        </span>
                        {isDownloadOnly && isOnline && (
                          <Download
                            size={12}
                            className="text-[var(--fmkal-text-muted)] group-hover:text-[var(--fmkal-accent-electric)] shrink-0 mt-0.5"
                            aria-label={t('devices.mediaStrip.downloadAction')}
                          />
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--fmkal-text-muted)]">
                        <span className="inline-flex items-center gap-1 truncate">
                          {isOnline ? (
                            <Wifi
                              size={10}
                              className="text-[var(--fmkal-accent-emerald)] shrink-0"
                              aria-hidden="true"
                            />
                          ) : (
                            <WifiOff
                              size={10}
                              className="text-[var(--fmkal-text-muted)] shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          <span className="truncate">
                            {entry.deviceName} · {entry.rootLabel}
                          </span>
                        </span>
                        <span className="font-mono shrink-0">
                          {formatBytes(entry.sizeBytes)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </AmbientGlowCard>
      )}

      {localPreview && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
          onClick={closeLocalPreview}
        >
          <div
            className="relative w-full max-w-5xl max-h-[90vh] flex flex-col gap-3 rounded-2xl border border-white/15 bg-[#0b1020]/95 p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between gap-4 text-white text-xs">
              <span className="truncate font-medium">
                {localPreview.folderName} / {localPreview.name}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => triggerLocalDownload(localPreview.file)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                >
                  <Download size={14} />
                  <span>{t('files.download')}</span>
                </button>
                <button
                  type="button"
                  onClick={closeLocalPreview}
                  className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                  aria-label={t('common.close')}
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {localPreview.kind === 'image' && localPreview.url && (
              <img
                src={localPreview.url}
                alt={localPreview.name}
                className="max-h-[78vh] max-w-full mx-auto rounded-xl object-contain"
              />
            )}

            {localPreview.kind === 'video' && localPreview.url && (
              <video
                src={localPreview.url}
                controls
                autoPlay
                className="max-h-[78vh] w-full rounded-xl bg-black"
              />
            )}

            {localPreview.kind === 'audio' && localPreview.url && (
              <div className="py-10 flex flex-col items-center gap-4">
                <Music size={40} className="text-emerald-400" />
                <audio
                  src={localPreview.url}
                  controls
                  autoPlay
                  className="w-full max-w-md"
                />
              </div>
            )}

            {localPreview.kind === 'pdf' && localPreview.url && (
              <iframe
                src={localPreview.url}
                title={localPreview.name}
                className="w-full h-[78vh] rounded-xl bg-white"
              />
            )}

            {localPreview.kind === 'text' && (
              <pre className="w-full max-h-[78vh] overflow-auto rounded-xl bg-black/60 p-4 text-xs text-slate-100 whitespace-pre-wrap font-mono">
                {localPreview.textContent ?? ''}
              </pre>
            )}
          </div>
        </div>
      )}

      {previewEntry && (
        <DeviceMediaPreviewModal
          deviceId={previewEntry.deviceId}
          deviceName={previewEntry.deviceName}
          rootId={previewEntry.rootId}
          relativePath={previewEntry.relativePath}
          fileName={previewEntry.name}
          onClose={() => setPreviewEntry(null)}
        />
      )}
    </>
  );
}
