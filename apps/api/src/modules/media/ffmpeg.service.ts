import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'child_process';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const FFPROBE_TIMEOUT_MS = 20_000;
const FFMPEG_POSTER_TIMEOUT_MS = 30_000;
const FFPROBE_MAX_BUFFER = 4 * 1024 * 1024;
const FFMPEG_MAX_BUFFER = 2 * 1024 * 1024;

export interface VideoProbeResult {
  readonly durationSec: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly videoCodec: string | null;
  readonly audioCodec: string | null;
  readonly bitrate: number | null;
}

export interface AudioProbeResult {
  readonly title: string | null;
  readonly artist: string | null;
  readonly album: string | null;
  readonly genre: string | null;
  readonly trackNumber: number | null;
  readonly year: number | null;
  readonly durationSec: number | null;
}

interface FfprobeStreamJson {
  codec_type?: unknown;
  codec_name?: unknown;
  width?: unknown;
  height?: unknown;
  duration?: unknown;
  bit_rate?: unknown;
  tags?: unknown;
}

interface FfprobeFormatJson {
  duration?: unknown;
  bit_rate?: unknown;
  tags?: unknown;
}

interface FfprobeOutputJson {
  streams?: unknown;
  format?: unknown;
}

@Injectable()
export class FfmpegService {
  private readonly logger = new Logger(FfmpegService.name);

  constructor(private readonly configService: ConfigService) {}

  isGpuEnabled(): boolean {
    return (
      this.configService.get<string>('FMKAL_MEDIA_GPU')?.trim().toLowerCase() ===
      'true'
    );
  }

  getVideoEncoder(): 'h264_nvenc' | 'libx264' {
    return this.isGpuEnabled() ? 'h264_nvenc' : 'libx264';
  }

