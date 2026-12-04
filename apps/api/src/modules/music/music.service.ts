import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type {
  MusicPlaylistDto,
  MusicStreamTokenResponse,
  MusicTrackDto,
} from '@fmkal/shared';
import type {
  FileItem,
  MusicMetadata,
  MusicPlaylist,
  Prisma,
} from '@prisma/client';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { FfmpegService } from '../media/ffmpeg.service';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  CreateMusicPlaylistDto,
  ListMusicTracksQueryDto,
  PlaylistItemsDto,
  UpdateMusicPlaylistDto,
} from './dto/music.dto';

const DEFAULT_MARKER_FILE = '.fmkal-mount';
const MUSIC_STREAM_TOKEN_TTL_SEC = 1800; // 30 minutes

interface MusicStreamTokenPayload {
  purpose: string;
  sub: string;
  fileId: string;
  sessionId?: string;
}

type FileWithMusicMetadata = FileItem & {
  musicMetadata: MusicMetadata | null;
};

type PlaylistWithCount = MusicPlaylist & {
  _count: {
    items: number;
  };
};

export type MusicRangeStreamResult =
  | {
      readonly unsatisfiable: true;
      readonly fileSize: number;
    }
  | {
      readonly unsatisfiable: false;
      readonly statusCode: number;
      readonly mimeType: string;
      readonly contentLength: string;
      readonly contentRange?: string;
      readonly stream: fs.ReadStream;
    };

export interface MusicCoverPayload {
  readonly stream: fs.ReadStream;
  readonly sizeBytes: string;
}

@Injectable()
export class MusicService {
  private readonly logger = new Logger(MusicService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
    private readonly ffmpegService: FfmpegService,
    private readonly jwtService: JwtService,
  ) {}

