import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  UserRole,
  type DirectoryBreadcrumb,
  type DirectoryListingResponse,
  type FileItemDto,
  type FolderItemDto,
} from '@fmkal/shared';
import type { FileItem, Folder, Prisma } from '@prisma/client';
import archiver from 'archiver';
import * as yauzl from 'yauzl';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  CopyFileDto,
  CreateFolderDto,
  ListFilesQueryDto,
  UpdateFileDto,
  UpdateFolderDto,
  ZipCreateDto,
} from './dto/files.dto';

export interface FileDownloadPayload {
  readonly stream: fs.ReadStream;
  readonly mimeType: string;
  readonly sizeBytes: string;
  readonly contentDisposition: string;
  readonly fileName: string;
}

const SAFE_INLINE_MIME_TYPES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
  'text/plain',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'audio/flac',
  'audio/mp4',
  'audio/webm',
  'video/mp4',
  'video/webm',
  'video/ogg',
]);

const MAX_UNZIP_ENTRIES = 2000;
const MAX_UNZIP_TOTAL_BYTES = 256n * 1024n * 1024n; // 256 MB safety cap per unzip
const MAX_UNZIP_COMPRESSION_RATIO = 100n;
const ZIP_RATIO_CHECK_MIN_BYTES = 10n * 1024n * 1024n; // 10 MB