  /**
   * Probes video metadata via `ffprobe` using `execFile` (no shell invocation).
   * Returns `null` gracefully if `ffprobe` is not installed or probing fails.
   */
  async probeVideo(filePath: string): Promise<VideoProbeResult | null> {
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'quiet',
          '-protocol_whitelist',
          'file',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          filePath,
        ],
        {
          timeout: FFPROBE_TIMEOUT_MS,
          maxBuffer: FFPROBE_MAX_BUFFER,
          windowsHide: true,
        },
      );

      const parsed = JSON.parse(stdout) as FfprobeOutputJson;
      const streams: FfprobeStreamJson[] = Array.isArray(parsed.streams)
        ? (parsed.streams as FfprobeStreamJson[])
        : [];
      const format: FfprobeFormatJson =
        parsed.format && typeof parsed.format === 'object'
          ? (parsed.format as FfprobeFormatJson)
          : {};

      const videoStream = streams.find((s) => s.codec_type === 'video');
      const audioStream = streams.find((s) => s.codec_type === 'audio');

      const durationSec =
        this.parsePositiveFloat(format.duration) ??
        this.parsePositiveFloat(videoStream?.duration);
      const width = this.parsePositiveInt(videoStream?.width);
      const height = this.parsePositiveInt(videoStream?.height);
      const videoCodec = this.parseCleanString(videoStream?.codec_name);
      const audioCodec = this.parseCleanString(audioStream?.codec_name);
      const bitrate =
        this.parsePositiveInt(format.bit_rate) ??
        this.parsePositiveInt(videoStream?.bit_rate);

      return {
        durationSec,
        width,
        height,
        videoCodec,
        audioCodec,
        bitrate,
      };
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        this.logger.warn(
          'ffprobe binary not found in PATH; skipping video metadata probe.',
        );
      } else {
        this.logger.warn(
          `ffprobe failed for "${path.basename(filePath)}": ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
      return null;
    }
  }

  /**
   * Extracts a WebP poster frame at 10% of the video duration via `execFile`.
   * Returns `false` gracefully if `ffmpeg` is not installed or extraction fails.
   */
  async extractPoster(
    videoPath: string,
    outputWebpPath: string,
    durationSec?: number | null,
  ): Promise<boolean> {
    try {
      await fsp.mkdir(path.dirname(outputWebpPath), { recursive: true });

      const seekSec =
        typeof durationSec === 'number' &&
        Number.isFinite(durationSec) &&
        durationSec > 1
          ? Math.max(0.5, Math.min(durationSec * 0.1, durationSec - 0.5))
          : 1;

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-protocol_whitelist',
          'file',
          '-ss',
          seekSec.toFixed(2),
          '-i',
          videoPath,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(640,iw)':-2",
          '-c:v',
          'libwebp',
          '-quality',
          '80',
          outputWebpPath,
        ],
        {
          timeout: FFMPEG_POSTER_TIMEOUT_MS,
          maxBuffer: FFMPEG_MAX_BUFFER,
          windowsHide: true,
        },
      );

      const stat = await fsp.stat(outputWebpPath);
      return stat.isFile() && stat.size > 0;
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        this.logger.warn(
          'ffmpeg binary not found in PATH; skipping video poster extraction.',
        );
      } else {
        this.logger.warn(
          `ffmpeg poster extraction failed for "${path.basename(videoPath)}": ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
      return false;
    }
  }

  /**
   * Probes audio metadata & ID3/Vorbis tags via `ffprobe` using `execFile`.
   * Returns `null` gracefully if `ffprobe` is not installed or probing fails.
   */
  async probeAudio(filePath: string): Promise<AudioProbeResult | null> {
    try {
      const { stdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'quiet',
          '-protocol_whitelist',
          'file',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          filePath,
        ],
        {
          timeout: FFPROBE_TIMEOUT_MS,
          maxBuffer: FFPROBE_MAX_BUFFER,
          windowsHide: true,
        },
      );

      const parsed = JSON.parse(stdout) as FfprobeOutputJson;
      const streams: FfprobeStreamJson[] = Array.isArray(parsed.streams)
        ? (parsed.streams as FfprobeStreamJson[])
        : [];
      const format: FfprobeFormatJson =
        parsed.format && typeof parsed.format === 'object'
          ? (parsed.format as FfprobeFormatJson)
          : {};

      const audioStream = streams.find((s) => s.codec_type === 'audio');
      const tags = this.mergeTagsCaseInsensitive(
        format.tags,
        audioStream?.tags,
      );

      const durationSec =
        this.parsePositiveFloat(format.duration) ??
        this.parsePositiveFloat(audioStream?.duration);

      return {
        title: this.parseTagString(tags.get('title'), 200),
        artist:
          this.parseTagString(tags.get('artist'), 200) ??
          this.parseTagString(tags.get('album_artist'), 200),
        album: this.parseTagString(tags.get('album'), 200),
        genre: this.parseTagString(tags.get('genre'), 100),
        trackNumber: this.parseTrackNumber(tags.get('track')),
        year: this.parseYearTag(tags.get('date') ?? tags.get('year')),
        durationSec,
      };
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        this.logger.warn(
          'ffprobe binary not found in PATH; skipping audio metadata probe.',
        );
      } else {
        this.logger.warn(
          `ffprobe audio probe failed for "${path.basename(filePath)}": ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
      return null;
    }
  }

  /**
   * Extracts embedded cover artwork from an audio file into WebP via `execFile`.
   * Returns `false` gracefully if no cover exists or `ffmpeg` is unavailable.
   */
  async extractAudioCover(
    audioPath: string,
    outputWebpPath: string,
  ): Promise<boolean> {
    try {
      await fsp.mkdir(path.dirname(outputWebpPath), { recursive: true });

      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-protocol_whitelist',
          'file',
          '-i',
          audioPath,
          '-an',
          '-map',
          '0:v:0',
          '-frames:v',
          '1',
          '-vf',
          "scale='min(512,iw)':-2",
          '-c:v',
          'libwebp',
          '-quality',
          '82',
          outputWebpPath,
        ],
        {
          timeout: FFMPEG_POSTER_TIMEOUT_MS,
          maxBuffer: FFMPEG_MAX_BUFFER,
          windowsHide: true,
        },
      );

      const stat = await fsp.stat(outputWebpPath);
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  }

  /**
   * Pure TypeScript converter from SubRip (.srt) to WebVTT (.vtt).
   * Normalizes line endings, strips UTF-8 BOM, and converts timestamp commas to dots.
   */
  srtToVtt(srtText: string): string {
    const normalized = srtText
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n');

    const converted = normalized.replace(
      /(\d{1,2}:\d{2}:\d{2}),(\d{3})(\s*-->\s*)(\d{1,2}:\d{2}:\d{2}),(\d{3})/g,
      (_match, sTime: string, sMs: string, arrow: string, eTime: string, eMs: string) =>
        `${this.padHour(sTime)}.${sMs}${arrow}${this.padHour(eTime)}.${eMs}`,
    );

    const trimmed = converted.trimStart();
    if (trimmed.startsWith('WEBVTT')) {
      return `${trimmed.trimEnd()}\n`;
    }

    return `WEBVTT\n\n${trimmed.trimEnd()}\n`;
  }

  private padHour(hms: string): string {
    const parts = hms.split(':');
    if (parts.length === 3 && parts[0].length === 1) {
      return `0${parts[0]}:${parts[1]}:${parts[2]}`;
    }
    return hms;
  }

  private parsePositiveFloat(value: unknown): number | null {
    const num =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number.parseFloat(value)
          : Number.NaN;
    return Number.isFinite(num) && num > 0 ? num : null;
  }

  private parsePositiveInt(value: unknown): number | null {
    const num =
      typeof value === 'number'
        ? value
        : typeof value === 'string'
          ? Number.parseInt(value, 10)
          : Number.NaN;
    return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
  }

  private parseCleanString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const cleaned = value.trim();
    return cleaned.length > 0 ? cleaned.slice(0, 64) : null;
  }

  private mergeTagsCaseInsensitive(
    ...sources: unknown[]
  ): Map<string, string> {
    const map = new Map<string, string>();
    for (const src of sources) {
      if (!src || typeof src !== 'object' || Array.isArray(src)) {
        continue;
      }
      for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim().length > 0) {
          const key = k.toLowerCase();
          if (!map.has(key)) {
            map.set(key, v.trim());
          }
        }
      }
    }
    return map;
  }

  private parseTagString(
    value: string | undefined,
    maxLength: number,
  ): string | null {
    if (!value) {
      return null;
    }
    const cleaned = value.replace(/\0/g, '').trim();
    return cleaned.length > 0 ? cleaned.slice(0, maxLength) : null;
  }

  private parseTrackNumber(value: string | undefined): number | null {
    if (!value) {
      return null;
    }
    const match = /^(\d{1,4})/.exec(value.trim());
    if (!match) {
      return null;
    }
    const parsed = Number.parseInt(match[1], 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  private parseYearTag(value: string | undefined): number | null {
    if (!value) {
      return null;
    }
    const match = /\b(19\d{2}|20\d{2})\b/.exec(value);
    if (!match) {
      return null;
    }
    const parsed = Number.parseInt(match[1], 10);
    return parsed >= 1900 && parsed <= 2100 ? parsed : null;
  }
}
