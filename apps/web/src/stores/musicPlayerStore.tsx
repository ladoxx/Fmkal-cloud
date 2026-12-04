import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { MusicTrackDto } from '@fmkal/shared';
import { createMusicStreamToken } from '../features/music/musicApi';
import { useAuth } from './authStore';

export type RepeatMode = 'off' | 'all' | 'one';

export interface MusicPlayerContextValue {
  readonly currentTrack: MusicTrackDto | null;
  readonly queue: readonly MusicTrackDto[];
  readonly isPlaying: boolean;
  readonly currentTime: number;
  readonly duration: number;
  readonly volume: number;
  readonly isMuted: boolean;
  readonly shuffle: boolean;
  readonly repeatMode: RepeatMode;
  readonly playTrack: (
    track: MusicTrackDto,
    nextQueue?: readonly MusicTrackDto[],
  ) => Promise<void>;
  readonly togglePlay: () => void;
  readonly nextTrack: () => void;
  readonly prevTrack: () => void;
  readonly seek: (sec: number) => void;
  readonly setVolume: (value: number) => void;
  readonly toggleMute: () => void;
  readonly toggleShuffle: () => void;
  readonly cycleRepeat: () => void;
  readonly stopAndClose: () => void;
}

const MusicPlayerContext = createContext<MusicPlayerContextValue | null>(null);

export interface MusicPlayerProviderProps {
  readonly children: ReactNode;
}

export function MusicPlayerProvider({ children }: MusicPlayerProviderProps) {
  const { isAuthenticated } = useAuth();
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const [currentTrack, setCurrentTrack] = useState<MusicTrackDto | null>(null);
  const [queue, setQueue] = useState<readonly MusicTrackDto[]>([]);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [volume, setVolumeState] = useState<number>(0.85);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [shuffle, setShuffle] = useState<boolean>(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');

  const queueRef = useRef<readonly MusicTrackDto[]>([]);
  const currentTrackRef = useRef<MusicTrackDto | null>(null);
  const shuffleRef = useRef<boolean>(false);
  const repeatModeRef = useRef<RepeatMode>('off');

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  useEffect(() => {
    shuffleRef.current = shuffle;
  }, [shuffle]);

  useEffect(() => {
    repeatModeRef.current = repeatMode;
  }, [repeatMode]);

  // Sync volume & mute to single global audio element
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = isMuted;
    }
  }, [volume, isMuted]);

  const playTrack = useCallback(
    async (
      track: MusicTrackDto,
      nextQueue?: readonly MusicTrackDto[],
    ): Promise<void> => {
      if (nextQueue && nextQueue.length > 0) {
        setQueue(nextQueue);
        queueRef.current = nextQueue;
      } else if (queueRef.current.length === 0) {
        setQueue([track]);
        queueRef.current = [track];
      }

      setCurrentTrack(track);
      currentTrackRef.current = track;
      setCurrentTime(0);
      setDuration(track.durationSec ?? 0);

      try {
        const { streamUrl } = await createMusicStreamToken(track.fileId);
        const audio = audioRef.current;
        if (!audio) {
          return;
        }
        audio.src = streamUrl;
        audio.currentTime = 0;
        await audio.play();
        setIsPlaying(true);
      } catch {
        setIsPlaying(false);
      }
    },
    [],
  );

  const togglePlay = useCallback((): void => {
    const audio = audioRef.current;
    if (!audio || !currentTrackRef.current) {
      return;
    }
    if (audio.paused) {
      void audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  }, []);

  const nextTrack = useCallback((): void => {
    const list = queueRef.current;
    const current = currentTrackRef.current;
    if (list.length === 0 || !current) {
      return;
    }

    if (shuffleRef.current && list.length > 1) {
      const candidates = list.filter((t) => t.fileId !== current.fileId);
      const randomTrack =
        candidates[Math.floor(Math.random() * candidates.length)];
      if (randomTrack) {
        void playTrack(randomTrack);
      }
      return;
    }

    const currentIdx = list.findIndex((t) => t.fileId === current.fileId);
    const nextIdx = currentIdx + 1;

    if (nextIdx < list.length) {
      void playTrack(list[nextIdx]);
    } else if (repeatModeRef.current === 'all') {
      void playTrack(list[0]);
    } else {
      setIsPlaying(false);
    }
  }, [playTrack]);

  const prevTrack = useCallback((): void => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }

    const list = queueRef.current;
    const current = currentTrackRef.current;
    if (list.length === 0 || !current) {
      return;
    }

    const currentIdx = list.findIndex((t) => t.fileId === current.fileId);
    const prevIdx = currentIdx > 0 ? currentIdx - 1 : list.length - 1;
    void playTrack(list[prevIdx]);
  }, [playTrack]);

  const seek = useCallback((sec: number): void => {
    const audio = audioRef.current;
    if (!audio) {
      return;
    }
    const clamped = Math.max(
      0,
      Math.min(sec, Number.isFinite(audio.duration) ? audio.duration : sec),
    );
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const setVolume = useCallback((value: number): void => {
    const clamped = Math.max(0, Math.min(1, value));
    setVolumeState(clamped);
    if (clamped > 0) {
      setIsMuted(false);
    }
  }, []);

  const toggleMute = useCallback((): void => {
    setIsMuted((prev) => !prev);
  }, []);

  const toggleShuffle = useCallback((): void => {
    setShuffle((prev) => !prev);
  }, []);

  const cycleRepeat = useCallback((): void => {
    setRepeatMode((prev) => {
      if (prev === 'off') return 'all';
      if (prev === 'all') return 'one';
      return 'off';
    });
  }, []);

  const stopAndClose = useCallback((): void => {
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    setCurrentTrack(null);
    currentTrackRef.current = null;
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  // Automatically stop playback when the user logs out
  useEffect(() => {
    if (!isAuthenticated) {
      stopAndClose();
    }
  }, [isAuthenticated, stopAndClose]);

  const handleEnded = useCallback((): void => {
    const audio = audioRef.current;
    if (repeatModeRef.current === 'one' && audio) {
      audio.currentTime = 0;
      void audio
        .play()
        .then(() => setIsPlaying(true))
        .catch(() => setIsPlaying(false));
      return;
    }
    nextTrack();
  }, [nextTrack]);

  const value = useMemo<MusicPlayerContextValue>(
    () => ({
      currentTrack,
      queue,
      isPlaying,
      currentTime,
      duration,
      volume,
      isMuted,
      shuffle,
      repeatMode,
      playTrack,
      togglePlay,
      nextTrack,
      prevTrack,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      stopAndClose,
    }),
    [
      currentTime,
      currentTrack,
      cycleRepeat,
      duration,
      isMuted,
      isPlaying,
      nextTrack,
      playTrack,
      prevTrack,
      queue,
      repeatMode,
      seek,
      setVolume,
      shuffle,
      stopAndClose,
      toggleMute,
      togglePlay,
      toggleShuffle,
      volume,
    ],
  );

  return (
    <MusicPlayerContext.Provider value={value}>
      {children}
      {/* Single persistent global audio element across all routes/modules */}
      <audio
        ref={audioRef}
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (audio) {
            setCurrentTime(audio.currentTime || 0);
          }
        }}
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (audio && Number.isFinite(audio.duration)) {
            setDuration(audio.duration);
          }
        }}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={handleEnded}
        className="hidden"
      />
    </MusicPlayerContext.Provider>
  );
}

export function useMusicPlayer(): MusicPlayerContextValue {
  const ctx = useContext(MusicPlayerContext);
  if (!ctx) {
    throw new Error('useMusicPlayer must be used within a MusicPlayerProvider');
  }
  return ctx;
}
