import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Disc3,
  History,
  ListMusic,
  Loader2,
  Mic2,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { MusicPlaylistDto, MusicTrackDto } from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useMusicPlayer } from '../../stores/musicPlayerStore';
import { DeviceMediaStrip } from '../devices/DeviceMediaStrip';
import {
  addTracksToPlaylist,
  createMusicPlaylist,
  deleteMusicPlaylist,
  fetchMusicCoverUrl,
  listMusicHistory,
  listMusicPlaylists,
  listMusicTracks,
  removeTrackFromPlaylist,
  scanMusicLibrary,
} from './musicApi';

type MusicTab = 'tracks' | 'albums' | 'artists' | 'playlists' | 'history';

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

interface TrackCoverProps {
  readonly fileId: string;
  readonly hasCover: boolean;
  readonly alt: string;
  readonly className?: string;
}

function TrackCover({
  fileId,
  hasCover,
  alt,
  className = 'w-10 h-10',
}: TrackCoverProps) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!hasCover) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    void fetchMusicCoverUrl(fileId).then((res) => {
      if (!cancelled) {
        setUrl(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [fileId, hasCover]);

  return (
    <div
      className={`rounded-xl overflow-hidden flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] shrink-0 ${className}`}
    >
      {url ? (
        <img src={url} alt={alt} loading="lazy" className="w-full h-full object-cover" />
      ) : (
        <Music
          size={16}
          className="text-[var(--fmkal-glow-emerald)]"
          aria-hidden="true"
        />
      )}
    </div>
  );
}

export function MusicPage() {
  const { t, i18n } = useTranslation();
  const { currentTrack, isPlaying, playTrack, togglePlay } = useMusicPlayer();

  const [activeTab, setActiveTab] = useState<MusicTab>('tracks');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [activeArtist, setActiveArtist] = useState<string | null>(null);
  const [activeAlbum, setActiveAlbum] = useState<string | null>(null);

  // Data state
  const [tracks, setTracks] = useState<readonly MusicTrackDto[]>([]);
  const [historyTracks, setHistoryTracks] = useState<readonly MusicTrackDto[]>(
    [],
  );
  const [playlists, setPlaylists] = useState<readonly MusicPlaylistDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Create Playlist Modal
  const [createPlOpen, setCreatePlOpen] = useState<boolean>(false);
  const [newPlName, setNewPlName] = useState<string>('');
  const [newPlDesc, setNewPlDesc] = useState<string>('');
  const [creatingPl, setCreatingPl] = useState<boolean>(false);
  const [createPlError, setCreatePlError] = useState<string | null>(null);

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
    const unknownArtistLabel = t('music.unknownArtist');
    const unknownAlbumLabel = t('music.unknownAlbum');
    const filterUnknownArtist = activeArtist === unknownArtistLabel;
    const filterUnknownAlbum = activeAlbum === unknownAlbumLabel;
    try {
      const [rawTracksData, playlistsData, historyData] = await Promise.all([
        listMusicTracks({
          search: debouncedSearch || undefined,
          artist:
            activeArtist && !filterUnknownArtist ? activeArtist : undefined,
          album: activeAlbum && !filterUnknownAlbum ? activeAlbum : undefined,
          playlistId: activePlaylistId,
        }),
        listMusicPlaylists(),
        activeTab === 'history' ? listMusicHistory() : Promise.resolve(null),
      ]);
      const tracksData = rawTracksData.filter(
        (tr) =>
          (!filterUnknownArtist || !tr.artist) &&
          (!filterUnknownAlbum || !tr.album),
      );
      setTracks(tracksData);
      setPlaylists(playlistsData);
      if (historyData) {
        setHistoryTracks(historyData);
      }
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [
    activeAlbum,
    activeArtist,
    activePlaylistId,
    activeTab,
    debouncedSearch,
    resolveError,
    t,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleScanMusic = async (): Promise<void> => {
    setScanning(true);
    setBannerError(null);
    try {
      await scanMusicLibrary();
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setScanning(false);
    }
  };

  const handleCreatePlaylist = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = newPlName.trim();
    if (!trimmed) {
      return;
    }
    setCreatingPl(true);
    setCreatePlError(null);
    try {
      await createMusicPlaylist({
        name: trimmed,
        description: newPlDesc.trim() || undefined,
      });
      setCreatePlOpen(false);
      setNewPlName('');
      setNewPlDesc('');
      await loadData();
    } catch (error: unknown) {
      setCreatePlError(resolveError(error));
    } finally {
      setCreatingPl(false);
    }
  };

  const handleDeletePlaylist = async (id: string): Promise<void> => {
    setBusyId(id);
    setBannerError(null);
    try {
      await deleteMusicPlaylist(id);
      if (activePlaylistId === id) {
        setActivePlaylistId(null);
      }
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleAddTrackToPlaylist = async (
    playlistId: string,
    fileId: string,
  ): Promise<void> => {
    if (!playlistId) {
      return;
    }
    setBusyId(fileId);
    setBannerError(null);
    try {
      await addTracksToPlaylist(playlistId, [fileId]);
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveFromActivePlaylist = async (
    fileId: string,
  ): Promise<void> => {
    if (!activePlaylistId) {
      return;
    }
    setBusyId(fileId);
    setBannerError(null);
    try {
      await removeTrackFromPlaylist(activePlaylistId, fileId);
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // Group albums & artists from tracks
  const albumGroups = useMemo(() => {
    const map = new Map<string, MusicTrackDto[]>();
    tracks.forEach((tr) => {
      const key = tr.album ?? t('music.unknownAlbum');
      const arr = map.get(key);
      if (arr) arr.push(tr);
      else map.set(key, [tr]);
    });
    return Array.from(map.entries()).map(([name, items]) => ({ name, items }));
  }, [t, tracks]);

  const artistGroups = useMemo(() => {
    const map = new Map<string, MusicTrackDto[]>();
    tracks.forEach((tr) => {
      const key = tr.artist ?? t('music.unknownArtist');
      const arr = map.get(key);
      if (arr) arr.push(tr);
      else map.set(key, [tr]);
    });
    return Array.from(map.entries()).map(([name, items]) => ({ name, items }));
  }, [t, tracks]);

  const activePlaylist = useMemo(
    () => playlists.find((p) => p.id === activePlaylistId) ?? null,
    [activePlaylistId, playlists],
  );

  const displayedTrackList =
    activeTab === 'history' ? historyTracks : tracks;

  const clearSubFilters = (): void => {
    setActivePlaylistId(null);
    setActiveArtist(null);
    setActiveAlbum(null);
  };

  return (
    <div className="flex flex-col gap-5 pb-24">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Music
              size={20}
              className="text-[var(--fmkal-glow-emerald)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('music.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('music.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {displayedTrackList.length > 0 && (
            <GlassButton
              variant="emerald"
              size="sm"
              onClick={() =>
                void playTrack(displayedTrackList[0], displayedTrackList)
              }
              leftIcon={<Play size={14} fill="currentColor" />}
            >
              {t('music.playAll')}
            </GlassButton>
          )}

          <GlassButton
            variant="glass"
            size="sm"
            loading={scanning}
            onClick={() => void handleScanMusic()}
            leftIcon={<RefreshCw size={14} />}
          >
            {scanning ? t('music.scanning') : t('music.scanMusic')}
          </GlassButton>

          <GlassButton
            variant="primary"
            size="sm"
            onClick={() => {
              setCreatePlError(null);
              setCreatePlOpen(true);
            }}
            leftIcon={<Plus size={14} />}
          >
            {t('music.createPlaylist')}
          </GlassButton>
        </div>
      </section>

      {/* Connected Devices Media Strip (v2) */}
      <DeviceMediaStrip kind="music" />

      {/* Tabs & Search */}
      <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="sm">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="tablist"
              aria-label={t('music.title')}
              className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
            >
              {(
                [
                  { id: 'tracks', label: t('music.tracksTab') },
                  { id: 'albums', label: t('music.albumsTab') },
                  { id: 'artists', label: t('music.artistsTab') },
                  { id: 'playlists', label: t('music.playlistsTab') },
                  { id: 'history', label: t('music.historyTab') },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  onClick={() => {
                    setActiveTab(tab.id);
                    if (tab.id !== 'tracks') {
                      clearSubFilters();
                    }
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    activeTab === tab.id
                      ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                      : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="w-full sm:w-64">
              <GlassInput
                size="sm"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('music.searchPlaceholder')}
                leftIcon={<Search size={14} />}
                aria-label={t('music.searchPlaceholder')}
              />
            </div>
          </div>

          {/* Active Filter Chip */}
          {(activePlaylist || activeArtist || activeAlbum) && (
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)] text-xs">
              <div className="flex items-center gap-2">
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={clearSubFilters}
                  leftIcon={<ArrowLeft size={13} />}
                >
                  {t('common.back')}
                </GlassButton>
                <span className="font-semibold text-[var(--fmkal-text-primary)]">
                  {activePlaylist?.name ?? activeAlbum ?? activeArtist}
                </span>
              </div>
              <span className="text-[var(--fmkal-text-muted)]">
                {tracks.length} {t('music.trackCount')}
              </span>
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
        <AmbientGlowCard glow="emerald" padding="lg">
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : activeTab === 'albums' ? (
        albumGroups.length === 0 ? (
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
            <p className="py-10 text-center text-sm text-[var(--fmkal-text-secondary)]">
              {t('music.emptyLibrary')}
            </p>
          </AmbientGlowCard>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {albumGroups.map((alb) => {
              const first = alb.items[0];
              return (
                <AmbientGlowCard
                  key={alb.name}
                  glow="emerald"
                  glowIntensity="subtle"
                  interactive
                  padding="md"
                  onClick={() => {
                    setActiveAlbum(alb.name);
                    setActiveTab('tracks');
                  }}
                >
                  <div className="flex items-center gap-3">
                    {first ? (
                      <TrackCover
                        fileId={first.fileId}
                        hasCover={first.hasCover}
                        alt={alb.name}
                        className="w-14 h-14"
                      />
                    ) : (
                      <Disc3 size={24} />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                        {alb.name}
                      </p>
                      <p className="text-xs text-[var(--fmkal-text-muted)] truncate">
                        {alb.items.length} {t('music.trackCount')}
                      </p>
                    </div>
                  </div>
                </AmbientGlowCard>
              );
            })}
          </div>
        )
      ) : activeTab === 'artists' ? (
        artistGroups.length === 0 ? (
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
            <p className="py-10 text-center text-sm text-[var(--fmkal-text-secondary)]">
              {t('music.emptyLibrary')}
            </p>
          </AmbientGlowCard>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {artistGroups.map((art) => (
              <AmbientGlowCard
                key={art.name}
                glow="teal"
                glowIntensity="subtle"
                interactive
                padding="md"
                onClick={() => {
                  setActiveArtist(art.name);
                  setActiveTab('tracks');
                }}
              >
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-full flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                    <Mic2
                      size={18}
                      className="text-[var(--fmkal-glow-teal)]"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                      {art.name}
                    </p>
                    <p className="text-xs text-[var(--fmkal-text-muted)]">
                      {art.items.length} {t('music.trackCount')}
                    </p>
                  </div>
                </div>
              </AmbientGlowCard>
            ))}
          </div>
        )
      ) : activeTab === 'playlists' ? (
        playlists.length === 0 ? (
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <ListMusic
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-sm text-[var(--fmkal-text-secondary)]">
                {t('music.noPlaylists')}
              </p>
              <GlassButton
                variant="primary"
                size="sm"
                onClick={() => setCreatePlOpen(true)}
                leftIcon={<Plus size={14} />}
              >
                {t('music.createPlaylist')}
              </GlassButton>
            </div>
          </AmbientGlowCard>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {playlists.map((pl) => (
              <AmbientGlowCard
                key={pl.id}
                glow="emerald"
                glowIntensity="subtle"
                interactive
                padding="md"
                onClick={() => {
                  setActivePlaylistId(pl.id);
                  setActiveTab('tracks');
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                      {pl.name}
                    </p>
                    {pl.description && (
                      <p className="mt-0.5 text-xs text-[var(--fmkal-text-secondary)] truncate">
                        {pl.description}
                      </p>
                    )}
                    <p className="mt-1 text-xs text-[var(--fmkal-text-muted)]">
                      {pl.trackCount} {t('music.trackCount')}
                    </p>
                  </div>
                  <GlassButton
                    variant="danger"
                    size="sm"
                    loading={busyId === pl.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeletePlaylist(pl.id);
                    }}
                    leftIcon={<Trash2 size={13} />}
                  >
                    {t('music.deletePlaylist')}
                  </GlassButton>
                </div>
              </AmbientGlowCard>
            ))}
          </div>
        )
      ) : displayedTrackList.length === 0 ? (
        <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            {activeTab === 'history' ? (
              <History
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
            ) : (
              <Music
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
            )}
            <p className="text-sm text-[var(--fmkal-text-secondary)]">
              {t('music.emptyLibrary')}
            </p>
          </div>
        </AmbientGlowCard>
      ) : (
        /* TRACKS & HISTORY LIST */
        <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="none">
          <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
            {displayedTrackList.map((track) => {
              const isCurrent = currentTrack?.fileId === track.fileId;
              return (
                <li
                  key={track.fileId}
                  className={`px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors ${
                    isCurrent ? 'bg-[var(--fmkal-accent-emerald-soft)]' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => {
                        if (isCurrent) {
                          togglePlay();
                        } else {
                          void playTrack(track, displayedTrackList);
                        }
                      }}
                      aria-label={track.title}
                      className="w-8 h-8 rounded-full flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-glow-emerald)] shrink-0 cursor-pointer"
                    >
                      {isCurrent && isPlaying ? (
                        <Pause size={14} fill="currentColor" />
                      ) : (
                        <Play size={14} fill="currentColor" />
                      )}
                    </button>

                    <TrackCover
                      fileId={track.fileId}
                      hasCover={track.hasCover}
                      alt={track.title}
                    />

                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                        {track.title}
                      </p>
                      <p className="text-xs text-[var(--fmkal-text-secondary)] truncate">
                        {track.artist ?? t('music.unknownArtist')} ·{' '}
                        {track.album ?? t('music.unknownAlbum')}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-mono text-[var(--fmkal-text-muted)]">
                      {formatDuration(track.durationSec)}
                    </span>

                    {activePlaylistId ? (
                      <button
                        type="button"
                        disabled={busyId === track.fileId}
                        onClick={() =>
                          void handleRemoveFromActivePlaylist(track.fileId)
                        }
                        title={t('music.removeFromPlaylist')}
                        aria-label={t('music.removeFromPlaylist')}
                        className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] cursor-pointer"
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    ) : playlists.length > 0 ? (
                      <select
                        aria-label={t('music.addToPlaylist')}
                        defaultValue=""
                        disabled={busyId === track.fileId}
                        onChange={(e) => {
                          const plId = e.target.value;
                          e.target.value = '';
                          if (plId) {
                            void handleAddTrackToPlaylist(plId, track.fileId);
                          }
                        }}
                        className="rounded-xl px-2 py-1 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)] cursor-pointer"
                      >
                        <option value="">+ {t('music.addToPlaylist')}</option>
                        {playlists.map((pl) => (
                          <option key={pl.id} value={pl.id}>
                            {pl.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </AmbientGlowCard>
      )}

      {/* Create Playlist Modal */}
      <CyberGlassModal
        open={createPlOpen}
        onClose={() => setCreatePlOpen(false)}
        closeAriaLabel={t('common.close')}
        state={
          createPlError ? 'error' : creatingPl ? 'verifying' : 'default'
        }
        maxWidth="sm"
        headerIcon={<ListMusic size={18} />}
        title={t('music.createPlaylist')}
      >
        <form
          onSubmit={(e) => void handleCreatePlaylist(e)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            label={t('music.playlistName')}
            value={newPlName}
            onChange={(e) => setNewPlName(e.target.value)}
            errorText={createPlError ?? undefined}
            required
            autoFocus
          />
          <GlassInput
            label={t('music.playlistDescription')}
            value={newPlDesc}
            onChange={(e) => setNewPlDesc(e.target.value)}
          />
          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setCreatePlOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="emerald"
              size="sm"
              loading={creatingPl}
            >
              {t('music.createPlaylist')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>
    </div>
  );
}
