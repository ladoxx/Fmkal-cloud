import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  UserRole,
  type MediaQueueStatsDto,
  type PhotoAlbumDto,
  type PhotoExifDto,
  type PhotoItemDto,
  type PhotoMapPointDto,
} from '@fmkal/shared';
import type { FileItem, PhotoAlbum, PhotoMetadata, Prisma } from '@prisma/client';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { MediaQueueService } from '../media/media-queue.service';
import { CryptoService } from '../security/crypto.service';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  AlbumItemsDto,
  CreatePhotoAlbumDto,
  ListPhotosQueryDto,
  ThumbnailSize,
  UpdatePhotoAlbumDto,
} from './dto/photos.dto';

export interface PhotoThumbnailPayload {
  readonly stream: fs.ReadStream;
  readonly sizeBytes: string;
}

type FileWithPhotoMetadata = FileItem & {
  photoMetadata: PhotoMetadata | null;
};

type AlbumWithCount = PhotoAlbum & {
  _count: {
    items: number;
  };
};

const DEFAULT_MARKER_FILE = '.fmkal-pool-marker';

@Injectable()
export class PhotosService {
  private readonly logger = new Logger(PhotosService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
    private readonly mediaQueue: MediaQueueService,
    private readonly cryptoService: CryptoService,
  ) {}

  async listPhotos(
    user: AuthenticatedUser,
    query: ListPhotosQueryDto,
  ): Promise<PhotoItemDto[]> {
    const where: Prisma.FileItemWhereInput = {
      ownerId: user.sub,
      isTrashed: false,
      isVaultItem: false,
      mimeType: { startsWith: 'image/' },
    };

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      where.name = {
        contains: trimmedSearch,
        mode: 'insensitive',
      };
    }

    if (query.favoritesOnly) {
      where.isFavorite = true;
    }

    if (query.albumId) {
      const album = await this.prisma.photoAlbum.findFirst({
        where: {
          id: query.albumId,
          ownerId: user.sub,
        },
        select: { id: true },
      });

      if (!album) {
        throw new NotFoundException({
          code: 'ALBUM_NOT_FOUND',
          messageKey: 'errors.albumNotFound',
        });
      }

      where.albumItems = {
        some: { albumId: album.id },
      };
    }

