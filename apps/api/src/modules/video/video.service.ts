import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type {
  VideoFolderOptionDto,
  VideoItemDto,
  VideoStreamTokenResponse,
  VideoSubtitleTrackDto,
} from '@fmkal/shared';
import type {
  FileItem,
  Prisma,
  VideoMetadata,
  VideoWatchProgress,
} from '@prisma/client';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { FfmpegService } from '../media/ffmpeg.service';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  ListVideosQueryDto,
  VideoWatchProgressDto,
} from './dto/video.dto';

const DEFAULT_MARKER_FILE = '.fmkal-pool-marker';
const STREAM_TOKEN_TTL_SEC = 1800; // 30 minutes
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024; // 5 MB safety cap
const ROOT_FOLDER_KEY = '__root__';

interface VideoStreamTokenPayload {
  purpose: string;
  sub: string;
  fileId: string;
  sessionId?: string;
}

interface SubtitleCandidate {
  id: string;
  folderId: string | null;
  name: string;
}

type VideoFileWithRelations = FileItem & {
  folder: { id: string; name: string } | null;
  videoMetadata: VideoMetadata | null;
  videoWatchProgress?: VideoWatchProgress[];
};

export interface VideoRangeStreamPayload {
  readonly statusCode: number;
  readonly mimeType: string;
  readonly contentLength: string;
  readonly contentRange?: string;
  readonly stream: fs.ReadStream;
}

export interface VideoPosterPayload {
  readonly stream: fs.ReadStream;
  readonly sizeBytes: string;
}

export interface VideoWatchProgressSummary {
  readonly fileId: string;
  readonly positionSec: number;
  readonly durationSec: number;
  readonly completed: boolean;
  readonly lastWatchedAt: string;
}

@Injectable()
export class VideoService {
  private readonly logger = new Logger(VideoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
    private readonly ffmpegService: FfmpegService,
    private readonly jwtService: JwtService,
  ) {}

  async listVideos(
    user: AuthenticatedUser,
    query: ListVideosQueryDto,
  ): Promise<VideoItemDto[]> {
    const where: Prisma.FileItemWhereInput = {
      ownerId: user.sub,
      isTrashed: false,
      isVaultItem: false,
      mimeType: { startsWith: 'video/' },
    };

    if (query.folderId === 'root') {
      where.folderId = null;
    } else if (query.folderId) {
      where.folderId = query.folderId;
    }

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      where.name = {
        contains: trimmedSearch,
        mode: 'insensitive',
      };
    }

    if (query.continueOnly) {
      where.videoWatchProgress = {
        some: {
          userId: user.sub,
          positionSec: { gt: 0 },
          completed: false,
        },
      };
    }

    const [videos, subtitleMap] = await Promise.all([
      this.prisma.fileItem.findMany({
        where,
        include: {
          folder: { select: { id: true, name: true } },
          videoMetadata: true,
          videoWatchProgress: {
            where: { userId: user.sub },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.loadUserSubtitlesByFolder(user.sub),
    ]);

    if (query.continueOnly) {
      videos.sort((a, b) => {
        const tA = a.videoWatchProgress[0]?.lastWatchedAt.getTime() ?? 0;
        const tB = b.videoWatchProgress[0]?.lastWatchedAt.getTime() ?? 0;
        return tB - tA;
      });
    }

    return videos.map((video) =>
      this.toVideoItemDto(
        video,
        video.videoWatchProgress[0] ?? null,
        subtitleMap,
      ),
    );
  }

  async listVideoFolders(
    user: AuthenticatedUser,
  ): Promise<VideoFolderOptionDto[]> {
    const videos = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'video/' },
      },
      select: {
        folderId: true,
        folder: {
          select: { id: true, name: true },
        },
      },
    });