const EXTENSION_MIME_MAP: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.zip': 'application/zip',
  '.csv': 'text/csv',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx':
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  toFolderDto(folder: Folder): FolderItemDto {
    return {
      id: folder.id,
      parentId: folder.parentId,
      name: folder.name,
      relativePath: folder.relativePath,
      colorHex: folder.colorHex,
      icon: folder.icon,
      isFavorite: folder.isFavorite,
      isTrashed: folder.isTrashed,
      trashedAt: folder.trashedAt ? folder.trashedAt.toISOString() : null,
      createdAt: folder.createdAt.toISOString(),
      updatedAt: folder.updatedAt.toISOString(),
    };
  }

  toFileDto(file: FileItem): FileItemDto {
    return {
      id: file.id,
      folderId: file.folderId,
      name: file.name,
      relativePath: file.relativePath,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      sha256Hash: file.sha256Hash,
      tags: file.tags,
      isFavorite: file.isFavorite,
      isTrashed: file.isTrashed,
      trashedAt: file.trashedAt ? file.trashedAt.toISOString() : null,
      createdAt: file.createdAt.toISOString(),
      updatedAt: file.updatedAt.toISOString(),
    };
  }

  async listDirectory(
    user: AuthenticatedUser,
    query: ListFilesQueryDto,
  ): Promise<DirectoryListingResponse> {
    let currentFolder: Folder | null = null;
    const breadcrumbs: DirectoryBreadcrumb[] = [];

    if (query.folderId) {
      currentFolder = await this.prisma.folder.findFirst({
        where: {
          id: query.folderId,
          ownerId: user.sub,
          isTrashed: false,
        },
      });

      if (!currentFolder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }

      const visited = new Set<string>();
      let cursor: Folder | null = currentFolder;
      while (cursor && !visited.has(cursor.id)) {
        visited.add(cursor.id);
        breadcrumbs.unshift({ id: cursor.id, name: cursor.name });
        if (!cursor.parentId) {
          break;
        }
        cursor = await this.prisma.folder.findFirst({
          where: {
            id: cursor.parentId,
            ownerId: user.sub,
            isTrashed: false,
          },
        });
      }
    }

    const trimmedSearch = query.search?.trim() || undefined;
    const trimmedTag = query.tag?.trim() || undefined;
    const favoritesOnly = query.favoritesOnly === true;
    const isFilteredView = Boolean(trimmedSearch || trimmedTag || favoritesOnly);

    const folderWhere: Prisma.FolderWhereInput = {
      ownerId: user.sub,
      isTrashed: false,
    };

    const fileWhere: Prisma.FileItemWhereInput = {
      ownerId: user.sub,
      isTrashed: false,
      isVaultItem: false,
    };

    if (!isFilteredView) {
      folderWhere.parentId = currentFolder ? currentFolder.id : null;
      fileWhere.folderId = currentFolder ? currentFolder.id : null;
    } else if (currentFolder) {
      folderWhere.parentId = currentFolder.id;
      fileWhere.folderId = currentFolder.id;
    }

    if (trimmedSearch) {
      folderWhere.name = { contains: trimmedSearch, mode: 'insensitive' };
      fileWhere.name = { contains: trimmedSearch, mode: 'insensitive' };
    }

    if (favoritesOnly) {
      folderWhere.isFavorite = true;
      fileWhere.isFavorite = true;
    }

    if (trimmedTag) {
      fileWhere.tags = { has: trimmedTag };
    }

    const [folders, files] = await Promise.all([
      trimmedTag
        ? Promise.resolve<Folder[]>([])
        : this.prisma.folder.findMany({
            where: folderWhere,
            orderBy: { name: 'asc' },
          }),
      this.prisma.fileItem.findMany({
        where: fileWhere,
        orderBy: { name: 'asc' },
      }),
    ]);

    return {
      currentFolder: currentFolder ? this.toFolderDto(currentFolder) : null,
      breadcrumbs,
      folders: folders.map((f) => this.toFolderDto(f)),
      files: files.map((f) => this.toFileDto(f)),
    };
  }

  async createFolder(
    user: AuthenticatedUser,
    dto: CreateFolderDto,
  ): Promise<FolderItemDto> {
    const cleanName = this.storageEngine.sanitizeSegment(dto.name);
    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      requireWritable: true,
    });

    let parent: Folder | null = null;
    if (dto.parentId) {
      parent = await this.prisma.folder.findFirst({
        where: {
          id: dto.parentId,
          ownerId: user.sub,
          isTrashed: false,
          storagePoolId: pool.poolId,
        },
      });
      if (!parent) {
        throw new NotFoundException({
          code: 'PARENT_FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
    }

    const relativePath = parent
      ? `${parent.relativePath}/${cleanName}`
      : cleanName;

    const existing = await this.prisma.folder.findUnique({
      where: {
        ownerId_storagePoolId_relativePath: {
          ownerId: user.sub,
          storagePoolId: pool.poolId,
          relativePath,
        },
      },
    });

    if (existing) {
      throw new ConflictException({
        code: 'FOLDER_ALREADY_EXISTS',
        messageKey: 'errors.folderAlreadyExists',
      });
    }

    const diskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      relativePath,
    );
    await this.storageEngine.ensureDirectory(pool.rootPath, diskPath);

    const created = await this.prisma.folder.create({
      data: {
        ownerId: user.sub,
        storagePoolId: pool.poolId,
        parentId: parent ? parent.id : null,
        name: cleanName,
        relativePath,
        colorHex: dto.colorHex ?? null,
        icon: dto.icon?.trim() || null,
      },
    });

    return this.toFolderDto(created);
  }

  async updateFolder(
    user: AuthenticatedUser,
    folderId: string,
    dto: UpdateFolderDto,
  ): Promise<FolderItemDto> {
    const folder = await this.prisma.folder.findFirst({
      where: {
        id: folderId,
        ownerId: user.sub,
        isTrashed: false,
      },
    });

    if (!folder) {
      throw new NotFoundException({
        code: 'FOLDER_NOT_FOUND',
        messageKey: 'errors.folderNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: folder.storagePoolId,
      requireWritable: true,
    });

    const nextName =
      dto.name !== undefined
        ? this.storageEngine.sanitizeSegment(dto.name)
        : folder.name;

    let nextParentId = folder.parentId;
    let nextParent: Folder | null = null;

    if (dto.parentId !== undefined) {
      if (dto.parentId === folder.id) {
        throw new BadRequestException({
          code: 'INVALID_MOVE_TARGET',
          messageKey: 'errors.invalidMoveTarget',
        });
      }

      if (dto.parentId === null) {
        nextParentId = null;
      } else {
        nextParent = await this.prisma.folder.findFirst({
          where: {
            id: dto.parentId,
            ownerId: user.sub,
            isTrashed: false,
            storagePoolId: folder.storagePoolId,
          },
        });

        if (!nextParent) {
          throw new NotFoundException({
            code: 'PARENT_FOLDER_NOT_FOUND',
            messageKey: 'errors.folderNotFound',
          });
        }

        if (
          nextParent.relativePath === folder.relativePath ||
          nextParent.relativePath.startsWith(`${folder.relativePath}/`)
        ) {
          throw new BadRequestException({
            code: 'INVALID_MOVE_TARGET',
            messageKey: 'errors.invalidMoveTarget',
          });
        }

        nextParentId = nextParent.id;
      }
    } else if (folder.parentId) {
      nextParent = await this.prisma.folder.findFirst({
        where: {
          id: folder.parentId,
          ownerId: user.sub,
        },
      });
    }

    const nextRelativePath = nextParent
      ? `${nextParent.relativePath}/${nextName}`
      : nextName;

    const pathChanged = nextRelativePath !== folder.relativePath;

    if (pathChanged) {
      const collision = await this.prisma.folder.findUnique({
        where: {
          ownerId_storagePoolId_relativePath: {
            ownerId: user.sub,
            storagePoolId: folder.storagePoolId,
            relativePath: nextRelativePath,
          },
        },
      });

      if (collision && collision.id !== folder.id) {
        throw new ConflictException({
          code: 'FOLDER_ALREADY_EXISTS',
          messageKey: 'errors.folderAlreadyExists',
        });
      }

      const oldDiskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        user.username,
        folder.relativePath,
      );
      const newDiskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        user.username,
        nextRelativePath,
      );

      if (await this.storageEngine.pathExists(oldDiskPath)) {
        await this.storageEngine.movePathSafely(
          pool.rootPath,
          oldDiskPath,
          newDiskPath,
        );
      } else {
        await this.storageEngine.ensureDirectory(pool.rootPath, newDiskPath);
      }
    }

    const oldPrefix = `${folder.relativePath}/`;
    const newPrefix = `${nextRelativePath}/`;

    const updated = await this.prisma.$transaction(async (tx) => {
      const updatedFolder = await tx.folder.update({
        where: { id: folder.id },
        data: {
          name: nextName,
          parentId: nextParentId,
          relativePath: nextRelativePath,
          ...(dto.colorHex !== undefined ? { colorHex: dto.colorHex } : {}),
          ...(dto.icon !== undefined ? { icon: dto.icon?.trim() || null } : {}),
          ...(dto.isFavorite !== undefined
            ? { isFavorite: dto.isFavorite }
            : {}),
        },
      });

      if (pathChanged) {
        const descendantFolders = await tx.folder.findMany({
          where: {
            ownerId: user.sub,
            storagePoolId: folder.storagePoolId,
            isTrashed: false,
            relativePath: { startsWith: oldPrefix },
          },
        });

        for (const child of descendantFolders) {
          const updatedChildPath =
            newPrefix + child.relativePath.slice(oldPrefix.length);
          await tx.folder.update({
            where: { id: child.id },
            data: { relativePath: updatedChildPath },
          });
        }

        const descendantFiles = await tx.fileItem.findMany({
          where: {
            ownerId: user.sub,
            storagePoolId: folder.storagePoolId,
            isTrashed: false,
            relativePath: { startsWith: oldPrefix },
          },
        });

        for (const file of descendantFiles) {
          const updatedFilePath =
            newPrefix + file.relativePath.slice(oldPrefix.length);
          await tx.fileItem.update({
            where: { id: file.id },
            data: { relativePath: updatedFilePath },
          });
        }
      }

      return updatedFolder;
    });

    return this.toFolderDto(updated);
  }

  async trashFolder(
    user: AuthenticatedUser,
    folderId: string,
  ): Promise<{ trashed: boolean; id: string }> {
    const folder = await this.prisma.folder.findFirst({
      where: {
        id: folderId,
        ownerId: user.sub,
        isTrashed: false,
      },
    });

    if (!folder) {
      throw new NotFoundException({
        code: 'FOLDER_NOT_FOUND',
        messageKey: 'errors.folderNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: folder.storagePoolId,
      requireWritable: true,
    });

    const srcPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      folder.relativePath,
    );
    const trashPath = this.storageEngine.getTrashItemPath(
      pool.rootPath,
      user.sub,
      folder.id,
    );

    if (await this.storageEngine.pathExists(srcPath)) {
      await this.storageEngine.movePathSafely(pool.rootPath, srcPath, trashPath);
    }

    const now = new Date();
    const oldPrefix = `${folder.relativePath}/`;
    const trashRelPrefix = `.trash/${folder.id}/`;

    await this.prisma.$transaction(async (tx) => {
      await tx.folder.update({
        where: { id: folder.id },
        data: {
          isTrashed: true,
          trashedAt: now,
          relativePath: `${trashRelPrefix}${folder.relativePath}`,
        },
      });

      const descendantFolders = await tx.folder.findMany({
        where: {
          ownerId: user.sub,
          storagePoolId: folder.storagePoolId,
          isTrashed: false,
          relativePath: { startsWith: oldPrefix },
        },
      });

      for (const child of descendantFolders) {
        await tx.folder.update({
          where: { id: child.id },
          data: {
            isTrashed: true,
            trashedAt: now,
            relativePath: `${trashRelPrefix}${child.relativePath}`,
          },
        });
      }

      const descendantFiles = await tx.fileItem.findMany({
        where: {
          ownerId: user.sub,
          storagePoolId: folder.storagePoolId,
          isTrashed: false,
          relativePath: { startsWith: oldPrefix },
        },
      });

      for (const file of descendantFiles) {
        await tx.fileItem.update({
          where: { id: file.id },
          data: {
            isTrashed: true,
            trashedAt: now,
            relativePath: `${trashRelPrefix}${file.relativePath}`,
          },
        });
      }
    });

    return { trashed: true, id: folder.id };
  }

  async uploadFiles(
    user: AuthenticatedUser,
    files: Express.Multer.File[],
    folderId?: string | null,
    rawRelativePaths?: string | string[],
  ): Promise<FileItemDto[]> {
    if (!files || files.length === 0) {
      throw new BadRequestException({
        code: 'NO_FILES_PROVIDED',
        messageKey: 'errors.noFilesProvided',
      });
    }

    if (user.role === UserRole.DEMO) {
      const MAX_DEMO_BATCH_FILES = 10;
      const MAX_DEMO_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file in shared demo
      if (files.length > MAX_DEMO_BATCH_FILES) {
        throw new BadRequestException({
          code: 'DEMO_UPLOAD_LIMIT_EXCEEDED',
          messageKey: 'errors.fileTooLarge',
        });
      }
      for (const f of files) {
        const sz = f.size ?? f.buffer?.length ?? 0;
        if (sz > MAX_DEMO_SINGLE_FILE_BYTES) {
          throw new PayloadTooLargeException({
            code: 'DEMO_FILE_TOO_LARGE',
            messageKey: 'errors.fileTooLarge',
          });
        }
      }
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      requireWritable: true,
    });

    const totalIncomingBytes = files.reduce(
      (sum, f) => sum + BigInt(f.size ?? f.buffer?.length ?? 0),
      0n,
    );
    await this.storageEngine.assertQuotaAvailable(user.sub, totalIncomingBytes);

    let baseFolder: Folder | null = null;
    if (folderId) {
      baseFolder = await this.prisma.folder.findFirst({
        where: {
          id: folderId,
          ownerId: user.sub,
          isTrashed: false,
          storagePoolId: pool.poolId,
        },
      });
      if (!baseFolder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
    }

    const parsedRelativePaths = this.parseRelativePaths(rawRelativePaths);
    const uploadedResults: FileItemDto[] = [];

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const rawBuffer = file.path
        ? await fsp.readFile(file.path)
        : file.buffer;

      let targetFolder: Folder | null = baseFolder;
      let fileName = this.storageEngine.sanitizeSegment(file.originalname);

      const relPathInput = parsedRelativePaths[i];
      if (relPathInput) {
        const normalizedRel =
          this.storageEngine.normalizeRelativePath(relPathInput);
        const segments = normalizedRel.split('/');
        fileName = this.storageEngine.sanitizeSegment(
          segments[segments.length - 1],
        );
        const subFolderSegments = segments.slice(0, -1);
        if (subFolderSegments.length > 0) {
          targetFolder = await this.ensureFolderChain(
            user,
            pool.poolId,
            pool.rootPath,
            baseFolder,
            subFolderSegments,
          );
        }
      }

      this.storageEngine.validateUploadSafety(user.role, fileName, rawBuffer);
      const buffer = await this.storageEngine.sanitizeDemoImageIfApplicable(
        user.role,
        fileName,
        rawBuffer,
      );
      const incomingSize = BigInt(buffer.length);

      await this.storageEngine.scanWithClamAvIfConfigured(
        user.role,
        buffer,
        fileName,
      );

      const sha256Hash = this.storageEngine.computeSha256(buffer);
      const mimeType = this.resolveMimeType(fileName, file.mimetype);
      const relativePath = targetFolder
        ? `${targetFolder.relativePath}/${fileName}`
        : fileName;

      const diskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        user.username,
        relativePath,
      );

      const existing = await this.prisma.fileItem.findFirst({
        where: {
          ownerId: user.sub,
          storagePoolId: pool.poolId,
          relativePath,
          isTrashed: false,
          isVaultItem: false,
        },
      });

      if (existing) {
        await this.storageEngine.assertQuotaAvailable(user.sub, incomingSize);

        const latestVersion = await this.prisma.fileVersion.findFirst({
          where: { fileId: existing.id },
          orderBy: { versionNumber: 'desc' },
          select: { versionNumber: true },
        });
        const nextVersionNumber = (latestVersion?.versionNumber ?? 0) + 1;
        const versionRelPath = this.storageEngine.getVersionRelativePath(
          user.sub,
          existing.id,
          nextVersionNumber,
        );
        const versionDiskPath = this.storageEngine.getVersionAbsolutePath(
          pool.rootPath,
          user.sub,
          existing.id,
          nextVersionNumber,
        );

        if (await this.storageEngine.pathExists(diskPath)) {
          await this.storageEngine.copyFileSafely(
            pool.rootPath,
            diskPath,
            versionDiskPath,
          );
        }

        await this.storageEngine.writeFileSafely(pool.rootPath, diskPath, buffer);

        const updatedFile = await this.prisma.$transaction(async (tx) => {
          await tx.fileVersion.create({
            data: {
              fileId: existing.id,
              versionNumber: nextVersionNumber,
              storagePath: versionRelPath,
              sizeBytes: existing.sizeBytes,
              sha256Hash: existing.sha256Hash,
              createdById: user.sub,
            },
          });

          return tx.fileItem.update({
            where: { id: existing.id },
            data: {
              sizeBytes: incomingSize,
              sha256Hash,
              mimeType,
            },
          });
        });

        await this.storageEngine.adjustUsedBytes(user.sub, incomingSize);
        uploadedResults.push(this.toFileDto(updatedFile));
      } else {
        await this.storageEngine.assertQuotaAvailable(user.sub, incomingSize);
        await this.storageEngine.writeFileSafely(pool.rootPath, diskPath, buffer);

        try {
          await this.storageEngine.adjustUsedBytes(user.sub, incomingSize);
        } catch (error) {
          await this.storageEngine
            .removePathSafely(pool.rootPath, diskPath)
            .catch(() => undefined);
          throw error;
        }

        const created = await this.prisma.fileItem.create({
          data: {
            ownerId: user.sub,
            storagePoolId: pool.poolId,
            folderId: targetFolder ? targetFolder.id : null,
            name: fileName,
            relativePath,
            mimeType,
            sizeBytes: incomingSize,
            sha256Hash,
          },
        });

        uploadedResults.push(this.toFileDto(created));
      }
    }

    return uploadedResults;
  }

  async getDownloadPayload(
    user: AuthenticatedUser,
    fileId: string,
    inline: boolean,
  ): Promise<FileDownloadPayload> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
      },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: false,
    });

    const diskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      file.relativePath,
    );

    await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, diskPath);
    if (!(await this.storageEngine.pathExists(diskPath))) {
      throw new NotFoundException({
        code: 'FILE_MISSING_ON_DISK',
        messageKey: 'errors.fileNotFound',
      });
    }

    const canInline = inline && this.isSafeInlineMime(file.mimeType, file.name);
    const dispositionType = canInline ? 'inline' : 'attachment';
    const contentDisposition = this.buildContentDisposition(
      dispositionType,
      file.name,
    );

    return {
      stream: fs.createReadStream(diskPath),
      mimeType: canInline ? file.mimeType : 'application/octet-stream',
      sizeBytes: file.sizeBytes.toString(),
      contentDisposition,
      fileName: file.name,
    };
  }

  async updateFile(
    user: AuthenticatedUser,
    fileId: string,
    dto: UpdateFileDto,
  ): Promise<FileItemDto> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
      },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: true,
    });

    const nextName =
      dto.name !== undefined
        ? this.storageEngine.sanitizeSegment(dto.name)
        : file.name;

    if (dto.name !== undefined) {
      this.storageEngine.assertDemoFileNameAllowed(user.role, nextName);
    }

    let nextFolderId = file.folderId;
    let nextFolder: Folder | null = null;

    if (dto.folderId !== undefined) {
      if (dto.folderId === null) {
        nextFolderId = null;
      } else {
        nextFolder = await this.prisma.folder.findFirst({
          where: {
            id: dto.folderId,
            ownerId: user.sub,
            isTrashed: false,
            storagePoolId: file.storagePoolId,
          },
        });
        if (!nextFolder) {
          throw new NotFoundException({
            code: 'FOLDER_NOT_FOUND',
            messageKey: 'errors.folderNotFound',
          });
        }
        nextFolderId = nextFolder.id;
      }
    } else if (file.folderId) {
      nextFolder = await this.prisma.folder.findFirst({
        where: {
          id: file.folderId,
          ownerId: user.sub,
        },
      });
    }

    const nextRelativePath = nextFolder
      ? `${nextFolder.relativePath}/${nextName}`
      : nextName;

    if (nextRelativePath !== file.relativePath) {
      const collision = await this.prisma.fileItem.findUnique({
        where: {
          ownerId_storagePoolId_relativePath: {
            ownerId: user.sub,
            storagePoolId: file.storagePoolId,
            relativePath: nextRelativePath,
          },
        },
      });

      if (collision && collision.id !== file.id) {
        throw new ConflictException({
          code: 'FILE_ALREADY_EXISTS',
          messageKey: 'errors.fileAlreadyExists',
        });
      }

      const oldDiskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        user.username,
        file.relativePath,
      );
      const newDiskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        user.username,
        nextRelativePath,
      );

      if (await this.storageEngine.pathExists(oldDiskPath)) {
        await this.storageEngine.movePathSafely(
          pool.rootPath,
          oldDiskPath,
          newDiskPath,
        );
      }
    }

    const normalizedTags =
      dto.tags !== undefined
        ? Array.from(
            new Set(
              dto.tags
                .map((tag) => tag.trim())
                .filter((tag) => tag.length > 0),
            ),
          )
        : undefined;

    const updated = await this.prisma.fileItem.update({
      where: { id: file.id },
      data: {
        name: nextName,
        folderId: nextFolderId,
        relativePath: nextRelativePath,
        ...(normalizedTags !== undefined ? { tags: normalizedTags } : {}),
        ...(dto.isFavorite !== undefined ? { isFavorite: dto.isFavorite } : {}),
      },
    });

    return this.toFileDto(updated);
  }

  async copyFile(
    user: AuthenticatedUser,
    fileId: string,
    dto: CopyFileDto,
  ): Promise<FileItemDto> {
    const source = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
      },
    });

    if (!source) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: source.storagePoolId,
      requireWritable: true,
    });

    await this.storageEngine.assertQuotaAvailable(user.sub, source.sizeBytes);

    let targetFolder: Folder | null = null;
    const targetFolderId =
      dto.targetFolderId !== undefined ? dto.targetFolderId : source.folderId;

    if (targetFolderId) {
      targetFolder = await this.prisma.folder.findFirst({
        where: {
          id: targetFolderId,
          ownerId: user.sub,
          isTrashed: false,
          storagePoolId: source.storagePoolId,
        },
      });
      if (!targetFolder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
    }

    const desiredName = dto.name
      ? this.storageEngine.sanitizeSegment(dto.name)
      : source.name;

    this.storageEngine.assertDemoFileNameAllowed(user.role, desiredName);

    const uniqueName = await this.findUniqueFileName(
      user.sub,
      source.storagePoolId,
      targetFolder ? targetFolder.relativePath : null,
      desiredName,
    );

    const targetRelPath = targetFolder
      ? `${targetFolder.relativePath}/${uniqueName}`
      : uniqueName;

    const srcDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      source.relativePath,
    );
    const destDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      targetRelPath,
    );

    if (!(await this.storageEngine.pathExists(srcDiskPath))) {
      throw new NotFoundException({
        code: 'FILE_MISSING_ON_DISK',
        messageKey: 'errors.fileNotFound',
      });
    }

    await this.storageEngine.copyFileSafely(
      pool.rootPath,
      srcDiskPath,
      destDiskPath,
    );

    try {
      await this.storageEngine.adjustUsedBytes(user.sub, source.sizeBytes);
    } catch (error) {
      await this.storageEngine
        .removePathSafely(pool.rootPath, destDiskPath)
        .catch(() => undefined);
      throw error;
    }

    const copied = await this.prisma.fileItem.create({
      data: {
        ownerId: user.sub,
        storagePoolId: source.storagePoolId,
        folderId: targetFolder ? targetFolder.id : null,
        name: uniqueName,
        relativePath: targetRelPath,
        mimeType: source.mimeType,
        sizeBytes: source.sizeBytes,
        sha256Hash: source.sha256Hash,
        tags: source.tags,
      },
    });

    return this.toFileDto(copied);
  }

  async trashFile(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<{ trashed: boolean; id: string }> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
      },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: true,
    });

    const srcPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      file.relativePath,
    );
    const trashPath = this.storageEngine.getTrashItemPath(
      pool.rootPath,
      user.sub,
      file.id,
    );

    if (await this.storageEngine.pathExists(srcPath)) {
      await this.storageEngine.movePathSafely(pool.rootPath, srcPath, trashPath);
    }

    await this.prisma.fileItem.update({
      where: { id: file.id },
      data: {
        isTrashed: true,
        trashedAt: new Date(),
        relativePath: `.trash/${file.id}/${file.relativePath}`,
      },
    });

    return { trashed: true, id: file.id };
  }

  async createZip(
    user: AuthenticatedUser,
    dto: ZipCreateDto,
  ): Promise<FileItemDto> {
    const fileIds = dto.fileIds ?? [];
    const folderIds = dto.folderIds ?? [];

    if (fileIds.length === 0 && folderIds.length === 0) {
      throw new BadRequestException({
        code: 'NO_ITEMS_SELECTED',
        messageKey: 'errors.noItemsSelected',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      requireWritable: true,
    });

    let targetFolder: Folder | null = null;
    if (dto.targetFolderId) {
      targetFolder = await this.prisma.folder.findFirst({
        where: {
          id: dto.targetFolderId,
          ownerId: user.sub,
          isTrashed: false,
          storagePoolId: pool.poolId,
        },
      });
      if (!targetFolder) {
        throw new NotFoundException({
          code: 'FOLDER_NOT_FOUND',
          messageKey: 'errors.folderNotFound',
        });
      }
    }

    const [selectedFiles, selectedFolders] = await Promise.all([
      fileIds.length > 0
        ? this.prisma.fileItem.findMany({
            where: {
              id: { in: fileIds },
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              isTrashed: false,
              isVaultItem: false,
            },
          })
        : Promise.resolve<FileItem[]>([]),
      folderIds.length > 0
        ? this.prisma.folder.findMany({
            where: {
              id: { in: folderIds },
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              isTrashed: false,
            },
          })
        : Promise.resolve<Folder[]>([]),
    ]);

    if (selectedFiles.length === 0 && selectedFolders.length === 0) {
      throw new NotFoundException({
        code: 'NO_ITEMS_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    let estimatedBytes = selectedFiles.reduce(
      (sum, f) => sum + f.sizeBytes,
      0n,
    );

    const folderEntries: Array<{ folder: Folder; files: FileItem[] }> = [];
    for (const folder of selectedFolders) {
      const descendants = await this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          storagePoolId: pool.poolId,
          isTrashed: false,
          isVaultItem: false,
          relativePath: { startsWith: `${folder.relativePath}/` },
        },
      });
      estimatedBytes += descendants.reduce((sum, f) => sum + f.sizeBytes, 0n);
      folderEntries.push({ folder, files: descendants });
    }

    await this.storageEngine.assertQuotaAvailable(user.sub, estimatedBytes);

    const rawArchiveName = dto.archiveName?.trim()
      ? this.storageEngine.sanitizeSegment(dto.archiveName.trim())
      : `archive-${Date.now()}.zip`;
    const normalizedArchiveName = rawArchiveName.toLowerCase().endsWith('.zip')
      ? rawArchiveName
      : `${rawArchiveName}.zip`;

    const uniqueArchiveName = await this.findUniqueFileName(
      user.sub,
      pool.poolId,
      targetFolder ? targetFolder.relativePath : null,
      normalizedArchiveName,
    );

    const archiveRelPath = targetFolder
      ? `${targetFolder.relativePath}/${uniqueArchiveName}`
      : uniqueArchiveName;

    const archiveDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      archiveRelPath,
    );

    await this.storageEngine.ensureDirectory(
      pool.rootPath,
      path.dirname(archiveDiskPath),
    );
    await this.storageEngine.assertNoSymlinkEscape(
      pool.rootPath,
      archiveDiskPath,
    );

    try {
      await this.writeZipArchive(
        pool.rootPath,
        user.username,
        archiveDiskPath,
        selectedFiles,
        folderEntries,
      );

      const stat = await fsp.stat(archiveDiskPath);
      const zipSize = BigInt(stat.size);
      await this.storageEngine.adjustUsedBytes(user.sub, zipSize);

      const sha256Hash =
        await this.storageEngine.computeFileSha256(archiveDiskPath);

      const created = await this.prisma.fileItem.create({
        data: {
          ownerId: user.sub,
          storagePoolId: pool.poolId,
          folderId: targetFolder ? targetFolder.id : null,
          name: uniqueArchiveName,
          relativePath: archiveRelPath,
          mimeType: 'application/zip',
          sizeBytes: zipSize,
          sha256Hash,
        },
      });

      return this.toFileDto(created);
    } catch (error) {
      await this.storageEngine
        .removePathSafely(pool.rootPath, archiveDiskPath)
        .catch(() => undefined);
      throw error;
    }
  }

  async unzipFile(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<{ extractedFolder: FolderItemDto; extractedCount: number }> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
      },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    if (
      !file.name.toLowerCase().endsWith('.zip') &&
      file.mimeType !== 'application/zip' &&
      file.mimeType !== 'application/x-zip-compressed'
    ) {
      throw new BadRequestException({
        code: 'NOT_A_ZIP_ARCHIVE',
        messageKey: 'errors.notAZipArchive',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: true,
    });

    const zipDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      file.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, zipDiskPath);

    if (!(await this.storageEngine.pathExists(zipDiskPath))) {
      throw new NotFoundException({
        code: 'FILE_MISSING_ON_DISK',
        messageKey: 'errors.fileNotFound',
      });
    }

    interface ValidatedZipEntry {
      readonly normalizedPath: string;
      readonly isDirectory: boolean;
      readonly data: Buffer;
    }

    // Stream-based ZIP extraction using yauzl: enforces entry count, Zip-Slip,
    // actual decompressed byte limits, and compression ratio on real streamed bytes
    // (defends against forged ZIP headers that bypass header-only checks).
    const rawStreamedEntries = await this.readZipEntriesSafely(zipDiskPath);

    let totalDeclared = 0n;
    for (const entry of rawStreamedEntries) {
      if (!entry.isDirectory) {
        totalDeclared += BigInt(entry.data.length);
      }
    }
    await this.storageEngine.assertQuotaAvailable(user.sub, totalDeclared);

    const validatedEntries: ValidatedZipEntry[] = [];
    let totalUncompressed = 0n;

    for (const { normalizedPath, isDirectory, data: rawData } of rawStreamedEntries) {
      if (isDirectory) {
        validatedEntries.push({
          normalizedPath,
          isDirectory: true,
          data: Buffer.alloc(0),
        });
        continue;
      }

      const entryFileName = normalizedPath.split('/').pop() ?? normalizedPath;
      this.storageEngine.validateUploadSafety(
        user.role,
        entryFileName,
        rawData,
      );
      const data = await this.storageEngine.sanitizeDemoImageIfApplicable(
        user.role,
        entryFileName,
        rawData,
      );

      totalUncompressed += BigInt(data.length);
      if (totalUncompressed > MAX_UNZIP_TOTAL_BYTES) {
        throw new BadRequestException({
          code: 'ZIP_BOMB_BLOCKED',
          messageKey: 'errors.quotaExceeded',
        });
      }

      await this.storageEngine.scanWithClamAvIfConfigured(
        user.role,
        data,
        entryFileName,
      );

      validatedEntries.push({
        normalizedPath,
        isDirectory: false,
        data,
      });
    }

    await this.storageEngine.assertQuotaAvailable(user.sub, totalUncompressed);

    let parentFolder: Folder | null = null;
    if (file.folderId) {
      parentFolder = await this.prisma.folder.findFirst({
        where: {
          id: file.folderId,
          ownerId: user.sub,
          isTrashed: false,
        },
      });
    }

    const baseExtractName = this.storageEngine.sanitizeSegment(
      file.name.replace(/\.zip$/i, '') || 'extracted',
    );
    const uniqueExtractFolderName = await this.findUniqueFolderName(
      user.sub,
      pool.poolId,
      parentFolder ? parentFolder.relativePath : null,
      baseExtractName,
    );

    const extractRootFolder = await this.ensureFolderChain(
      user,
      pool.poolId,
      pool.rootPath,
      parentFolder,
      [uniqueExtractFolderName],
    );

    let extractedCount = 0;
    let totalWrittenBytes = 0n;

    for (const item of validatedEntries) {
      const segments = item.normalizedPath.split('/');
      if (item.isDirectory) {
        await this.ensureFolderChain(
          user,
          pool.poolId,
          pool.rootPath,
          extractRootFolder,
          segments,
        );
        continue;
      }

      const fileName = segments[segments.length - 1];
      const subDirSegments = segments.slice(0, -1);
      const targetFolder =
        subDirSegments.length > 0
          ? await this.ensureFolderChain(
              user,
              pool.poolId,
              pool.rootPath,
              extractRootFolder,
              subDirSegments,
            )
          : extractRootFolder;

      const relativePath = `${targetFolder.relativePath}/${fileName}`;
      const destDiskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        user.username,
        relativePath,
      );

      await this.storageEngine.writeFileSafely(
        pool.rootPath,
        destDiskPath,
        item.data,
      );

      const fileSize = BigInt(item.data.length);
      const sha256Hash = this.storageEngine.computeSha256(item.data);
      const mimeType = this.resolveMimeType(fileName, undefined);

      await this.prisma.fileItem.upsert({
        where: {
          ownerId_storagePoolId_relativePath: {
            ownerId: user.sub,
            storagePoolId: pool.poolId,
            relativePath,
          },
        },
        create: {
          ownerId: user.sub,
          storagePoolId: pool.poolId,
          folderId: targetFolder.id,
          name: fileName,
          relativePath,
          mimeType,
          sizeBytes: fileSize,
          sha256Hash,
        },
        update: {
          mimeType,
          sizeBytes: fileSize,
          sha256Hash,
          isTrashed: false,
          trashedAt: null,
        },
      });

      totalWrittenBytes += fileSize;
      extractedCount += 1;
    }

    await this.storageEngine.adjustUsedBytes(user.sub, totalWrittenBytes);

    return {
      extractedFolder: this.toFolderDto(extractRootFolder),
      extractedCount,
    };
  }

  private async ensureFolderChain(
    user: AuthenticatedUser,
    storagePoolId: string,
    poolRoot: string,
    startFolder: Folder | null,
    segments: string[],
  ): Promise<Folder> {
    let current = startFolder;

    for (const rawSegment of segments) {
      const segment = this.storageEngine.sanitizeSegment(rawSegment);
      const relPath = current ? `${current.relativePath}/${segment}` : segment;

      let existing = await this.prisma.folder.findUnique({
        where: {
          ownerId_storagePoolId_relativePath: {
            ownerId: user.sub,
            storagePoolId,
            relativePath: relPath,
          },
        },
      });

      const diskPath = this.storageEngine.getUserItemPath(
        poolRoot,
        user.username,
        relPath,
      );
      await this.storageEngine.ensureDirectory(poolRoot, diskPath);

      if (!existing) {
        existing = await this.prisma.folder.create({
          data: {
            ownerId: user.sub,
            storagePoolId,
            parentId: current ? current.id : null,
            name: segment,
            relativePath: relPath,
          },
        });
      }

      current = existing;
    }

    if (!current) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidPath',
      });
    }

    return current;
  }

  private parseRelativePaths(
    raw?: string | string[],
  ): Array<string | undefined> {
    if (!raw) {
      return [];
    }
    if (Array.isArray(raw)) {
      return raw.map((item) => item.trim() || undefined);
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return [];
    }
    if (trimmed.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item) =>
            typeof item === 'string' && item.trim() ? item.trim() : undefined,
          );
        }
      } catch {
        // Treat as single relative path string
      }
    }
    return [trimmed];
  }

  private resolveMimeType(fileName: string, provided?: string): string {
    const ext = path.extname(fileName).toLowerCase();
    if (provided && provided !== 'application/octet-stream') {
      return provided;
    }
    return EXTENSION_MIME_MAP[ext] ?? provided ?? 'application/octet-stream';
  }

  private isSafeInlineMime(mimeType: string, fileName: string): boolean {
    const normalized = mimeType.toLowerCase().split(';')[0].trim();
    const ext = path.extname(fileName).toLowerCase();
    if (
      ext === '.html' ||
      ext === '.htm' ||
      ext === '.svg' ||
      ext === '.js' ||
      ext === '.mjs' ||
      ext === '.xml' ||
      ext === '.xhtml'
    ) {
      return false;
    }
    return SAFE_INLINE_MIME_TYPES.has(normalized);
  }

  private buildContentDisposition(
    type: 'inline' | 'attachment',
    fileName: string,
  ): string {
    const asciiFallback = fileName
      .replace(/[\r\n"\\]/g, '_')
      .replace(/[^\x20-\x7e]/g, '_');
    const encodedUtf8 = encodeURIComponent(fileName).replace(
      /['()]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    return `${type}; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
  }

  private async findUniqueFileName(
    ownerId: string,
    storagePoolId: string,
    parentRelativePath: string | null,
    desiredName: string,
  ): Promise<string> {
    const ext = path.extname(desiredName);
    const base = ext ? desiredName.slice(0, -ext.length) : desiredName;

    let candidate = desiredName;
    for (let attempt = 1; attempt <= 500; attempt += 1) {
      const relPath = parentRelativePath
        ? `${parentRelativePath}/${candidate}`
        : candidate;
      const existing = await this.prisma.fileItem.findUnique({
        where: {
          ownerId_storagePoolId_relativePath: {
            ownerId,
            storagePoolId,
            relativePath: relPath,
          },
        },
        select: { id: true },
      });
      if (!existing) {
        return candidate;
      }
      candidate =
        attempt === 1 ? `${base} (copy)${ext}` : `${base} (copy ${attempt})${ext}`;
    }

    return `${base}-${Date.now()}${ext}`;
  }

  private async findUniqueFolderName(
    ownerId: string,
    storagePoolId: string,
    parentRelativePath: string | null,
    desiredName: string,
  ): Promise<string> {
    let candidate = desiredName;
    for (let attempt = 1; attempt <= 500; attempt += 1) {
      const relPath = parentRelativePath
        ? `${parentRelativePath}/${candidate}`
        : candidate;
      const existing = await this.prisma.folder.findUnique({
        where: {
          ownerId_storagePoolId_relativePath: {
            ownerId,
            storagePoolId,
            relativePath: relPath,
          },
        },
        select: { id: true },
      });
      if (!existing) {
        return candidate;
      }
      candidate = `${desiredName} (${attempt + 1})`;
    }

    return `${desiredName}-${Date.now()}`;
  }

  private async writeZipArchive(
    poolRoot: string,
    username: string,
    archiveDiskPath: string,
    selectedFiles: FileItem[],
    folderEntries: Array<{ folder: Folder; files: FileItem[] }>,
  ): Promise<void> {
    const entriesToAdd: Array<{ diskPath: string; archiveName: string }> = [];

    for (const file of selectedFiles) {
      const diskPath = this.storageEngine.getUserItemPath(
        poolRoot,
        username,
        file.relativePath,
      );
      await this.storageEngine.assertNoSymlinkEscape(poolRoot, diskPath);
      if (await this.storageEngine.pathExists(diskPath)) {
        entriesToAdd.push({ diskPath, archiveName: file.name });
      }
    }

    for (const { folder, files } of folderEntries) {
      const prefix = `${folder.relativePath}/`;
      for (const file of files) {
        const diskPath = this.storageEngine.getUserItemPath(
          poolRoot,
          username,
          file.relativePath,
        );
        await this.storageEngine.assertNoSymlinkEscape(poolRoot, diskPath);
        if (await this.storageEngine.pathExists(diskPath)) {
          const innerRel = file.relativePath.slice(prefix.length);
          entriesToAdd.push({
            diskPath,
            archiveName: `${folder.name}/${innerRel}`,
          });
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      const output = fs.createWriteStream(archiveDiskPath);
      const archive = archiver('zip', { zlib: { level: 6 } });

      output.on('close', () => resolve());
      output.on('error', (err) => reject(err));
      archive.on('error', (err) => reject(err));

      archive.pipe(output);

      for (const entry of entriesToAdd) {
        archive.file(entry.diskPath, { name: entry.archiveName });
      }

      if (entriesToAdd.length === 0) {
        for (const { folder } of folderEntries) {
          archive.append('', { name: `${folder.name}/` });
        }
      }

      void archive.finalize();
    });
  }

  /**
   * Streams ZIP entries via `yauzl` and enforces entry count, Zip-Slip,
   * actual decompressed byte totals, and compression ratio on real streamed bytes.
   */
  private readZipEntriesSafely(zipDiskPath: string): Promise<
    Array<{
      readonly normalizedPath: string;
      readonly isDirectory: boolean;
      readonly data: Buffer;
    }>
  > {
    return new Promise((resolve, reject) => {
      yauzl.open(
        zipDiskPath,
        { lazyEntries: true, autoClose: true },
        (openErr, zipfile) => {
          if (openErr || !zipfile) {
            reject(
              new BadRequestException({
                code: 'INVALID_ZIP_ARCHIVE',
                messageKey: 'errors.invalidInput',
              }),
            );
            return;
          }

          const results: Array<{
            readonly normalizedPath: string;
            readonly isDirectory: boolean;
            readonly data: Buffer;
          }> = [];
          let entryCount = 0;
          let cumulativeBytes = 0n;
          let settled = false;

          const fail = (err: Error): void => {
            if (settled) return;
            settled = true;
            try {
              zipfile.close();
            } catch {
              // ignore
            }
            reject(err);
          };

          zipfile.on('error', () => {
            fail(
              new BadRequestException({
                code: 'INVALID_ZIP_ARCHIVE',
                messageKey: 'errors.invalidInput',
              }),
            );
          });

          zipfile.on('end', () => {
            if (!settled) {
              settled = true;
              resolve(results);
            }
          });

          zipfile.on('entry', (entry: yauzl.Entry) => {
            if (settled) return;
            entryCount += 1;
            if (entryCount > MAX_UNZIP_ENTRIES) {
              fail(
                new BadRequestException({
                  code: 'ZIP_TOO_MANY_ENTRIES',
                  messageKey: 'errors.zipTooManyEntries',
                }),
              );
              return;
            }

            const rawEntryName = entry.fileName.replace(/\\/g, '/');
            if (
              rawEntryName.includes('\0') ||
              rawEntryName.startsWith('/') ||
              /^[a-zA-Z]:/.test(rawEntryName) ||
              rawEntryName.split('/').includes('..')
            ) {
              fail(
                new ForbiddenException({
                  code: 'ZIP_SLIP_BLOCKED',
                  messageKey: 'errors.pathTraversalBlocked',
                }),
              );
              return;
            }

            const isDirectory = rawEntryName.endsWith('/');
            const trimmed = rawEntryName.replace(/^\/+|\/+$/g, '');
            if (!trimmed) {
              zipfile.readEntry();
              return;
            }

            let normalizedPath: string;
            try {
              normalizedPath = this.storageEngine.normalizeRelativePath(trimmed);
            } catch (err) {
              fail(
                err instanceof Error
                  ? err
                  : new ForbiddenException({
                      code: 'ZIP_SLIP_BLOCKED',
                      messageKey: 'errors.pathTraversalBlocked',
                    }),
              );
              return;
            }

            if (isDirectory) {
              results.push({
                normalizedPath,
                isDirectory: true,
                data: Buffer.alloc(0),
              });
              zipfile.readEntry();
              return;
            }

            const compressedSize = BigInt(Math.max(0, entry.compressedSize));
            zipfile.openReadStream(entry, (streamErr, readStream) => {
              if (streamErr || !readStream) {
                fail(
                  new BadRequestException({
                    code: 'INVALID_ZIP_ARCHIVE',
                    messageKey: 'errors.invalidInput',
                  }),
                );
                return;
              }

              const chunks: Buffer[] = [];
              let entryBytes = 0n;

              readStream.on('data', (chunk: Buffer) => {
                if (settled) {
                  readStream.destroy();
                  return;
                }
                const chunkLen = BigInt(chunk.length);
                entryBytes += chunkLen;
                cumulativeBytes += chunkLen;

                if (
                  entryBytes > MAX_UNZIP_TOTAL_BYTES ||
                  cumulativeBytes > MAX_UNZIP_TOTAL_BYTES ||
                  (compressedSize > 0n &&
                    entryBytes > ZIP_RATIO_CHECK_MIN_BYTES &&
                    entryBytes / compressedSize > MAX_UNZIP_COMPRESSION_RATIO)
                ) {
                  readStream.destroy();
                  fail(
                    new BadRequestException({
                      code: 'ZIP_BOMB_BLOCKED',
                      messageKey: 'errors.quotaExceeded',
                    }),
                  );
                  return;
                }

                chunks.push(chunk);
              });

              readStream.on('error', () => {
                fail(
                  new BadRequestException({
                    code: 'INVALID_ZIP_ARCHIVE',
                    messageKey: 'errors.invalidInput',
                  }),
                );
              });

              readStream.on('end', () => {
                if (settled) return;
                results.push({
                  normalizedPath,
                  isDirectory: false,
                  data: Buffer.concat(chunks),
                });
                zipfile.readEntry();
              });
            });
          });

          zipfile.readEntry();
        },
      );
    });
  }
}
