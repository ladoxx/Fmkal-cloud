import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Music,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useMusicPlayer } from '../../stores/musicPlayerStore';
import { fetchMusicCoverUrl } from './musicApi';

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function FloatingMiniPlayer() {
  const { t } = useTranslation();
  const {
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    volume,
    isMuted,
    shuffle,
    repeatMode,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    stopAndClose,
  } = useMusicPlayer();

  const [coverUrl, setCoverUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!currentTrack || !currentTrack.hasCover) {
      setCoverUrl(null);
      return;
    }
    let cancelled = false;
    void fetchMusicCoverUrl(currentTrack.fileId).then((url) => {
      if (!cancelled) {
        setCoverUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentTrack]);

  if (!currentTrack) {
    return null;
  }

  const repeatLabel =
    repeatMode === 'one'
      ? t('music.repeatOne')
      : repeatMode === 'all'
        ? t('music.repeatAll')
        : t('music.repeatOff');

  return (
    <aside
      aria-label={t('music.nowPlaying')}
      className="fixed bottom-[72px] md:bottom-4 left-4 right-4 md:left-24 md:right-6 z-40 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-dock)] backdrop-blur-2xl shadow-[var(--fmkal-shadow-dock)] px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Track Info */}
        <div className="flex items-center gap-3 min-w-0 w-full sm:w-56 md:w-64">
          <div className="w-11 h-11 rounded-xl overflow-hidden flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] shrink-0">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={currentTrack.title}
                className="w-full h-full object-cover"
              />
            ) : (
              <Music
                size={18}
                className="text-[var(--fmkal-glow-emerald)]"
                aria-hidden="true"
              />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--fmkal-text-primary)] truncate">
              {currentTrack.title}
            </p>
            <p className="text-[11px] text-[var(--fmkal-text-secondary)] truncate">
              {currentTrack.artist ?? t('music.unknownArtist')}
            </p>
          </div>
        </div>

        {/* Center Controls + Progress */}
        <div className="flex-1 min-w-[240px] flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleShuffle}
              aria-label={t('music.shuffle')}
              title={t('music.shuffle')}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                shuffle
                  ? 'text-[var(--fmkal-glow-emerald)] bg-[var(--fmkal-accent-emerald-soft)]'
                  : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
              }`}
            >
              <Shuffle size={14} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={prevTrack}
              aria-label={t('music.previousTrack')}
              title={t('music.previousTrack')}
              className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
            >
              <SkipBack size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              aria-label={t('music.nowPlaying')}
              className="w-9 h-9 rounded-full flex items-center justify-center bg-[var(--fmkal-accent-electric)] text-[var(--fmkal-text-on-accent)] shadow-[var(--fmkal-shadow-button)] cursor-pointer"
            >
              {isPlaying ? (
                <Pause size={16} fill="currentColor" aria-hidden="true" />
              ) : (
                <Play size={16} fill="currentColor" aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              onClick={nextTrack}
              aria-label={t('music.nextTrack')}
              title={t('music.nextTrack')}
              className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
            >
              <SkipForward size={16} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={cycleRepeat}
              aria-label={repeatLabel}
              title={repeatLabel}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                repeatMode !== 'off'
                  ? 'text-[var(--fmkal-glow-emerald)] bg-[var(--fmkal-accent-emerald-soft)]'
                  : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
              }`}
            >
              {repeatMode === 'one' ? (
                <Repeat1 size={14} aria-hidden="true" />
              ) : (
                <Repeat size={14} aria-hidden="true" />
              )}
            </button>
          </div>

          <div className="w-full max-w-md flex items-center gap-2 text-[11px] font-mono text-[var(--fmkal-text-muted)]">
            <span className="w-9 text-right">{formatTime(currentTime)}</span>
            <input
              type="range"
              min={0}
              max={duration > 0 ? duration : 100}
              step={1}
              value={Math.min(currentTime, duration > 0 ? duration : 100)}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label={t('music.nowPlaying')}
              className="flex-1 h-1.5 rounded-full accent-[var(--fmkal-glow-emerald)] cursor-pointer"
            />
            <span className="w-9">{formatTime(duration)}</span>
          </div>
        </div>

        {/* Volume & Close */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleMute}
            aria-label={isMuted ? t('music.unmute') : t('music.mute')}
            title={isMuted ? t('music.unmute') : t('music.mute')}
            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
          >
            {isMuted || volume === 0 ? (
              <VolumeX size={16} aria-hidden="true" />
            ) : (
              <Volume2 size={16} aria-hidden="true" />
            )}
          </button>

          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={isMuted ? 0 : volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            aria-label={t('music.mute')}
            className="w-20 h-1.5 rounded-full accent-[var(--fmkal-accent-electric)] cursor-pointer"
          />

          <button
            type="button"
            onClick={stopAndClose}
            aria-label={t('music.closePlayer')}
            title={t('music.closePlayer')}
            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </aside>
  );
}