  async listTracks(
    user: AuthenticatedUser,
    query: ListMusicTracksQueryDto,
  ): Promise<MusicTrackDto[]> {
    const where: Prisma.FileItemWhereInput = {
      ownerId: user.sub,
      isTrashed: false,
      isVaultItem: false,
      mimeType: { startsWith: 'audio/' },
    };

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      where.OR = [
        { name: { contains: trimmedSearch, mode: 'insensitive' } },
        {
          musicMetadata: {
            is: {
              OR: [
                { title: { contains: trimmedSearch, mode: 'insensitive' } },
                { artist: { contains: trimmedSearch, mode: 'insensitive' } },
                { album: { contains: trimmedSearch, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];
    }

    const trimmedArtist = query.artist?.trim();
    const trimmedAlbum = query.album?.trim();
    if (trimmedArtist || trimmedAlbum) {
      const metaFilter: Prisma.MusicMetadataWhereInput = {};
      if (trimmedArtist) {
        metaFilter.artist = { equals: trimmedArtist, mode: 'insensitive' };
      }
      if (trimmedAlbum) {
        metaFilter.album = { equals: trimmedAlbum, mode: 'insensitive' };
      }
      where.musicMetadata = { is: metaFilter };
    }

    if (query.playlistId) {
      await this.assertOwnedPlaylist(user.sub, query.playlistId);
      const playlistItems = await this.prisma.musicPlaylistItem.findMany({
        where: {
          playlistId: query.playlistId,
          file: where,
        },
        include: {
          file: {
            include: { musicMetadata: true },
          },
        },
        orderBy: [{ position: 'asc' }, { addedAt: 'asc' }],
      });

      return playlistItems.map((item) => this.toTrackDto(item.file));
    }

    const files = await this.prisma.fileItem.findMany({
      where,
      include: {
        musicMetadata: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return files.map((file) => this.toTrackDto(file));
  }

  async getPlayHistory(user: AuthenticatedUser): Promise<MusicTrackDto[]> {
    const history = await this.prisma.musicPlayHistory.findMany({
      where: {
        userId: user.sub,
        file: {
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
          mimeType: { startsWith: 'audio/' },
        },
      },
      include: {
        file: {
          include: { musicMetadata: true },
        },
      },
      orderBy: { playedAt: 'desc' },
      take: 50,
    });

    return history.map((entry) => this.toTrackDto(entry.file));
  }

  async scanTracks(user: AuthenticatedUser): Promise<{ processed: number }> {
    const tracks = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'audio/' },
        musicMetadata: { is: null },
      },
      include: {
        storagePool: true,
        owner: { select: { id: true, username: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    let processed = 0;

    for (const track of tracks) {
      if (!track.storagePool || !track.owner) {
        continue;
      }

      try {
        const poolRoot = path.resolve(track.storagePool.mountPath);
        const markerFile = track.storagePool.markerFile || DEFAULT_MARKER_FILE;
        await this.storageEngine.assertMountReady(poolRoot, markerFile);

        const sourcePath = this.storageEngine.getUserItemPath(
          poolRoot,
          track.owner.username,
          track.relativePath,
        );
        await this.storageEngine.assertNoSymlinkEscape(poolRoot, sourcePath);

        const probe = await this.ffmpegService.probeAudio(sourcePath);

        const safeOwnerId = this.storageEngine.sanitizeSegment(track.ownerId);
        const safeFileId = this.storageEngine.sanitizeSegment(track.id);
        const coverRel = `.thumbs/${safeOwnerId}/${safeFileId}/cover.webp`;
        const coverAbs = this.storageEngine.resolveSafePath(poolRoot, coverRel);
        await this.storageEngine.assertNoSymlinkEscape(poolRoot, coverAbs);

        const hasCover = await this.ffmpegService.extractAudioCover(
          sourcePath,
          coverAbs,
        );

        if (!probe && !hasCover) {
          continue;
        }

        await this.prisma.musicMetadata.upsert({
          where: { fileId: track.id },
          create: {
            fileId: track.id,
            title: probe?.title ?? null,
            artist: probe?.artist ?? null,
            album: probe?.album ?? null,
            genre: probe?.genre ?? null,
            trackNumber: probe?.trackNumber ?? null,
            year: probe?.year ?? null,
            durationSec: probe?.durationSec ?? null,
            coverPath: hasCover ? coverRel : null,
            processedAt: new Date(),
          },
          update: {
            title: probe?.title ?? null,
            artist: probe?.artist ?? null,
            album: probe?.album ?? null,
            genre: probe?.genre ?? null,
            trackNumber: probe?.trackNumber ?? null,
            year: probe?.year ?? null,
            durationSec: probe?.durationSec ?? null,
            coverPath: hasCover ? coverRel : null,
            processedAt: new Date(),
          },
        });

        processed += 1;
      } catch (error) {
        this.logger.warn(
          `Music scan failed for file ${track.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }

    return { processed };
  }

  async createStreamToken(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<MusicStreamTokenResponse> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'audio/' },
      },
      select: { id: true },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'AUDIO_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    await this.prisma.musicPlayHistory.create({
      data: {
        userId: user.sub,
        fileId: file.id,
      },
    });

    const token = await this.jwtService.signAsync(
      {
        purpose: 'music-stream',
        sub: user.sub,
        fileId: file.id,
        sessionId: user.sessionId,
      },
      { expiresIn: MUSIC_STREAM_TOKEN_TTL_SEC },
    );

    return {
      streamUrl: `/api/v1/music/play/${token}`,
      expiresInSec: MUSIC_STREAM_TOKEN_TTL_SEC,
    };
  }

  async streamByToken(
    token: string,
    rangeHeader?: string,
  ): Promise<MusicRangeStreamResult> {
    let payload: MusicStreamTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<MusicStreamTokenPayload>(
        token,
      );
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_STREAM_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    if (
      payload.purpose !== 'music-stream' ||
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
        mimeType: { startsWith: 'audio/' },
      },
      include: {
        storagePool: true,
        owner: { select: { id: true, username: true, isActive: true } },
      },
    });

    if (!file || !file.storagePool || !file.owner || !file.owner.isActive) {
      throw new NotFoundException({
        code: 'AUDIO_NOT_FOUND',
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
        code: 'AUDIO_FILE_MISSING',
        messageKey: 'errors.fileNotFound',
      });
    }

    const fileSize = stat.size;
    const mimeType = file.mimeType || 'audio/mpeg';

    if (!rangeHeader) {
      return {
        unsatisfiable: false,
        statusCode: HttpStatus.OK,
        mimeType,
        contentLength: fileSize.toString(),
        stream: fs.createReadStream(diskPath),
      };
    }

    const parsedRange = this.parseByteRange(rangeHeader, fileSize);
    if (!parsedRange) {
      return {
        unsatisfiable: true,
        fileSize,
      };
    }

    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;

    return {
      unsatisfiable: false,
      statusCode: HttpStatus.PARTIAL_CONTENT,
      mimeType,
      contentLength: chunkSize.toString(),
      contentRange: `bytes ${start}-${end}/${fileSize}`,
      stream: fs.createReadStream(diskPath, { start, end }),
    };
  }

  async getCover(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<MusicCoverPayload> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'audio/' },
      },
      include: {
        storagePool: true,
        musicMetadata: true,
      },
    });

    if (!file || !file.storagePool || !file.musicMetadata?.coverPath) {
      throw new NotFoundException({
        code: 'COVER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    const poolRoot = path.resolve(file.storagePool.mountPath);
    const markerFile = file.storagePool.markerFile || DEFAULT_MARKER_FILE;
    await this.storageEngine.assertMountReady(poolRoot, markerFile);

    const coverAbs = this.storageEngine.resolveSafePath(
      poolRoot,
      file.musicMetadata.coverPath,
    );
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, coverAbs);

    let stat: fs.Stats;
    try {
      stat = await fsp.stat(coverAbs);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error('Not a valid file');
      }
    } catch {
      throw new NotFoundException({
        code: 'COVER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    return {
      stream: fs.createReadStream(coverAbs),
      sizeBytes: stat.size.toString(),
    };
  }

  // ==========================================================================
  // PLAYLISTS (OWNER ISOLATED)
  // ==========================================================================

  async listPlaylists(user: AuthenticatedUser): Promise<MusicPlaylistDto[]> {
    const playlists = await this.prisma.musicPlaylist.findMany({
      where: { ownerId: user.sub },
      include: {
        _count: {
          select: { items: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return playlists.map((p) => this.toPlaylistDto(p));
  }

  async createPlaylist(
    user: AuthenticatedUser,
    dto: CreateMusicPlaylistDto,
  ): Promise<MusicPlaylistDto> {
    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException({
        code: 'INVALID_PLAYLIST_NAME',
        messageKey: 'errors.invalidInput',
      });
    }

    const created = await this.prisma.musicPlaylist.create({
      data: {
        ownerId: user.sub,
        name,
        description: dto.description?.trim() || null,
      },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toPlaylistDto(created);
  }

  async updatePlaylist(
    user: AuthenticatedUser,
    playlistId: string,
    dto: UpdateMusicPlaylistDto,
  ): Promise<MusicPlaylistDto> {
    const existing = await this.assertOwnedPlaylist(user.sub, playlistId);

    const data: Prisma.MusicPlaylistUpdateInput = {};
    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) {
        throw new BadRequestException({
          code: 'INVALID_PLAYLIST_NAME',
          messageKey: 'errors.invalidInput',
        });
      }
      data.name = trimmed;
    }

    if (dto.description !== undefined) {
      data.description = dto.description.trim() || null;
    }

    const updated = await this.prisma.musicPlaylist.update({
      where: { id: existing.id },
      data,
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toPlaylistDto(updated);
  }

  async deletePlaylist(
    user: AuthenticatedUser,
    playlistId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    const existing = await this.assertOwnedPlaylist(user.sub, playlistId);

    await this.prisma.musicPlaylist.delete({
      where: { id: existing.id },
    });

    return { deleted: true, id: existing.id };
  }

  async addPlaylistItems(
    user: AuthenticatedUser,
    playlistId: string,
    dto: PlaylistItemsDto,
  ): Promise<MusicPlaylistDto> {
    const playlist = await this.assertOwnedPlaylist(user.sub, playlistId);

    const uniqueFileIds = Array.from(new Set(dto.fileIds));
    const validTracks = await this.prisma.fileItem.findMany({
      where: {
        id: { in: uniqueFileIds },
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'audio/' },
      },
      select: { id: true },
    });

    if (validTracks.length !== uniqueFileIds.length) {
      throw new ForbiddenException({
        code: 'INVALID_AUDIO_ITEMS',
        messageKey: 'errors.forbidden',
      });
    }

    const maxPos = await this.prisma.musicPlaylistItem.aggregate({
      where: { playlistId: playlist.id },
      _max: { position: true },
    });
    const basePosition = (maxPos._max.position ?? -1) + 1;

    await this.prisma.musicPlaylistItem.createMany({
      data: uniqueFileIds.map((fileId, idx) => ({
        playlistId: playlist.id,
        fileId,
        position: basePosition + idx,
      })),
      skipDuplicates: true,
    });

    const updated = await this.prisma.musicPlaylist.update({
      where: { id: playlist.id },
      data: { updatedAt: new Date() },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toPlaylistDto(updated);
  }

  async removePlaylistItem(
    user: AuthenticatedUser,
    playlistId: string,
    fileId: string,
  ): Promise<MusicPlaylistDto> {
    const playlist = await this.assertOwnedPlaylist(user.sub, playlistId);

    await this.prisma.musicPlaylistItem.deleteMany({
      where: {
        playlistId: playlist.id,
        fileId,
      },
    });

    const updated = await this.prisma.musicPlaylist.update({
      where: { id: playlist.id },
      data: { updatedAt: new Date() },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toPlaylistDto(updated);
  }

  // ==========================================================================
  // PRIVATE HELPERS
  // ==========================================================================

  private async assertOwnedPlaylist(
    ownerId: string,
    playlistId: string,
  ): Promise<MusicPlaylist> {
    const playlist = await this.prisma.musicPlaylist.findFirst({
      where: {
        id: playlistId,
        ownerId,
      },
    });

    if (!playlist) {
      throw new NotFoundException({
        code: 'PLAYLIST_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    return playlist;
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
      const suffixLength = Number.parseInt(rawEnd, 10);
      if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
        return null;
      }
      start = Math.max(0, fileSize - suffixLength);
      end = fileSize - 1;
    } else if (rawStart !== '') {
      start = Number.parseInt(rawStart, 10);
      end = rawEnd !== '' ? Number.parseInt(rawEnd, 10) : fileSize - 1;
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

  private stripExtension(filename: string): string {
    const ext = path.extname(filename);
    return ext ? filename.slice(0, -ext.length) : filename;
  }

  private toTrackDto(file: FileWithMusicMetadata): MusicTrackDto {
    const meta = file.musicMetadata;
    return {
      fileId: file.id,
      name: file.name,
      title: meta?.title || this.stripExtension(file.name),
      artist: meta?.artist ?? null,
      album: meta?.album ?? null,
      genre: meta?.genre ?? null,
      trackNumber: meta?.trackNumber ?? null,
      year: meta?.year ?? null,
      durationSec: meta?.durationSec ?? null,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      hasCover: Boolean(meta?.coverPath),
      isFavorite: file.isFavorite,
      createdAt: file.createdAt.toISOString(),
    };
  }

  private toPlaylistDto(playlist: PlaylistWithCount): MusicPlaylistDto {
    return {
      id: playlist.id,
      name: playlist.name,
      description: playlist.description,
      trackCount: playlist._count.items,
      createdAt: playlist.createdAt.toISOString(),
      updatedAt: playlist.updatedAt.toISOString(),
    };
  }
}
