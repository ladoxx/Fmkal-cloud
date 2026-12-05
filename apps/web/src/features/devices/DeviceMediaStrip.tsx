import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Download,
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
  scanBrowserFolderPhotos,
  type LocalBrowserPhotoItem,
  type SavedBrowserFolder,
} from './browserFolderStorage';
import {
  DeviceMediaPreviewModal,
  isPreviewableDeviceFile,
} from './DeviceMediaPreviewModal';
import { downloadFromDeviceRoot, listUnifiedDeviceFiles } from './devicesApi';

export type DeviceMediaStripKind = 'photos' | 'video' | 'music' | 'ebooks';

export interface DeviceMediaStripProps {
  readonly kind: DeviceMediaStripKind;
}

const KIND_EXTENSIONS: Readonly<Record<DeviceMediaStripKind, ReadonlySet<string>>> = {
  photos: new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']),
  video: new Set(['mp4', 'webm', 'mkv', 'mov']),
  music: new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a']),
  ebooks: new Set(['pdf', 'epub']),
};

const KIND_GLOW: Readonly<Record<DeviceMediaStripKind, AmbientGlowVariant>> = {
  photos: 'purple',
  video: 'crimson',
  music: 'emerald',
  ebooks: 'teal',
};

function getExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return '';
  }
  return trimmed.slice(dotIdx + 1).toLowerCase();
}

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

  // Local Browser Folder Photos (for PC zero-install connected folders)
  const [browserFolders, setBrowserFolders] = useState<SavedBrowserFolder[]>([]);
  const [browserPhotos, setBrowserPhotos] = useState<
    readonly { readonly item: LocalBrowserPhotoItem; readonly thumbUrl: string }[]
  >([]);
  const [needsBrowserPerm, setNeedsBrowserPerm] = useState<boolean>(false);
  const [loadingBrowserPhotos, setLoadingBrowserPhotos] = useState<boolean>(false);
  const [localLightbox, setLocalLightbox] = useState<{
    readonly name: string;
    readonly folderName: string;
    readonly url: string;
  } | null>(null);

  const loadLocalBrowserPhotos = useCallback(
    async (promptPermission: boolean) => {
      if (kind !== 'photos' || isDemo) return;
      setLoadingBrowserPhotos(true);
      try {
        const saved = await listSavedBrowserFolders();
        setBrowserFolders(saved);
        if (saved.length === 0) {
          setNeedsBrowserPerm(false);
          setBrowserPhotos([]);
          return;
        }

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
          const items = await scanBrowserFolderPhotos(folder, 36, 3);
          collected.push(...items);
        }

        setNeedsBrowserPerm(anyMissingPerm && collected.length === 0);
        const mapped = collected.slice(0, 48).map((item) => ({
          item,
          thumbUrl: URL.createObjectURL(item.file),
        }));
        setBrowserPhotos((prev) => {
          prev.forEach((p) => URL.revokeObjectURL(p.thumbUrl));
          return mapped;
        });
      } catch {
        // Ignore IndexedDB errors on unsupported browsers
      } finally {
        setLoadingBrowserPhotos(false);
      }
    },
    [isDemo, kind],
  );

  useEffect(() => {
    void loadLocalBrowserPhotos(false);
  }, [loadLocalBrowserPhotos]);

  useEffect(() => {
    return () => {
      setBrowserPhotos((prev) => {
        prev.forEach((p) => URL.revokeObjectURL(p.thumbUrl));
        return [];
      });
    };
  }, []);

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

  const hasBrowserPhotoSection =
    kind === 'photos' &&
    !isDemo &&
    (browserPhotos.length > 0 || (browserFolders.length > 0 && needsBrowserPerm));

  if (isDemo || (matchingEntries.length === 0 && !hasBrowserPhotoSection)) {
    return null;
  }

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
    return (
      <BookOpen
        size={15}
        className="text-[var(--fmkal-glow-teal)] shrink-0"
        aria-hidden="true"
      />
    );
  };

  return (
    <>
      {hasBrowserPhotoSection && (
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
                  Bağlı PC Klasörü Fotoğrafları (Bu Cihaz)
                </h2>
                {browserPhotos.length > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
                    {browserPhotos.length}
                  </span>
                )}
              </div>
              {needsBrowserPerm && (
                <GlassButton
                  size="sm"
                  variant="emerald"
                  loading={loadingBrowserPhotos}
                  onClick={() => void loadLocalBrowserPhotos(true)}
                >
                  Klasör İznini Onayla ve Göster
                </GlassButton>
              )}
            </div>

            {browserPhotos.length > 0 && (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2">
                {browserPhotos.map(({ item, thumbUrl }) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      setLocalLightbox({
                        name: item.name,
                        folderName: item.folderName,
                        url: thumbUrl,
                      })
                    }
                    className="group relative aspect-square rounded-xl overflow-hidden border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] cursor-pointer"
                    title={`${item.folderName}/${item.relativePath}`}
                  >
                    <img
                      src={thumbUrl}
                      alt={item.name}
                      loading="lazy"
                      className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-105"
                    />
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent px-1.5 py-1 text-[10px] text-white truncate">
                      {item.name}
                    </div>
                  </button>
                ))}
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
              {matchingEntries.slice(0, 24).map((entry) => {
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

      {localLightbox && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 backdrop-blur-sm p-4"
          onClick={() => setLocalLightbox(null)}
        >
          <div
            className="relative max-w-5xl max-h-[90vh] flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between gap-4 text-white text-xs">
              <span className="truncate font-medium">
                {localLightbox.folderName} / {localLightbox.name}
              </span>
              <button
                type="button"
                onClick={() => setLocalLightbox(null)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                aria-label={t('common.close')}
              >
                <X size={16} />
              </button>
            </div>
            <img
              src={localLightbox.url}
              alt={localLightbox.name}
              className="max-h-[82vh] max-w-full rounded-xl object-contain shadow-2xl"
            />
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
