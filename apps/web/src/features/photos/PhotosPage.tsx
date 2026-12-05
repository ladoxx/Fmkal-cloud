import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Download,
  FolderPlus,
  Image as ImageIcon,
  Info,
  Loader2,
  MapPin,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Share2,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import type {
  MediaQueueStatsDto,
  PhotoAlbumDto,
  PhotoItemDto,
  PhotoMapPointDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassCardSkeletonGrid,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { fetchFileBlob } from '../files/filesApi';
import { DeviceMediaStrip } from '../devices/DeviceMediaStrip';
import {
  addAlbumItems,
  createAlbum,
  deleteAlbum,
  fetchPhotoThumbnailUrl,
  getMediaQueueStats,
  getPhotoMapPoints,
  listAlbums,
  listPhotos,
  removeAlbumItem,
  scanPhotoLibrary,
  toggleShareAlbum,
} from './photosApi';
import type { PhotoThumbnailSize } from './photosApi';

type PhotosTab = 'timeline' | 'albums' | 'map';

interface PhotoGroup {
  readonly dateKey: string;
  readonly items: readonly PhotoItemDto[];
}

interface PhotoThumbProps {
  readonly fileId: string;
  readonly alt: string;
  readonly size?: PhotoThumbnailSize;
  readonly className?: string;
}

function PhotoThumb({
  fileId,
  alt,
  size = 'sm',
  className = '',
}: PhotoThumbProps) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);

    void fetchPhotoThumbnailUrl(fileId, size)
      .then((url) => {
        if (!cancelled) {
          setSrc(url);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [fileId, size]);

  if (failed || !src) {
    return (
      <div
        className={`flex items-center justify-center bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)] ${className}`}
      >
        <ImageIcon size={24} aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      className={`object-cover ${className}`}
    />
  );
}

function projectCoordinate(
  lat: number,
  lng: number,
): { readonly x: number; readonly y: number } {
  const clampedLat = Math.max(-85, Math.min(85, lat));
  const clampedLng = Math.max(-180, Math.min(180, lng));
  return {
    x: ((clampedLng + 180) / 360) * 1000,
    y: ((90 - clampedLat) / 180) * 500,
  };
}

export function PhotosPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const isDemo = user?.role === UserRole.DEMO;

  // Navigation & filters
  const [activeTab, setActiveTab] = useState<PhotosTab>('timeline');
  const [activeAlbumId, setActiveAlbumId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);

  // Data state
  const [photos, setPhotos] = useState<readonly PhotoItemDto[]>([]);
  const [albums, setAlbums] = useState<readonly PhotoAlbumDto[]>([]);
  const [mapPoints, setMapPoints] = useState<readonly PhotoMapPointDto[]>([]);
  const [queueStats, setQueueStats] = useState<MediaQueueStatsDto | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Multi-select mode
  const [selectMode, setSelectMode] = useState<boolean>(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [targetAlbumId, setTargetAlbumId] = useState<string>('');
  const [addingToAlbum, setAddingToAlbum] = useState<boolean>(false);
  const [downloadingBatch, setDownloadingBatch] = useState<boolean>(false);

  // Create Album modal
  const [createAlbumOpen, setCreateAlbumOpen] = useState<boolean>(false);
  const [newAlbumName, setNewAlbumName] = useState<string>('');
  const [newAlbumDesc, setNewAlbumDesc] = useState<string>('');
  const [creatingAlbum, setCreatingAlbum] = useState<boolean>(false);
  const [createAlbumError, setCreateAlbumError] = useState<string | null>(null);

  // Lightbox & Slideshow state
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [lightboxLoading, setLightboxLoading] = useState<boolean>(false);
  const [slideshowPlaying, setSlideshowPlaying] = useState<boolean>(false);
  const [showExifPanel, setShowExifPanel] = useState<boolean>(true);
  const lightboxUrlRef = useRef<string | null>(null);

  // Debounce search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 240);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  const resolveError = useCallback(
    (error: unknown): string => {
      const fallback = t('common.errorGeneric');
      if (isApiError(error) && i18n.exists(error.messageKey)) {
        return t(error.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const formatDateLabel = useCallback(
    (isoDate: string): string => {
      const date = new Date(isoDate);
      if (Number.isNaN(date.getTime())) {
        return isoDate;
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'long',
      }).format(date);
    },
    [i18n.language],
  );

  const formatDateTime = useCallback(
    (isoString: string | null): string => {
      if (!isoString) {
        return '—';
      }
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

  const loadPhotosAndMeta = useCallback(async (): Promise<void> => {
    setLoading(true);
    setBannerError(null);
    try {
      const [photosData, albumsData, pointsData, statsData] =
        await Promise.all([
          listPhotos({
            search: debouncedSearch || undefined,
            albumId: activeAlbumId,
            favoritesOnly: favoritesOnly || undefined,
          }),
          listAlbums(),
          getPhotoMapPoints(),
          getMediaQueueStats(),
        ]);

      setPhotos(photosData);
      setAlbums(albumsData);
      setMapPoints(pointsData);
      setQueueStats(statsData);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [activeAlbumId, debouncedSearch, favoritesOnly, resolveError]);

  useEffect(() => {
    void loadPhotosAndMeta();
  }, [loadPhotosAndMeta]);

  const groupedPhotos = useMemo<readonly PhotoGroup[]>(() => {
    const map = new Map<string, PhotoItemDto[]>();
    photos.forEach((photo) => {
      const rawDate = photo.takenAt ?? photo.createdAt;
      const dateKey = rawDate.slice(0, 10);
      const list = map.get(dateKey);
      if (list) {
        list.push(photo);
      } else {
        map.set(dateKey, [photo]);
      }
    });
    return Array.from(map.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([dateKey, items]) => ({ dateKey, items }));
  }, [photos]);

  const activeAlbum = useMemo(
    () => albums.find((a) => a.id === activeAlbumId) ?? null,
    [activeAlbumId, albums],
  );

  const currentLightboxPhoto: PhotoItemDto | null =
    lightboxIndex !== null &&
    lightboxIndex >= 0 &&
    lightboxIndex < photos.length
      ? photos[lightboxIndex]
      : null;

  // Load full image for Lightbox
  useEffect(() => {
    if (!currentLightboxPhoto) {
      if (lightboxUrlRef.current) {
        URL.revokeObjectURL(lightboxUrlRef.current);
        lightboxUrlRef.current = null;
      }
      setLightboxUrl(null);
      setSlideshowPlaying(false);
      return;
    }

    let cancelled = false;
    setLightboxLoading(true);

    void fetchFileBlob(currentLightboxPhoto.fileId, true)
      .then(({ objectUrl }) => {
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        if (lightboxUrlRef.current) {
          URL.revokeObjectURL(lightboxUrlRef.current);
        }
        lightboxUrlRef.current = objectUrl;
        setLightboxUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) {
          setLightboxUrl(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLightboxLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentLightboxPhoto]);

  // Cleanup lightbox URL on unmount
  useEffect(() => {
    return () => {
      if (lightboxUrlRef.current) {
        URL.revokeObjectURL(lightboxUrlRef.current);
        lightboxUrlRef.current = null;
      }
    };
  }, []);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (lightboxIndex === null || photos.length === 0) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setLightboxIndex(null);
      } else if (event.key === 'ArrowRight') {
        setLightboxIndex((prev) =>
          prev === null ? null : (prev + 1) % photos.length,
        );
      } else if (event.key === 'ArrowLeft') {
        setLightboxIndex((prev) =>
          prev === null ? null : (prev - 1 + photos.length) % photos.length,
        );
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [lightboxIndex, photos.length]);

  // Slideshow timer
  useEffect(() => {
    if (!slideshowPlaying || lightboxIndex === null || photos.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      setLightboxIndex((prev) =>
        prev === null ? null : (prev + 1) % photos.length,
      );
    }, 3500);
    return () => {
      window.clearInterval(timer);
    };
  }, [lightboxIndex, photos.length, slideshowPlaying]);

  // --- Handlers ---
  const handleScanLibrary = async (): Promise<void> => {
    setScanning(true);
    setBannerError(null);
    try {
      await scanPhotoLibrary();
      await loadPhotosAndMeta();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setScanning(false);
    }
  };

  const toggleSelectPhoto = (fileId: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        next.add(fileId);
      }
      return next;
    });
  };

  const handleToggleSelectMode = (): void => {
    setSelectMode((prev) => {
      if (prev) {
        setSelectedIds(new Set());
      }
      return !prev;
    });
  };

  const handleDownloadSingle = async (photo: PhotoItemDto): Promise<void> => {
    try {
      const { objectUrl } = await fetchFileBlob(photo.fileId, false);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = photo.name;
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, 1500);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    }
  };

  const handleDownloadSelected = async (): Promise<void> => {
    const selectedPhotos = photos.filter((p) => selectedIds.has(p.fileId));
    if (selectedPhotos.length === 0) {
      return;
    }
    setDownloadingBatch(true);
    try {
      for (const photo of selectedPhotos) {
        await handleDownloadSingle(photo);
      }
    } finally {
      setDownloadingBatch(false);
    }
  };

  const handleAddSelectedToAlbum = async (): Promise<void> => {
    if (!targetAlbumId || selectedIds.size === 0) {
      return;
    }
    setAddingToAlbum(true);
    setBannerError(null);
    try {
      await addAlbumItems(targetAlbumId, Array.from(selectedIds));
      setSelectedIds(new Set());
      setSelectMode(false);
      await loadPhotosAndMeta();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setAddingToAlbum(false);
    }
  };

  const handleRemoveFromActiveAlbum = async (
    fileId: string,
  ): Promise<void> => {
    if (!activeAlbumId) {
      return;
    }
    setBusyId(fileId);
    setBannerError(null);
    try {
      await removeAlbumItem(activeAlbumId, fileId);
      await loadPhotosAndMeta();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateAlbum = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = newAlbumName.trim();
    if (!trimmed) {
      return;
    }
    setCreatingAlbum(true);
    setCreateAlbumError(null);
    try {
      await createAlbum({
        name: trimmed,
        description: newAlbumDesc.trim() || undefined,
      });
      setCreateAlbumOpen(false);
      setNewAlbumName('');
      setNewAlbumDesc('');
      await loadPhotosAndMeta();
    } catch (error: unknown) {
      setCreateAlbumError(resolveError(error));
    } finally {
      setCreatingAlbum(false);
    }
  };

  const handleToggleShareAlbum = async (
    album: PhotoAlbumDto,
  ): Promise<void> => {
    if (isDemo) {
      return;
    }
    setBusyId(album.id);
    setBannerError(null);
    try {
      await toggleShareAlbum(album.id);
      await loadPhotosAndMeta();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAlbum = async (albumId: string): Promise<void> => {
    setBusyId(albumId);
    setBannerError(null);
    try {
      await deleteAlbum(albumId);
      if (activeAlbumId === albumId) {
        setActiveAlbumId(null);
      }
      await loadPhotosAndMeta();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const openPhotoInLightboxById = (fileId: string): void => {
    const idx = photos.findIndex((p) => p.fileId === fileId);
    if (idx !== -1) {
      setLightboxIndex(idx);
    }
  };

  const pendingQueueCount =
    (queueStats?.waiting ?? 0) + (queueStats?.active ?? 0);

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <ImageIcon
              size={20}
              className="text-[var(--fmkal-glow-purple)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('photos.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('photos.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {queueStats && pendingQueueCount > 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              {t('photos.queueStatus')}: {pendingQueueCount}
            </span>
          )}

          <GlassButton
            variant="glass"
            size="sm"
            loading={scanning}
            onClick={() => void handleScanLibrary()}
            leftIcon={<RefreshCw size={14} />}
          >
            {scanning ? t('photos.scanning') : t('photos.scanLibrary')}
          </GlassButton>

          <GlassButton
            variant="primary"
            size="sm"
            onClick={() => {
              setCreateAlbumError(null);
              setCreateAlbumOpen(true);
            }}
            leftIcon={<FolderPlus size={14} />}
          >
            {t('photos.createAlbum')}
          </GlassButton>
        </div>
      </section>

      {/* Connected Devices Media Strip (v2) */}
      <DeviceMediaStrip kind="photos" />

      {/* Tabs & Controls */}
      <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="sm">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* 3 Glassy Tabs */}
            <div
              role="tablist"
              aria-label={t('photos.title')}
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'timeline'}
                onClick={() => setActiveTab('timeline')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'timeline'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {t('photos.timelineTab')}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'albums'}
                onClick={() => setActiveTab('albums')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'albums'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {t('photos.albumsTab')} ({albums.length})
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'map'}
                onClick={() => setActiveTab('map')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'map'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <MapPin size={13} aria-hidden="true" />
                {t('photos.mapTab')} ({mapPoints.length})
              </button>
            </div>

            {/* Search, Favorites, Select Mode */}
            {activeTab === 'timeline' && (
              <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[240px]">
                <div className="w-full sm:w-64">
                  <GlassInput
                    size="sm"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t('photos.searchPlaceholder')}
                    leftIcon={<Search size={14} />}
                    aria-label={t('photos.searchPlaceholder')}
                  />
                </div>

                <GlassButton
                  variant={favoritesOnly ? 'primary' : 'glass'}
                  size="sm"
                  onClick={() => setFavoritesOnly((prev) => !prev)}
                  leftIcon={
                    <Star
                      size={14}
                      fill={favoritesOnly ? 'currentColor' : 'none'}
                    />
                  }
                >
                  {t('photos.favoritesOnly')}
                </GlassButton>

                <GlassButton
                  variant={selectMode ? 'emerald' : 'glass'}
                  size="sm"
                  onClick={handleToggleSelectMode}
                  leftIcon={<CheckSquare size={14} />}
                >
                  {t('photos.selectMode')}
                </GlassButton>
              </div>
            )}
          </div>

          {/* Active Album Filter Bar */}
          {activeAlbum && activeTab === 'timeline' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)] text-xs">
              <div className="flex items-center gap-2">
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={() => setActiveAlbumId(null)}
                  leftIcon={<ArrowLeft size={13} />}
                >
                  {t('common.back')}
                </GlassButton>
                <span className="font-semibold text-[var(--fmkal-text-primary)]">
                  {activeAlbum.name}
                </span>
              </div>
              <span className="text-[var(--fmkal-text-muted)]">
                {photos.length} {t('photos.photoCount')}
              </span>
            </div>
          )}

          {/* Multi-Select Batch Action Bar */}
          {selectMode && selectedIds.size > 0 && activeTab === 'timeline' && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--fmkal-surface-divider)]">
              <span className="text-xs font-medium text-[var(--fmkal-accent-electric)]">
                {selectedIds.size} {t('photos.selectedPhotos')}
              </span>

              <div className="flex flex-wrap items-center gap-2">
                {albums.length > 0 && (
                  <>
                    <select
                      value={targetAlbumId}
                      onChange={(e) => setTargetAlbumId(e.target.value)}
                      className="rounded-xl px-2.5 py-1.5 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                    >
                      <option value="">{t('photos.addToAlbum')}...</option>
                      {albums.map((alb) => (
                        <option key={alb.id} value={alb.id}>
                          {alb.name}
                        </option>
                      ))}
                    </select>
                    <GlassButton
                      variant="emerald"
                      size="sm"
                      disabled={!targetAlbumId}
                      loading={addingToAlbum}
                      onClick={() => void handleAddSelectedToAlbum()}
                      leftIcon={<Plus size={13} />}
                    >
                      {t('photos.addToAlbum')}
                    </GlassButton>
                  </>
                )}

                <GlassButton
                  variant="glass"
                  size="sm"
                  loading={downloadingBatch}
                  onClick={() => void handleDownloadSelected()}
                  leftIcon={<Download size={13} />}
                >
                  {t('photos.downloadSelected')}
                </GlassButton>
              </div>
            </div>
          )}
        </div>
      </AmbientGlowCard>

      {/* Error Banner */}
      {bannerError && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <AlertTriangle
            size={16}
            className="text-[var(--fmkal-accent-danger)] shrink-0"
            aria-hidden="true"
          />
          <span>{bannerError}</span>
        </div>
      )}

      {/* Main Content */}
      {loading ? (
        <GlassCardSkeletonGrid
          count={10}
          columnsClass="grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
          cardHeightClass="aspect-square"
        />
      ) : activeTab === 'timeline' ? (
        /* TAB 1: TIMELINE */
        groupedPhotos.length === 0 ? (
          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="lg">
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <ImageIcon
                size={30}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="max-w-md text-sm text-[var(--fmkal-text-secondary)]">
                {t('photos.emptyGallery')}
              </p>
              <GlassButton
                variant="glass"
                size="sm"
                loading={scanning}
                onClick={() => void handleScanLibrary()}
                leftIcon={<RefreshCw size={14} />}
              >
                {t('photos.scanLibrary')}
              </GlassButton>
            </div>
          </AmbientGlowCard>
        ) : (
          <div className="flex flex-col gap-6">
            {groupedPhotos.map((group) => (
              <section key={group.dateKey} className="flex flex-col gap-3">
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] px-1">
                  {formatDateLabel(group.dateKey)}
                </h2>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {group.items.map((photo) => {
                    const isSelected = selectedIds.has(photo.fileId);
                    return (
                      <div
                        key={photo.fileId}
                        className={`group relative aspect-square rounded-2xl overflow-hidden border transition-all bg-[var(--fmkal-surface-card)] ${
                          isSelected
                            ? 'border-[var(--fmkal-accent-electric)] ring-2 ring-[var(--fmkal-accent-electric)]'
                            : 'border-[var(--fmkal-border-glass)] hover:border-[var(--fmkal-border-strong)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (selectMode) {
                              toggleSelectPhoto(photo.fileId);
                            } else {
                              openPhotoInLightboxById(photo.fileId);
                            }
                          }}
                          className="w-full h-full block cursor-pointer"
                        >
                          <PhotoThumb
                            fileId={photo.fileId}
                            alt={photo.name}
                            size="sm"
                            className="w-full h-full transition-transform duration-300 group-hover:scale-105"
                          />
                        </button>

                        {/* Top-left selection badge */}
                        {selectMode && (
                          <button
                            type="button"
                            onClick={() => toggleSelectPhoto(photo.fileId)}
                            aria-label={photo.name}
                            className={`absolute top-2 left-2 w-6 h-6 rounded-full flex items-center justify-center border cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--fmkal-accent-electric)] border-transparent text-[var(--fmkal-text-on-accent)]'
                                : 'bg-[var(--fmkal-bg-backdrop)] border-[var(--fmkal-border-highlight)]'
                            }`}
                          >
                            {isSelected && <Check size={13} />}
                          </button>
                        )}

                        {/* Top-right indicators */}
                        <div className="absolute top-2 right-2 flex items-center gap-1">
                          {photo.isFavorite && (
                            <span className="p-1 rounded-full bg-[var(--fmkal-bg-backdrop)] text-[var(--fmkal-glow-amber)]">
                              <Star
                                size={12}
                                fill="currentColor"
                                aria-hidden="true"
                              />
                            </span>
                          )}
                          {activeAlbumId && (
                            <button
                              type="button"
                              disabled={busyId === photo.fileId}
                              onClick={() =>
                                void handleRemoveFromActiveAlbum(photo.fileId)
                              }
                              title={t('photos.removeFromAlbum')}
                              aria-label={t('photos.removeFromAlbum')}
                              className="p-1 rounded-full bg-[var(--fmkal-bg-backdrop)] text-[var(--fmkal-text-primary)] hover:text-[var(--fmkal-accent-danger)] cursor-pointer"
                            >
                              <X size={12} aria-hidden="true" />
                            </button>
                          )}
                        </div>

                        {/* Cinematic bottom gradient caption on hover */}
                        <div className="pointer-events-none absolute inset-x-0 bottom-0 pt-8 pb-2.5 px-2.5 bg-gradient-to-t from-black/80 via-black/40 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200">
                          <p className="text-[11px] font-medium text-white truncate drop-shadow-sm">
                            {photo.name}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )
      ) : activeTab === 'albums' ? (
        /* TAB 2: ALBUMS */
        albums.length === 0 ? (
          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="lg">
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <FolderPlus
                size={30}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-sm text-[var(--fmkal-text-secondary)]">
                {t('photos.noAlbums')}
              </p>
              <GlassButton
                variant="primary"
                size="sm"
                onClick={() => setCreateAlbumOpen(true)}
                leftIcon={<Plus size={14} />}
              >
                {t('photos.createAlbum')}
              </GlassButton>
            </div>
          </AmbientGlowCard>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {albums.map((album) => {
              const isBusy = busyId === album.id;
              return (
                <AmbientGlowCard
                  key={album.id}
                  glow="purple"
                  glowIntensity="subtle"
                  interactive
                  padding="none"
                >
                  <div className="flex flex-col">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveAlbumId(album.id);
                        setActiveTab('timeline');
                      }}
                      className="h-44 w-full overflow-hidden block cursor-pointer"
                    >
                      {album.coverFileId ? (
                        <PhotoThumb
                          fileId={album.coverFileId}
                          alt={album.name}
                          size="md"
                          className="w-full h-full"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)]">
                          <ImageIcon size={32} aria-hidden="true" />
                        </div>
                      )}
                    </button>

                    <div className="p-4 flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                            {album.name}
                          </h3>
                          {album.description && (
                            <p className="mt-0.5 text-xs text-[var(--fmkal-text-secondary)] truncate">
                              {album.description}
                            </p>
                          )}
                          <p className="mt-1 text-xs text-[var(--fmkal-text-muted)]">
                            {album.photoCount} {t('photos.photoCount')}
                          </p>
                        </div>

                        {album.isShared && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
                            {t('photos.sharedBadge')}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                        <GlassButton
                          variant="glass"
                          size="sm"
                          disabled={isDemo}
                          loading={isBusy}
                          title={
                            isDemo ? t('photos.demoShareLocked') : undefined
                          }
                          onClick={() => void handleToggleShareAlbum(album)}
                          leftIcon={<Share2 size={13} />}
                        >
                          {album.isShared
                            ? t('photos.unshareAlbum')
                            : t('photos.shareAlbum')}
                        </GlassButton>

                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={isBusy}
                          onClick={() => void handleDeleteAlbum(album.id)}
                          leftIcon={<Trash2 size={13} />}
                        >
                          {t('photos.deleteAlbum')}
                        </GlassButton>
                      </div>
                    </div>
                  </div>
                </AmbientGlowCard>
              );
            })}
          </div>
        )
      ) : (
        /* TAB 3: MAP VIEW */
        <div className="flex flex-col gap-4">
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            {mapPoints.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-12 text-center">
                <MapPin
                  size={28}
                  className="text-[var(--fmkal-text-muted)]"
                  aria-hidden="true"
                />
                <p className="text-sm text-[var(--fmkal-text-secondary)]">
                  {t('photos.mapEmpty')}
                </p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-secondary)]">
                  <span className="font-medium text-[var(--fmkal-text-primary)]">
                    {t('photos.mapTab')}
                  </span>
                  <span>
                    {mapPoints.length} {t('photos.mapLocationsCount')}
                  </span>
                </div>

                {/* Equirectangular SVG World Map */}
                <div className="w-full overflow-hidden rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]">
                  <svg
                    viewBox="0 0 1000 500"
                    className="w-full h-auto block"
                    role="img"
                    aria-label={t('photos.mapTab')}
                  >
                    {/* Latitude / Longitude Graticule */}
                    {[100, 200, 250, 300, 400].map((y) => (
                      <line
                        key={`lat-${y}`}
                        x1="0"
                        y1={y}
                        x2="1000"
                        y2={y}
                        stroke="var(--fmkal-surface-divider)"
                        strokeWidth={y === 250 ? 1.2 : 0.7}
                      />
                    ))}
                    {[125, 250, 375, 500, 625, 750, 875].map((x) => (
                      <line
                        key={`lng-${x}`}
                        x1={x}
                        y1="0"
                        x2={x}
                        y2="500"
                        stroke="var(--fmkal-surface-divider)"
                        strokeWidth={x === 500 ? 1.2 : 0.7}
                      />
                    ))}

                    {/* Stylized Continent Silhouettes (Token-driven) */}
                    <g fill="var(--fmkal-surface-glass-strong)" opacity={0.85}>
                      <path d="M90,90 L240,80 L285,155 L245,215 L180,235 L140,185 Z" />
                      <path d="M235,255 L315,265 L350,340 L300,440 L255,415 L230,320 Z" />
                      <path d="M445,85 L560,75 L590,145 L515,170 L450,155 Z" />
                      <path d="M460,185 L580,185 L615,280 L555,400 L495,380 L455,260 Z" />
                      <path d="M585,80 L840,95 L875,185 L790,255 L665,245 L595,175 Z" />
                      <path d="M775,315 L885,320 L900,395 L815,410 L765,365 Z" />
                    </g>

                    {/* Photo GPS Pins */}
                    {mapPoints.map((point) => {
                      const { x, y } = projectCoordinate(
                        point.latitude,
                        point.longitude,
                      );
                      return (
                        <g
                          key={point.fileId}
                          onClick={() => openPhotoInLightboxById(point.fileId)}
                          className="cursor-pointer"
                        >
                          <circle
                            cx={x}
                            cy={y}
                            r={12}
                            fill="var(--fmkal-glow-emerald-soft)"
                          />
                          <circle
                            cx={x}
                            cy={y}
                            r={5}
                            fill="var(--fmkal-glow-cyan)"
                            stroke="var(--fmkal-bg-canvas)"
                            strokeWidth={1.5}
                          />
                          <title>{point.name}</title>
                        </g>
                      );
                    })}
                  </svg>
                </div>

                {/* Location List */}
                <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {mapPoints.map((point) => (
                    <li key={`loc-${point.fileId}`}>
                      <button
                        type="button"
                        onClick={() => openPhotoInLightboxById(point.fileId)}
                        className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] hover:border-[var(--fmkal-border-strong)] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <MapPin
                            size={14}
                            className="text-[var(--fmkal-glow-cyan)] shrink-0"
                            aria-hidden="true"
                          />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate">
                              {point.name}
                            </p>
                            <p className="text-[11px] font-mono text-[var(--fmkal-text-muted)]">
                              {point.latitude.toFixed(4)},{' '}
                              {point.longitude.toFixed(4)}
                            </p>
                          </div>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </AmbientGlowCard>
        </div>
      )}

      {/* Create Album Modal */}
      <CyberGlassModal
        open={createAlbumOpen}
        onClose={() => setCreateAlbumOpen(false)}
        closeAriaLabel={t('common.close')}
        state={
          createAlbumError
            ? 'error'
            : creatingAlbum
              ? 'verifying'
              : 'default'
        }
        maxWidth="sm"
        headerIcon={<FolderPlus size={18} />}
        title={t('photos.createAlbum')}
      >
        <form
          onSubmit={(e) => void handleCreateAlbum(e)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            label={t('photos.albumName')}
            value={newAlbumName}
            onChange={(e) => setNewAlbumName(e.target.value)}
            errorText={createAlbumError ?? undefined}
            required
            autoFocus
          />
          <GlassInput
            label={t('photos.albumDescription')}
            value={newAlbumDesc}
            onChange={(e) => setNewAlbumDesc(e.target.value)}
          />
          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setCreateAlbumOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={creatingAlbum}
            >
              {t('photos.createAlbum')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Fullscreen Lightbox, Slideshow & EXIF Panel */}
      {currentLightboxPhoto && lightboxIndex !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={currentLightboxPhoto.name}
          className="fixed inset-0 z-50 flex flex-col bg-[var(--fmkal-bg-backdrop)] backdrop-blur-2xl"
        >
          {/* Lightbox Top Bar */}
          <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)]">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                {currentLightboxPhoto.name}
              </p>
              <p className="text-xs text-[var(--fmkal-text-muted)]">
                {lightboxIndex + 1} / {photos.length}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <GlassButton
                variant={slideshowPlaying ? 'emerald' : 'glass'}
                size="sm"
                onClick={() => setSlideshowPlaying((prev) => !prev)}
                leftIcon={
                  slideshowPlaying ? <Pause size={14} /> : <Play size={14} />
                }
              >
                {slideshowPlaying
                  ? t('photos.pauseSlideshow')
                  : t('photos.slideshow')}
              </GlassButton>

              <GlassButton
                variant="glass"
                size="sm"
                onClick={() => void handleDownloadSingle(currentLightboxPhoto)}
                leftIcon={<Download size={14} />}
              >
                {t('files.download')}
              </GlassButton>

              <GlassButton
                variant={showExifPanel ? 'primary' : 'glass'}
                size="sm"
                onClick={() => setShowExifPanel((prev) => !prev)}
                leftIcon={<Info size={14} />}
              >
                {t('photos.exifInfo')}
              </GlassButton>

              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => setLightboxIndex(null)}
                aria-label={t('common.close')}
                leftIcon={<X size={15} />}
              >
                {t('common.close')}
              </GlassButton>
            </div>
          </header>

          {/* Lightbox Main Stage + EXIF Sidebar */}
          <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
            <div className="relative flex-1 min-h-0 flex items-center justify-center p-4">
              {photos.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIndex(
                      (lightboxIndex - 1 + photos.length) % photos.length,
                    )
                  }
                  aria-label={t('common.back')}
                  className="absolute left-4 z-10 p-2.5 rounded-full bg-[var(--fmkal-surface-modal)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-glass-hover)] cursor-pointer"
                >
                  <ChevronLeft size={20} aria-hidden="true" />
                </button>
              )}

              {lightboxLoading ? (
                <Loader2
                  size={28}
                  className="animate-spin text-[var(--fmkal-accent-electric)]"
                  aria-hidden="true"
                />
              ) : lightboxUrl ? (
                <img
                  src={lightboxUrl}
                  alt={currentLightboxPhoto.name}
                  className="max-h-full max-w-full object-contain rounded-xl"
                />
              ) : (
                <PhotoThumb
                  fileId={currentLightboxPhoto.fileId}
                  alt={currentLightboxPhoto.name}
                  size="md"
                  className="max-h-full max-w-full rounded-xl"
                />
              )}

              {photos.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIndex((lightboxIndex + 1) % photos.length)
                  }
                  aria-label={t('common.next')}
                  className="absolute right-4 z-10 p-2.5 rounded-full bg-[var(--fmkal-surface-modal)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-glass-hover)] cursor-pointer"
                >
                  <ChevronRight size={20} aria-hidden="true" />
                </button>
              )}
            </div>

            {/* Collapsible EXIF Info Panel */}
            {showExifPanel && (
              <aside className="w-full lg:w-80 border-t lg:border-t-0 lg:border-l border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)] p-4 overflow-y-auto">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] mb-3 flex items-center gap-2">
                  <Camera size={14} aria-hidden="true" />
                  <span>{t('photos.exifInfo')}</span>
                </h3>

                {!currentLightboxPhoto.exif ? (
                  <p className="text-xs text-[var(--fmkal-text-secondary)]">
                    {t('photos.noExif')}
                  </p>
                ) : (
                  <dl className="flex flex-col gap-2.5 text-xs">
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--fmkal-text-muted)]">
                        {t('photos.camera')}
                      </dt>
                      <dd className="text-[var(--fmkal-text-primary)] text-right">
                        {[
                          currentLightboxPhoto.exif.cameraMake,
                          currentLightboxPhoto.exif.cameraModel,
                        ]
                          .filter(Boolean)
                          .join(' ') || '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--fmkal-text-muted)]">
                        {t('photos.resolution')}
                      </dt>
                      <dd className="text-[var(--fmkal-text-primary)]">
                        {currentLightboxPhoto.exif.width &&
                        currentLightboxPhoto.exif.height
                          ? `${currentLightboxPhoto.exif.width} × ${currentLightboxPhoto.exif.height}`
                          : '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--fmkal-text-muted)]">
                        {t('photos.dateTaken')}
                      </dt>
                      <dd className="text-[var(--fmkal-text-primary)]">
                        {formatDateTime(
                          currentLightboxPhoto.exif.takenAt ??
                            currentLightboxPhoto.takenAt,
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--fmkal-text-muted)]">
                        {t('photos.iso')}
                      </dt>
                      <dd className="text-[var(--fmkal-text-primary)]">
                        {currentLightboxPhoto.exif.iso ?? '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--fmkal-text-muted)]">
                        {t('photos.aperture')}
                      </dt>
                      <dd className="text-[var(--fmkal-text-primary)]">
                        {currentLightboxPhoto.exif.aperture ?? '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-[var(--fmkal-text-muted)]">
                        {t('photos.shutterSpeed')}
                      </dt>
                      <dd className="text-[var(--fmkal-text-primary)]">
                        {currentLightboxPhoto.exif.shutterSpeed ?? '—'}
                      </dd>
                    </div>
                    {currentLightboxPhoto.exif.latitude !== null &&
                      currentLightboxPhoto.exif.longitude !== null && (
                        <div className="flex justify-between gap-2">
                          <dt className="text-[var(--fmkal-text-muted)]">
                            {t('photos.location')}
                          </dt>
                          <dd className="font-mono text-[var(--fmkal-text-primary)]">
                            {currentLightboxPhoto.exif.latitude.toFixed(4)},{' '}
                            {currentLightboxPhoto.exif.longitude.toFixed(4)}
                          </dd>
                        </div>
                      )}
                  </dl>
                )}
              </aside>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
