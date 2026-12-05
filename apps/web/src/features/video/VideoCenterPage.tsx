import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Film,
  Gauge,
  History,
  Loader2,
  Maximize,
  Play,
  RefreshCw,
  Search,
  Share2,
  Subtitles,
  Video,
  X,
} from 'lucide-react';
import type { VideoFolderOptionDto, VideoItemDto } from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { DeviceMediaStrip } from '../devices/DeviceMediaStrip';
import {
  createVideoStreamToken,
  fetchSubtitleVttUrl,
  fetchVideoPosterUrl,
  listVideoFolders,
  listVideoHistory,
  listVideos,
  saveVideoProgress,
  scanVideos,
} from './videoApi';

export interface VideoCenterPageProps {
  readonly onOpenSharing?: () => void;
}

type VideoTab = 'library' | 'continue' | 'history';

const PLAYBACK_SPEEDS: readonly number[] = [0.5, 1, 1.25, 1.5, 2];
const PROGRESS_SAVE_INTERVAL_MS = 5000;

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const paddedSecs = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${paddedSecs}`;
  }
  return `${mins}:${paddedSecs}`;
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

interface VideoPosterProps {
  readonly fileId: string;
  readonly hasPoster: boolean;
  readonly alt: string;
}

function VideoPoster({ fileId, hasPoster, alt }: VideoPosterProps) {
  const [posterUrl, setPosterUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!hasPoster) {
      setPosterUrl(null);
      return;
    }
    let cancelled = false;
    void fetchVideoPosterUrl(fileId).then((url) => {
      if (!cancelled) {
        setPosterUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fileId, hasPoster]);

  if (!posterUrl) {
    return (
      <div className="w-full h-full flex items-center justify-center bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)]">
        <Film size={32} aria-hidden="true" />
      </div>
    );
  }

  return (
    <img
      src={posterUrl}
      alt={alt}
      loading="lazy"
      className="w-full h-full object-cover"
    />
  );
}

export function VideoCenterPage({ onOpenSharing }: VideoCenterPageProps) {
  const { t, i18n } = useTranslation();

  // Tabs & filters
  const [activeTab, setActiveTab] = useState<VideoTab>('library');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');

  // Listing state
  const [videos, setVideos] = useState<readonly VideoItemDto[]>([]);
  const [folders, setFolders] = useState<readonly VideoFolderOptionDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Player modal state
  const [activeVideo, setActiveVideo] = useState<VideoItemDto | null>(null);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [playerLoading, setPlayerLoading] = useState<boolean>(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [selectedSubId, setSelectedSubId] = useState<string>('');
  const [subtitleVttUrl, setSubtitleVttUrl] = useState<string | null>(null);

  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const hasResumedRef = useRef<boolean>(false);
  const lastSavedAtRef = useRef<number>(0);
  const subtitleUrlRef = useRef<string | null>(null);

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

  const loadData = useCallback(async (): Promise<void> => {
    setLoading(true);
    setBannerError(null);
    try {
      const [foldersData, videosData] = await Promise.all([
        listVideoFolders(),
        activeTab === 'history'
          ? listVideoHistory()
          : listVideos({
              folderId: activeTab === 'library' ? selectedFolderId : null,
              search: debouncedSearch || undefined,
              continueOnly: activeTab === 'continue' ? true : undefined,
            }),
      ]);

      setFolders(foldersData);
      setVideos(videosData);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [activeTab, debouncedSearch, resolveError, selectedFolderId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const displayedVideos = useMemo(() => {
    if (activeTab !== 'history' || !debouncedSearch) {
      return videos;
    }
    const q = debouncedSearch.toLowerCase();
    return videos.filter((v) => v.name.toLowerCase().includes(q));
  }, [activeTab, debouncedSearch, videos]);

  const handleScanVideos = async (): Promise<void> => {
    setScanning(true);
    setBannerError(null);
    try {
      await scanVideos();
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setScanning(false);
    }
  };

  // --- Video Progress Persistence ---
  const flushProgress = useCallback(
    async (video: VideoItemDto, markCompleted = false): Promise<void> => {
      const el = videoElRef.current;
      if (!el) {
        return;
      }
      const duration = Number.isFinite(el.duration)
        ? Math.floor(el.duration)
        : Math.floor(video.durationSec ?? 0);
      const position = markCompleted
        ? duration
        : Math.floor(el.currentTime || 0);

      if (duration <= 0 && position <= 0) {
        return;
      }

      lastSavedAtRef.current = Date.now();
      try {
        await saveVideoProgress(video.fileId, {
          positionSec: position,
          durationSec: duration,
          completed: markCompleted || undefined,
        });
      } catch {
        // Silent background progress failure to avoid interrupting playback
      }
    },
    [],
  );

  // --- Open / Close Player ---
  const openPlayer = async (video: VideoItemDto): Promise<void> => {
    hasResumedRef.current = false;
    lastSavedAtRef.current = 0;
    setActiveVideo(video);
    setStreamUrl(null);
    setPlayerError(null);
    setPlayerLoading(true);
    setPlaybackRate(1);
    setSelectedSubId('');
    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
      subtitleUrlRef.current = null;
    }
    setSubtitleVttUrl(null);

    try {
      const tokenRes = await createVideoStreamToken(video.fileId);
      setStreamUrl(tokenRes.streamUrl);
    } catch (error: unknown) {
      setPlayerError(resolveError(error));
    } finally {
      setPlayerLoading(false);
    }
  };

  const closePlayer = useCallback(async (): Promise<void> => {
    if (activeVideo) {
      await flushProgress(activeVideo, false);
    }
    if (subtitleUrlRef.current) {
      URL.revokeObjectURL(subtitleUrlRef.current);
      subtitleUrlRef.current = null;
    }
    setSubtitleVttUrl(null);
    setActiveVideo(null);
    setStreamUrl(null);
    setPlayerError(null);
    void loadData();
  }, [activeVideo, flushProgress, loadData]);

  // Escape closes player
  useEffect(() => {
    if (!activeVideo) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        void closePlayer();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeVideo, closePlayer]);

  // Cleanup subtitle URL on unmount
  useEffect(() => {
    return () => {
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = null;
      }
    };
  }, []);

  // Load selected subtitle WebVTT blob
  useEffect(() => {
    if (!activeVideo || !selectedSubId) {
      if (subtitleUrlRef.current) {
        URL.revokeObjectURL(subtitleUrlRef.current);
        subtitleUrlRef.current = null;
      }
      setSubtitleVttUrl(null);
      return;
    }

    let cancelled = false;
    void fetchSubtitleVttUrl(activeVideo.fileId, selectedSubId)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        if (subtitleUrlRef.current) {
          URL.revokeObjectURL(subtitleUrlRef.current);
        }
        subtitleUrlRef.current = url;
        setSubtitleVttUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          setSubtitleVttUrl(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeVideo, selectedSubId]);

  // Sync playback rate to HTMLVideoElement
  useEffect(() => {
    if (videoElRef.current) {
      videoElRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, streamUrl]);

  const handleLoadedMetadata = (): void => {
    const el = videoElRef.current;
    if (!el || !activeVideo || hasResumedRef.current) {
      return;
    }
    hasResumedRef.current = true;
    el.playbackRate = playbackRate;
    if (activeVideo.progressSec > 5 && !activeVideo.completed) {
      const targetSec = Math.min(
        activeVideo.progressSec,
        Number.isFinite(el.duration) ? Math.max(0, el.duration - 2) : activeVideo.progressSec,
      );
      el.currentTime = targetSec;
    }
  };

  const handleTimeUpdate = (): void => {
    if (!activeVideo) {
      return;
    }
    if (Date.now() - lastSavedAtRef.current >= PROGRESS_SAVE_INTERVAL_MS) {
      void flushProgress(activeVideo, false);
    }
  };

  const handleRequestFullscreen = (): void => {
    const el = videoElRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen();
    }
  };

  const emptyMessage =
    activeTab === 'continue'
      ? t('video.emptyContinue')
      : activeTab === 'history'
        ? t('video.emptyHistory')
        : t('video.emptyLibrary');

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Video
              size={20}
              className="text-[var(--fmkal-glow-crimson)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('video.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('video.subtitle')}
            </p>
          </div>
        </div>

        <GlassButton
          variant="glass"
          size="sm"
          loading={scanning}
          onClick={() => void handleScanVideos()}
          leftIcon={<RefreshCw size={14} />}
        >
          {scanning ? t('video.scanning') : t('video.scanVideos')}
        </GlassButton>
      </section>

      {/* Connected Devices Media Strip (v2) */}
      <DeviceMediaStrip kind="video" />

      {/* Tabs, Search & Folder Chips */}
      <AmbientGlowCard glow="crimson" glowIntensity="subtle" padding="sm">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* 3 Tabs */}
            <div
              role="tablist"
              aria-label={t('video.title')}
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'library'}
                onClick={() => setActiveTab('library')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'library'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {t('video.libraryTab')}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'continue'}
                onClick={() => setActiveTab('continue')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'continue'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <Clock size={13} aria-hidden="true" />
                {t('video.continueTab')}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'history'}
                onClick={() => setActiveTab('history')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'history'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <History size={13} aria-hidden="true" />
                {t('video.historyTab')}
              </button>
            </div>

            <div className="w-full sm:w-72">
              <GlassInput
                size="sm"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('video.searchPlaceholder')}
                leftIcon={<Search size={14} />}
                aria-label={t('video.searchPlaceholder')}
              />
            </div>
          </div>

          {/* Folder Filter Chips (Library tab) */}
          {activeTab === 'library' && folders.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--fmkal-surface-divider)]">
              <button
                type="button"
                onClick={() => setSelectedFolderId(null)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer border ${
                  selectedFolderId === null
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)] border-transparent'
                    : 'bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] border-[var(--fmkal-border-subtle)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {t('video.allFolders')}
              </button>
              {folders
                .filter((f) => f.id !== null)
                .map((folder) => (
                  <button
                    key={folder.id ?? 'root'}
                    type="button"
                    onClick={() => setSelectedFolderId(folder.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium transition-colors cursor-pointer border ${
                      selectedFolderId === folder.id
                        ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)] border-transparent'
                        : 'bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] border-[var(--fmkal-border-subtle)] hover:text-[var(--fmkal-text-primary)]'
                    }`}
                  >
                    {folder.name} ({folder.count})
                  </button>
                ))}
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

      {/* Video Grid */}
      {loading ? (
        <AmbientGlowCard glow="crimson" padding="lg">
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : displayedVideos.length === 0 ? (
        <AmbientGlowCard glow="crimson" glowIntensity="subtle" padding="lg">
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <Film
              size={30}
              className="text-[var(--fmkal-text-muted)]"
              aria-hidden="true"
            />
            <p className="max-w-md text-sm text-[var(--fmkal-text-secondary)]">
              {emptyMessage}
            </p>
          </div>
        </AmbientGlowCard>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {displayedVideos.map((video) => {
            const pct =
              video.durationSec && video.durationSec > 0
                ? Math.min(
                    100,
                    Math.round((video.progressSec / video.durationSec) * 100),
                  )
                : 0;

            return (
              <AmbientGlowCard
                key={video.fileId}
                glow={video.completed ? 'emerald' : 'crimson'}
                glowIntensity="subtle"
                interactive
                padding="none"
                onClick={() => void openPlayer(video)}
              >
                <div className="flex flex-col">
                  {/* 16:9 Poster */}
                  <div className="relative aspect-video w-full overflow-hidden">
                    <VideoPoster
                      fileId={video.fileId}
                      hasPoster={video.hasPoster}
                      alt={video.name}
                    />

                    {/* Play Overlay */}
                    <div className="absolute inset-0 flex items-center justify-center bg-[var(--fmkal-bg-backdrop)] opacity-0 hover:opacity-100 transition-opacity">
                      <span className="w-12 h-12 rounded-full flex items-center justify-center bg-[var(--fmkal-accent-electric)] text-[var(--fmkal-text-on-accent)] shadow-[var(--fmkal-shadow-button)]">
                        <Play size={20} fill="currentColor" aria-hidden="true" />
                      </span>
                    </div>

                    {/* Top-left Resolution/Codec */}
                    {(video.height || video.videoCodec) && (
                      <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md text-[10px] font-mono bg-[var(--fmkal-bg-backdrop)] text-[var(--fmkal-text-primary)]">
                        {[
                          video.height ? `${video.height}p` : null,
                          video.videoCodec,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}

                    {/* Top-right Watched Badge */}
                    {video.completed && (
                      <span className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] backdrop-blur-md">
                        <CheckCircle2 size={11} aria-hidden="true" />
                        {t('video.watchedBadge')}
                      </span>
                    )}

                    {/* Bottom-right Duration */}
                    {video.durationSec !== null && (
                      <span className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md text-[11px] font-mono bg-[var(--fmkal-bg-backdrop)] text-[var(--fmkal-text-primary)]">
                        {formatDuration(video.durationSec)}
                      </span>
                    )}

                    {/* Bottom Progress Bar */}
                    {pct > 0 && (
                      <div className="absolute inset-x-0 bottom-0 h-1 bg-[var(--fmkal-surface-input)]">
                        <div
                          className="h-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: 'var(--fmkal-glow-cyan)',
                          }}
                        />
                      </div>
                    )}
                  </div>

                  {/* Card Info */}
                  <div className="p-3.5 flex flex-col gap-1">
                    <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                      {video.name}
                    </p>
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--fmkal-text-muted)]">
                      <span className="truncate">
                        {video.folderName ?? t('video.rootFolder')}
                      </span>
                      <span className="whitespace-nowrap">
                        {video.progressSec > 5 && !video.completed
                          ? `${t('video.resumeAt')} ${formatDuration(video.progressSec)}`
                          : formatBytes(video.sizeBytes)}
                      </span>
                    </div>
                  </div>
                </div>
              </AmbientGlowCard>
            );
          })}
        </div>
      )}

      {/* Glassy Video Player Modal */}
      {activeVideo && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={activeVideo.name}
          className="fixed inset-0 z-50 flex flex-col bg-[var(--fmkal-bg-backdrop)] backdrop-blur-2xl"
        >
          {/* Player Top Bar */}
          <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)]">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                {activeVideo.name}
              </h2>
              <p className="text-xs text-[var(--fmkal-text-muted)]">
                {[
                  activeVideo.durationSec
                    ? `${t('video.duration')}: ${formatDuration(activeVideo.durationSec)}`
                    : null,
                  activeVideo.width && activeVideo.height
                    ? `${t('video.resolution')}: ${activeVideo.width}×${activeVideo.height}`
                    : null,
                  activeVideo.videoCodec
                    ? `${t('video.codec')}: ${activeVideo.videoCodec}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Playback Speed */}
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-xs">
                <Gauge
                  size={13}
                  className="text-[var(--fmkal-text-muted)]"
                  aria-hidden="true"
                />
                <select
                  aria-label={t('video.playbackSpeed')}
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
                  className="bg-transparent text-[var(--fmkal-text-primary)] focus:outline-none cursor-pointer"
                >
                  {PLAYBACK_SPEEDS.map((speed) => (
                    <option key={speed} value={speed}>
                      {speed}x
                    </option>
                  ))}
                </select>
              </div>

              {/* Subtitles Selector */}
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-xs">
                <Subtitles
                  size={13}
                  className="text-[var(--fmkal-text-muted)]"
                  aria-hidden="true"
                />
                <select
                  aria-label={t('video.subtitlesLabel')}
                  value={selectedSubId}
                  onChange={(e) => setSelectedSubId(e.target.value)}
                  className="bg-transparent text-[var(--fmkal-text-primary)] focus:outline-none cursor-pointer"
                >
                  <option value="">{t('video.subtitlesOff')}</option>
                  {activeVideo.subtitles.map((sub) => (
                    <option key={sub.fileId} value={sub.fileId}>
                      {sub.name} ({sub.lang})
                    </option>
                  ))}
                </select>
              </div>

              <GlassButton
                variant="glass"
                size="sm"
                onClick={handleRequestFullscreen}
                leftIcon={<Maximize size={14} />}
              >
                {t('video.fullscreen')}
              </GlassButton>

              {onOpenSharing && (
                <GlassButton
                  variant="glass"
                  size="sm"
                  onClick={() => {
                    void closePlayer().then(() => {
                      onOpenSharing();
                    });
                  }}
                  leftIcon={<Share2 size={14} />}
                >
                  {t('video.shareVideo')}
                </GlassButton>
              )}

              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => void closePlayer()}
                leftIcon={<X size={15} />}
              >
                {t('common.close')}
              </GlassButton>
            </div>
          </header>

          {/* Video Stage */}
          <div className="flex-1 min-h-0 flex items-center justify-center p-4">
            {playerLoading ? (
              <div className="flex items-center gap-2 text-sm text-[var(--fmkal-text-secondary)]">
                <Loader2 size={22} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : playerError ? (
              <div
                role="alert"
                className="flex items-center gap-2 px-4 py-3 rounded-2xl bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-accent-danger)]"
              >
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{playerError}</span>
              </div>
            ) : streamUrl ? (
              <video
                ref={videoElRef}
                src={streamUrl}
                controls
                playsInline
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onPause={() => void flushProgress(activeVideo, false)}
                onEnded={() => void flushProgress(activeVideo, true)}
                className="max-h-full max-w-full w-full rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-bg-canvas)] shadow-[var(--fmkal-shadow-modal)]"
              >
                {subtitleVttUrl && (
                  <track
                    key={subtitleVttUrl}
                    kind="subtitles"
                    src={subtitleVttUrl}
                    default
                  />
                )}
              </video>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