    const files = await this.prisma.fileItem.findMany({
      where,
      include: {
        photoMetadata: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    files.sort((a, b) => {
      const timeA = (a.photoMetadata?.takenAt ?? a.createdAt).getTime();
      const timeB = (b.photoMetadata?.takenAt ?? b.createdAt).getTime();
      if (timeB !== timeA) {
        return timeB - timeA;
      }
      return b.createdAt.getTime() - a.createdAt.getTime();
    });

    return files.map((file) => this.toPhotoItemDto(file));
  }

  async getThumbnail(
    user: AuthenticatedUser,
    fileId: string,
    size: ThumbnailSize = 'sm',
  ): Promise<PhotoThumbnailPayload> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'image/' },
      },
      include: {
        storagePool: true,
        photoMetadata: true,
      },
    });

    if (!file || !file.storagePool) {
      throw new NotFoundException({
        code: 'PHOTO_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const poolRoot = path.resolve(file.storagePool.mountPath);
    const markerFile = file.storagePool.markerFile || DEFAULT_MARKER_FILE;
    await this.storageEngine.assertMountReady(poolRoot, markerFile);

    let metadata: PhotoMetadata | null = file.photoMetadata;
    let thumbAbsPath = await this.resolveExistingThumbnailPath(
      poolRoot,
      metadata,
      size,
    );

    if (!thumbAbsPath) {
      try {
        metadata = await this.mediaQueue.processPhoto(file.id);
      } catch (error) {
        this.logger.warn(
          `On-demand thumbnail generation failed for photo ${file.id}: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
        throw new NotFoundException({
          code: 'THUMBNAIL_UNAVAILABLE',
          messageKey: 'errors.thumbnailUnavailable',
        });
      }

      thumbAbsPath = await this.resolveExistingThumbnailPath(
        poolRoot,
        metadata,
        size,
      );
    }

    if (!thumbAbsPath) {
      throw new NotFoundException({
        code: 'THUMBNAIL_UNAVAILABLE',
        messageKey: 'errors.thumbnailUnavailable',
      });
    }

    const stat = await fsp.stat(thumbAbsPath);
    return {
      stream: fs.createReadStream(thumbAbsPath),
      sizeBytes: stat.size.toString(),
    };
  }

  async scanPhotos(user: AuthenticatedUser): Promise<{ queued: number }> {
    const unprocessed = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'image/' },
        photoMetadata: { is: null },
      },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });

    for (const file of unprocessed) {
      await this.mediaQueue.enqueuePhotoProcessing(file.id);
    }

    return { queued: unprocessed.length };
  }

  async getMapPoints(user: AuthenticatedUser): Promise<PhotoMapPointDto[]> {
    const files = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'image/' },
        photoMetadata: {
          is: {
            latitude: { not: null },
            longitude: { not: null },
          },
        },
      },
      include: {
        photoMetadata: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const points: PhotoMapPointDto[] = [];
    for (const file of files) {
      const meta = file.photoMetadata;
      if (
        meta &&
        typeof meta.latitude === 'number' &&
        typeof meta.longitude === 'number'
      ) {
        points.push({
          fileId: file.id,
          name: file.name,
          takenAt: meta.takenAt ? meta.takenAt.toISOString() : null,
          latitude: meta.latitude,
          longitude: meta.longitude,
        });
      }
    }

    return points;
  }

  async getQueueStats(): Promise<MediaQueueStatsDto> {
    return this.mediaQueue.getQueueStats();
  }

  async listAlbums(user: AuthenticatedUser): Promise<PhotoAlbumDto[]> {
    const albums = await this.prisma.photoAlbum.findMany({
      where: { ownerId: user.sub },
      include: {
        _count: {
          select: { items: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return albums.map((album) => this.toAlbumDto(album));
  }

  async createAlbum(
    user: AuthenticatedUser,
    dto: CreatePhotoAlbumDto,
  ): Promise<PhotoAlbumDto> {
    const name = dto.name.trim();
    if (!name) {
      throw new BadRequestException({
        code: 'INVALID_ALBUM_NAME',
        messageKey: 'errors.invalidInput',
      });
    }

    const description = dto.description?.trim() || null;

    const created = await this.prisma.photoAlbum.create({
      data: {
        ownerId: user.sub,
        name,
        description,
      },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toAlbumDto(created);
  }

  async updateAlbum(
    user: AuthenticatedUser,
    albumId: string,
    dto: UpdatePhotoAlbumDto,
  ): Promise<PhotoAlbumDto> {
    const existing = await this.assertOwnedAlbum(user.sub, albumId);

    const data: Prisma.PhotoAlbumUpdateInput = {};

    if (dto.name !== undefined) {
      const trimmed = dto.name.trim();
      if (!trimmed) {
        throw new BadRequestException({
          code: 'INVALID_ALBUM_NAME',
          messageKey: 'errors.invalidInput',
        });
      }
      data.name = trimmed;
    }

    if (dto.description !== undefined) {
      data.description = dto.description.trim() || null;
    }

    if (dto.coverFileId !== undefined) {
      if (dto.coverFileId === null) {
        data.coverFileId = null;
      } else {
        const coverFile = await this.prisma.fileItem.findFirst({
          where: {
            id: dto.coverFileId,
            ownerId: user.sub,
            isTrashed: false,
            isVaultItem: false,
            mimeType: { startsWith: 'image/' },
          },
          select: { id: true },
        });

        if (!coverFile) {
          throw new ForbiddenException({
            code: 'INVALID_COVER_PHOTO',
            messageKey: 'errors.fileNotFound',
          });
        }
        data.coverFileId = coverFile.id;
      }
    }

    const updated = await this.prisma.photoAlbum.update({
      where: { id: existing.id },
      data,
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toAlbumDto(updated);
  }

  async deleteAlbum(
    user: AuthenticatedUser,
    albumId: string,
  ): Promise<{ deleted: boolean; id: string }> {
    const existing = await this.assertOwnedAlbum(user.sub, albumId);

    await this.prisma.photoAlbum.delete({
      where: { id: existing.id },
    });

    return { deleted: true, id: existing.id };
  }

  async addAlbumItems(
    user: AuthenticatedUser,
    albumId: string,
    dto: AlbumItemsDto,
  ): Promise<PhotoAlbumDto> {
    const album = await this.assertOwnedAlbum(user.sub, albumId);

    const uniqueFileIds = Array.from(new Set(dto.fileIds));
    const validPhotos = await this.prisma.fileItem.findMany({
      where: {
        id: { in: uniqueFileIds },
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'image/' },
      },
      select: { id: true },
    });

    if (validPhotos.length !== uniqueFileIds.length) {
      throw new ForbiddenException({
        code: 'INVALID_PHOTO_ITEMS',
        messageKey: 'errors.forbidden',
      });
    }

    await this.prisma.photoAlbumItem.createMany({
      data: uniqueFileIds.map((fileId) => ({
        albumId: album.id,
        fileId,
      })),
      skipDuplicates: true,
    });

    const updated = await this.prisma.photoAlbum.update({
      where: { id: album.id },
      data: {
        coverFileId: album.coverFileId ?? uniqueFileIds[0] ?? null,
      },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toAlbumDto(updated);
  }

  async removeAlbumItem(
    user: AuthenticatedUser,
    albumId: string,
    fileId: string,
  ): Promise<PhotoAlbumDto> {
    const album = await this.assertOwnedAlbum(user.sub, albumId);

    await this.prisma.photoAlbumItem.deleteMany({
      where: {
        albumId: album.id,
        fileId,
      },
    });

    let nextCoverFileId = album.coverFileId;
    if (album.coverFileId === fileId) {
      const fallbackItem = await this.prisma.photoAlbumItem.findFirst({
        where: { albumId: album.id },
        orderBy: { addedAt: 'asc' },
        select: { fileId: true },
      });
      nextCoverFileId = fallbackItem?.fileId ?? null;
    }

    const updated = await this.prisma.photoAlbum.update({
      where: { id: album.id },
      data: {
        coverFileId: nextCoverFileId,
      },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toAlbumDto(updated);
  }

  async toggleAlbumShare(
    user: AuthenticatedUser,
    albumId: string,
  ): Promise<PhotoAlbumDto> {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_SHARING_DISABLED',
        messageKey: 'errors.demoActionForbidden',
      });
    }

    const album = await this.assertOwnedAlbum(user.sub, albumId);
    const nextIsShared = !album.isShared;
    const nextShareToken = nextIsShared
      ? this.cryptoService.randomToken(20)
      : null;

    const updated = await this.prisma.photoAlbum.update({
      where: { id: album.id },
      data: {
        isShared: nextIsShared,
        shareToken: nextShareToken,
      },
      include: {
        _count: {
          select: { items: true },
        },
      },
    });

    return this.toAlbumDto(updated);
  }

  private async assertOwnedAlbum(
    ownerId: string,
    albumId: string,
  ): Promise<PhotoAlbum> {
    const album = await this.prisma.photoAlbum.findFirst({
      where: {
        id: albumId,
        ownerId,
      },
    });

    if (!album) {
      throw new NotFoundException({
        code: 'ALBUM_NOT_FOUND',
        messageKey: 'errors.albumNotFound',
      });
    }

    return album;
  }

  private async resolveExistingThumbnailPath(
    poolRoot: string,
    metadata: PhotoMetadata | null,
    size: ThumbnailSize,
  ): Promise<string | null> {
    const relPath =
      size === 'md' ? metadata?.thumbMdPath : metadata?.thumbSmPath;
    if (!relPath) {
      return null;
    }

    const absPath = this.storageEngine.resolveSafePath(poolRoot, relPath);
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, absPath);

    try {
      const stat = await fsp.stat(absPath);
      return stat.isFile() ? absPath : null;
    } catch {
      return null;
    }
  }

  private toPhotoItemDto(file: FileWithPhotoMetadata): PhotoItemDto {
    const meta = file.photoMetadata;
    const exif: PhotoExifDto | null = meta
      ? {
          width: meta.width,
          height: meta.height,
          takenAt: meta.takenAt ? meta.takenAt.toISOString() : null,
          cameraMake: meta.cameraMake,
          cameraModel: meta.cameraModel,
          lens: meta.lens,
          iso: meta.iso,
          aperture: meta.aperture,
          shutterSpeed: meta.shutterSpeed,
          latitude: meta.latitude,
          longitude: meta.longitude,
        }
      : null;

    return {
      fileId: file.id,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      isFavorite: file.isFavorite,
      createdAt: file.createdAt.toISOString(),
      takenAt: meta?.takenAt ? meta.takenAt.toISOString() : null,
      exif,
      hasThumbnail: Boolean(meta?.thumbSmPath && meta?.thumbMdPath),
    };
  }

  private toAlbumDto(album: AlbumWithCount): PhotoAlbumDto {
    return {
      id: album.id,
      name: album.name,
      description: album.description,
      coverFileId: album.coverFileId,
      photoCount: album._count.items,
      isShared: album.isShared,
      shareToken: album.shareToken,
      createdAt: album.createdAt.toISOString(),
      updatedAt: album.updatedAt.toISOString(),
    };
  }
}