    const map = new Map<string, VideoFolderOptionDto>();
    for (const v of videos) {
      const key = v.folderId ?? ROOT_FOLDER_KEY;
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, {
          id: v.folderId,
          name: v.folder?.name ?? 'Root',
          count: 1,
        });
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.id === null && b.id !== null) return -1;
      if (a.id !== null && b.id === null) return 1;
      return b.count - a.count || a.name.localeCompare(b.name);
    });
  }

  async getWatchHistory(user: AuthenticatedUser): Promise<VideoItemDto[]> {
    const [progressRows, subtitleMap] = await Promise.all([
      this.prisma.videoWatchProgress.findMany({
        where: {
          userId: user.sub,
          file: {
            ownerId: user.sub,
            isTrashed: false,
            isVaultItem: false,
            mimeType: { startsWith: 'video/' },
          },
        },
        include: {
          file: {
            include: {
              folder: { select: { id: true, name: true } },
              videoMetadata: true,
            },
          },
        },
        orderBy: { lastWatchedAt: 'desc' },
        take: 100,
      }),
      this.loadUserSubtitlesByFolder(user.sub),
    ]);

    return progressRows.map((row) =>
      this.toVideoItemDto(row.file, row, subtitleMap),
    );
  }

  async createStreamToken(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<VideoStreamTokenResponse> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'video/' },
      },
      select: { id: true },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'VIDEO_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const token = await this.jwtService.signAsync(
      {
        purpose: 'video-stream',
        sub: user.sub,
        fileId: file.id,
        sessionId: user.sessionId,
      },
      { expiresIn: STREAM_TOKEN_TTL_SEC },
    );

    return {
      streamUrl: `/api/v1/video/play/${token}`,
      expiresInSec: STREAM_TOKEN_TTL_SEC,
    };
  }

  async streamByToken(
    token: string,
    rangeHeader?: string,
  ): Promise<VideoRangeStreamPayload> {
    let payload: VideoStreamTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<VideoStreamTokenPayload>(
        token,
      );
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_STREAM_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    if (
      payload.purpose !== 'video-stream' ||
      !payload.sub ||
      !payload.fileId ||
      !payload.sessionId
    ) {
      throw new UnauthorizedException({
        code: 'INVALID_STREAM_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    const activeSession = await this.prisma.session.findFirst({
      where: {
        id: payload.sessionId,
        userId: payload.sub,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
    if (!activeSession) {
      throw new UnauthorizedException({
        code: 'SESSION_REVOKED',
        messageKey: 'auth.errors.sessionExpired',
      });
    }

    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: payload.fileId,
        ownerId: payload.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'video/' },
      },
      include: {
        storagePool: true,
        owner: {
          select: { id: true, username: true, isActive: true },
        },
      },
    });

    if (!file || !file.storagePool || !file.owner || !file.owner.isActive) {
      throw new NotFoundException({
        code: 'VIDEO_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const poolRoot = path.resolve(file.storagePool.mountPath);
    const markerFile = file.storagePool.markerFile || DEFAULT_MARKER_FILE;
    await this.storageEngine.assertMountReady(poolRoot, markerFile);

    const diskPath = this.storageEngine.getUserItemPath(
      poolRoot,
      file.owner.username,
      file.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, diskPath);

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(diskPath);
    } catch {
      throw new NotFoundException({
        code: 'VIDEO_FILE_MISSING',
        messageKey: 'errors.fileNotFound',
      });
    }

    const fileSize = stat.size;
    const mimeType = file.mimeType || 'video/mp4';

    if (!rangeHeader) {
      return {
        statusCode: HttpStatus.OK,
        mimeType,
        contentLength: fileSize.toString(),
        stream: fs.createReadStream(diskPath),
      };
    }

    const parsedRange = this.parseByteRange(rangeHeader, fileSize);
    if (!parsedRange) {
      throw new HttpException(
        {
          code: 'RANGE_NOT_SATISFIABLE',
          messageKey: 'errors.invalidRange',
          details: { fileSize },
        },
        HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
      );
    }

    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;

    return {
      statusCode: HttpStatus.PARTIAL_CONTENT,
      mimeType,
      contentLength: chunkSize.toString(),
      contentRange: `bytes ${start}-${end}/${fileSize}`,
      stream: fs.createReadStream(diskPath, { start, end }),
    };
  }

  async getPoster(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<VideoPosterPayload> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'video/' },
      },
      include: {
        storagePool: true,
        videoMetadata: true,
        owner: { select: { id: true, username: true } },
      },
    });

    if (!file || !file.storagePool || !file.owner) {
      throw new NotFoundException({
        code: 'VIDEO_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const poolRoot = path.resolve(file.storagePool.mountPath);
    const markerFile = file.storagePool.markerFile || DEFAULT_MARKER_FILE;
    await this.storageEngine.assertMountReady(poolRoot, markerFile);

    const safeOwnerId = this.storageEngine.sanitizeSegment(file.ownerId);
    const safeFileId = this.storageEngine.sanitizeSegment(file.id);
    const defaultPosterRel = `.thumbs/${safeOwnerId}/${safeFileId}/poster.webp`;
    const posterRel = file.videoMetadata?.posterPath || defaultPosterRel;

    const posterAbs = this.storageEngine.resolveSafePath(poolRoot, posterRel);
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, posterAbs);

    let exists = await this.isRegularFile(posterAbs);

    if (!exists) {
      const sourcePath = this.storageEngine.getUserItemPath(
        poolRoot,
        file.owner.username,
        file.relativePath,
      );
      await this.storageEngine.assertNoSymlinkEscape(poolRoot, sourcePath);

      const extracted = await this.ffmpegService.extractPoster(
        sourcePath,
        posterAbs,
        file.videoMetadata?.durationSec,
      );

      if (extracted) {
        exists = true;
        await this.prisma.videoMetadata.upsert({
          where: { fileId: file.id },
          create: {
            fileId: file.id,
            posterPath: defaultPosterRel,
            processedAt: new Date(),
          },
          update: {
            posterPath: defaultPosterRel,
            processedAt: new Date(),
          },
        });
      }
    }

    if (!exists) {
      throw new NotFoundException({
        code: 'POSTER_UNAVAILABLE',
        messageKey: 'errors.posterUnavailable',
      });
    }

    const stat = await fsp.stat(posterAbs);
    return {
      stream: fs.createReadStream(posterAbs),
      sizeBytes: stat.size.toString(),
    };
  }

  async getSubtitleVtt(
    user: AuthenticatedUser,
    fileId: string,
    subFileId: string,
  ): Promise<string> {
    const [video, subFile] = await Promise.all([
      this.prisma.fileItem.findFirst({
        where: {
          id: fileId,
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
          mimeType: { startsWith: 'video/' },
        },
        select: { id: true },
      }),
      this.prisma.fileItem.findFirst({
        where: {
          id: subFileId,
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
        },
        include: {
          storagePool: true,
          owner: { select: { id: true, username: true } },
        },
      }),
    ]);

    if (!video || !subFile || !subFile.storagePool || !subFile.owner) {
      throw new NotFoundException({
        code: 'SUBTITLE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const ext = path.extname(subFile.name).toLowerCase();
    if (ext !== '.srt' && ext !== '.vtt') {
      throw new NotFoundException({
        code: 'INVALID_SUBTITLE_FORMAT',
        messageKey: 'errors.fileNotFound',
      });
    }

    const poolRoot = path.resolve(subFile.storagePool.mountPath);
    const markerFile = subFile.storagePool.markerFile || DEFAULT_MARKER_FILE;
    await this.storageEngine.assertMountReady(poolRoot, markerFile);

    const diskPath = this.storageEngine.getUserItemPath(
      poolRoot,
      subFile.owner.username,
      subFile.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, diskPath);

    const stat = await fsp.stat(diskPath);
    if (stat.size > MAX_SUBTITLE_BYTES) {
      throw new HttpException(
        {
          code: 'SUBTITLE_TOO_LARGE',
          messageKey: 'errors.fileTooLarge',
        },
        HttpStatus.PAYLOAD_TOO_LARGE,
      );
    }

    const rawText = await fsp.readFile(diskPath, 'utf8');
    if (ext === '.srt') {
      return this.ffmpegService.srtToVtt(rawText);
    }

    const normalized = rawText
      .replace(/^\uFEFF/, '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .trimStart();

    return normalized.startsWith('WEBVTT')
      ? `${normalized.trimEnd()}\n`
      : `WEBVTT\n\n${normalized.trimEnd()}\n`;
  }

  async updateWatchProgress(
    user: AuthenticatedUser,
    fileId: string,
    dto: VideoWatchProgressDto,
  ): Promise<VideoWatchProgressSummary> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'video/' },
      },
      select: { id: true },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'VIDEO_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const positionSec = Math.max(0, dto.positionSec);
    const durationSec = Math.max(0, dto.durationSec);
    const completed =
      dto.completed ??
      (durationSec > 0 && positionSec / durationSec >= 0.9);
    const now = new Date();

    const saved = await this.prisma.videoWatchProgress.upsert({
      where: {
        userId_fileId: {
          userId: user.sub,
          fileId: file.id,
        },
      },
      create: {
        userId: user.sub,
        fileId: file.id,
        positionSec,
        durationSec,
        completed,
        lastWatchedAt: now,
      },
      update: {
        positionSec,
        durationSec,
        completed,
        lastWatchedAt: now,
      },
    });

    return {
      fileId: saved.fileId,
      positionSec: saved.positionSec,
      durationSec: saved.durationSec,
      completed: saved.completed,
      lastWatchedAt: saved.lastWatchedAt.toISOString(),
    };
  }

  async scanVideos(user: AuthenticatedUser): Promise<{ processed: number }> {
    const videos = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'video/' },
        videoMetadata: { is: null },
      },
      include: {
        storagePool: true,
        owner: { select: { id: true, username: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    let processed = 0;

    for (const video of videos) {
      if (!video.storagePool || !video.owner) {
        continue;
      }

      try {
        const poolRoot = path.resolve(video.storagePool.mountPath);
        const markerFile = video.storagePool.markerFile || DEFAULT_MARKER_FILE;
        await this.storageEngine.assertMountReady(poolRoot, markerFile);

        const sourcePath = this.storageEngine.getUserItemPath(
          poolRoot,
          video.owner.username,
          video.relativePath,
        );
        await this.storageEngine.assertNoSymlinkEscape(poolRoot, sourcePath);

        const probe = await this.ffmpegService.probeVideo(sourcePath);

        const safeOwnerId = this.storageEngine.sanitizeSegment(video.ownerId);
        const safeFileId = this.storageEngine.sanitizeSegment(video.id);
        const posterRel = `.thumbs/${safeOwnerId}/${safeFileId}/poster.webp`;
        const posterAbs = this.storageEngine.resolveSafePath(
          poolRoot,
          posterRel,
        );
        await this.storageEngine.assertNoSymlinkEscape(poolRoot, posterAbs);

        const posterExtracted = await this.ffmpegService.extractPoster(
          sourcePath,
          posterAbs,
          probe?.durationSec,
        );

        if (!probe && !posterExtracted) {
          continue;
        }

        await this.prisma.videoMetadata.upsert({
          where: { fileId: video.id },
          create: {
            fileId: video.id,
            durationSec: probe?.durationSec ?? null,
            width: probe?.width ?? null,
            height: probe?.height ?? null,
            videoCodec: probe?.videoCodec ?? null,
            audioCodec: probe?.audioCodec ?? null,
            bitrate: probe?.bitrate ?? null,
            posterPath: posterExtracted ? posterRel : null,
            processedAt: new Date(),
          },
          update: {
            durationSec: probe?.durationSec ?? null,
            width: probe?.width ?? null,
            height: probe?.height ?? null,
            videoCodec: probe?.videoCodec ?? null,
            audioCodec: probe?.audioCodec ?? null,
            bitrate: probe?.bitrate ?? null,
            posterPath: posterExtracted ? posterRel : null,
            processedAt: new Date(),
          },
        });

        processed += 1;
      } catch (error) {
        this.logger.warn(
          `Video scan failed for file ${video.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }

    return { processed };
  }

  private async loadUserSubtitlesByFolder(
    ownerId: string,
  ): Promise<Map<string, SubtitleCandidate[]>> {
    const subs = await this.prisma.fileItem.findMany({
      where: {
        ownerId,
        isTrashed: false,
        isVaultItem: false,
        OR: [
          { name: { endsWith: '.srt', mode: 'insensitive' } },
          { name: { endsWith: '.vtt', mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        folderId: true,
        name: true,
      },
    });

    const grouped = new Map<string, SubtitleCandidate[]>();
    for (const sub of subs) {
      const key = sub.folderId ?? ROOT_FOLDER_KEY;
      const list = grouped.get(key) ?? [];
      list.push(sub);
      grouped.set(key, list);
    }
    return grouped;
  }

  private matchSubtitlesForVideo(
    videoName: string,
    folderId: string | null,
    subtitleMap: Map<string, SubtitleCandidate[]>,
  ): VideoSubtitleTrackDto[] {
    const candidates = subtitleMap.get(folderId ?? ROOT_FOLDER_KEY);
    if (!candidates || candidates.length === 0) {
      return [];
    }

    const videoStem = this.stripExtension(videoName).toLowerCase();
    if (!videoStem) {
      return [];
    }

    const tracks: VideoSubtitleTrackDto[] = [];

    for (const sub of candidates) {
      const ext = path.extname(sub.name).toLowerCase();
      if (ext !== '.srt' && ext !== '.vtt') {
        continue;
      }

      const subStem = this.stripExtension(sub.name);
      const subStemLower = subStem.toLowerCase();

      if (subStemLower === videoStem) {
        tracks.push({
          fileId: sub.id,
          name: sub.name,
          lang: 'und',
          format: ext === '.vtt' ? 'vtt' : 'srt',
        });
        continue;
      }

      if (subStemLower.startsWith(videoStem)) {
        const remainder = subStem.slice(videoStem.length);
        const match = /^[._-]([a-zA-Z0-9-]{2,16})$/.exec(remainder);
        if (match) {
          tracks.push({
            fileId: sub.id,
            name: sub.name,
            lang: match[1].toLowerCase(),
            format: ext === '.vtt' ? 'vtt' : 'srt',
          });
        }
      }
    }

    return tracks;
  }

  private stripExtension(filename: string): string {
    const ext = path.extname(filename);
    return ext ? filename.slice(0, -ext.length) : filename;
  }

  private parseByteRange(
    rangeHeader: string,
    fileSize: number,
  ): { start: number; end: number } | null {
    if (fileSize <= 0) {
      return null;
    }

    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (!match) {
      return null;
    }

    const [, rawStart, rawEnd] = match;
    let start: number;
    let end: number;

    if (rawStart === '' && rawEnd !== '') {
      // Suffix range: bytes=-500
      const suffixLength = Number.parseInt(rawEnd, 10);
      if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
        return null;
      }
      start = Math.max(0, fileSize - suffixLength);
      end = fileSize - 1;
    } else if (rawStart !== '') {
      start = Number.parseInt(rawStart, 10);
      end =
        rawEnd !== '' ? Number.parseInt(rawEnd, 10) : fileSize - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end)) {
        return null;
      }
      if (end >= fileSize) {
        end = fileSize - 1;
      }
    } else {
      return null;
    }

    if (start < 0 || start >= fileSize || start > end) {
      return null;
    }

    return { start, end };
  }

  private async isRegularFile(filePath: string): Promise<boolean> {
    try {
      const stat = await fsp.stat(filePath);
      return stat.isFile() && stat.size > 0;
    } catch {
      return false;
    }
  }

  private toVideoItemDto(
    video: VideoFileWithRelations,
    progress: VideoWatchProgress | null,
    subtitleMap: Map<string, SubtitleCandidate[]>,
  ): VideoItemDto {
    const meta = video.videoMetadata;

    return {
      fileId: video.id,
      folderId: video.folderId,
      folderName: video.folder?.name ?? null,
      name: video.name,
      mimeType: video.mimeType,
      sizeBytes: video.sizeBytes.toString(),
      durationSec: meta?.durationSec ?? null,
      width: meta?.width ?? null,
      height: meta?.height ?? null,
      videoCodec: meta?.videoCodec ?? null,
      hasPoster: Boolean(meta?.posterPath),
      hlsReady: Boolean(meta?.hlsReady),
      progressSec: progress?.positionSec ?? 0,
      completed: progress?.completed ?? false,
      lastWatchedAt: progress?.lastWatchedAt
        ? progress.lastWatchedAt.toISOString()
        : null,
      subtitles: this.matchSubtitlesForVideo(
        video.name,
        video.folderId,
        subtitleMap,
      ),
      createdAt: video.createdAt.toISOString(),
    };
  }
}
