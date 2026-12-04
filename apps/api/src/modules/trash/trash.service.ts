import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  FileItemDto,
  FolderItemDto,
  TrashListingResponse,
} from '@fmkal/shared';
import type { FileItem, Folder } from '@prisma/client';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { StorageEngineService } from '../storage/storage-engine.service';

export type TrashItemType = 'file' | 'folder';

@Injectable()
export class TrashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  async listTrash(user: AuthenticatedUser): Promise<TrashListingResponse> {
    const [folders, files] = await Promise.all([
      this.prisma.folder.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: true,
          OR: [{ parentId: null }, { parent: { isTrashed: false } }],
        },
        orderBy: { trashedAt: 'desc' },
      }),
      this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: true,
          isVaultItem: false,
          OR: [{ folderId: null }, { folder: { isTrashed: false } }],
        },
        orderBy: { trashedAt: 'desc' },
      }),
    ]);

    return {
      folders: folders.map((f) => this.toFolderDto(f)),
      files: files.map((f) => this.toFileDto(f)),
    };
  }

  async restoreItem(
    user: AuthenticatedUser,
    type: TrashItemType,
    id: string,
  ): Promise<{ restored: boolean; type: TrashItemType; id: string }> {
    if (type === 'file') {
      await this.restoreFile(user, id);
      return { restored: true, type: 'file', id };
    }
    if (type === 'folder') {
      await this.restoreFolder(user, id);
      return { restored: true, type: 'folder', id };
    }
    throw new BadRequestException({
      code: 'INVALID_TRASH_TYPE',
      messageKey: 'errors.invalidTrashType',
    });
  }

  async permanentlyDeleteItem(
    user: AuthenticatedUser,
    type: TrashItemType,
    id: string,
  ): Promise<{
    deleted: boolean;
    type: TrashItemType;
    id: string;
    reclaimedBytes: string;
  }> {
    if (type === 'file') {
      const reclaimed = await this.permanentlyDeleteFile(user, id);
      return {
        deleted: true,
        type: 'file',
        id,
        reclaimedBytes: reclaimed.toString(),
      };
    }
    if (type === 'folder') {
      const reclaimed = await this.permanentlyDeleteFolder(user, id);
      return {
        deleted: true,
        type: 'folder',
        id,
        reclaimedBytes: reclaimed.toString(),
      };
    }
    throw new BadRequestException({
      code: 'INVALID_TRASH_TYPE',
      messageKey: 'errors.invalidTrashType',
    });
  }

  async emptyTrash(user: AuthenticatedUser): Promise<{
    emptied: boolean;
    deletedFolders: number;
    deletedFiles: number;
    reclaimedBytes: string;
  }> {
    const [topFolders, topFiles] = await Promise.all([
      this.prisma.folder.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: true,
          OR: [{ parentId: null }, { parent: { isTrashed: false } }],
        },
        select: { id: true },
      }),
      this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: true,
          isVaultItem: false,
          OR: [{ folderId: null }, { folder: { isTrashed: false } }],
        },
        select: { id: true },
      }),
    ]);

    let totalReclaimed = 0n;
    let deletedFolders = 0;
    let deletedFiles = 0;

    for (const folder of topFolders) {
      totalReclaimed += await this.permanentlyDeleteFolder(user, folder.id);
      deletedFolders += 1;
    }

    for (const file of topFiles) {
      totalReclaimed += await this.permanentlyDeleteFile(user, file.id);
      deletedFiles += 1;
    }

    return {
      emptied: true,
      deletedFolders,
      deletedFiles,
      reclaimedBytes: totalReclaimed.toString(),
    };
  }

  private async restoreFile(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<void> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: true,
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

    let targetFolder: Folder | null = null;
    if (file.folderId) {
      targetFolder = await this.prisma.folder.findFirst({
        where: {
          id: file.folderId,
          ownerId: user.sub,
          isTrashed: false,
          storagePoolId: file.storagePoolId,
        },
      });
    }

    const restoredName = await this.findUniqueFileName(
      user.sub,
      file.storagePoolId,
      targetFolder ? targetFolder.relativePath : null,
      file.name,
    );

    const targetRelPath = targetFolder
      ? `${targetFolder.relativePath}/${restoredName}`
      : restoredName;

    const trashDiskPath = this.storageEngine.getTrashItemPath(
      pool.rootPath,
      user.sub,
      file.id,
    );
    const destDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      targetRelPath,
    );

    if (await this.storageEngine.pathExists(trashDiskPath)) {
      await this.storageEngine.movePathSafely(
        pool.rootPath,
        trashDiskPath,
        destDiskPath,
      );
    }

    await this.prisma.fileItem.update({
      where: { id: file.id },
      data: {
        isTrashed: false,
        trashedAt: null,
        folderId: targetFolder ? targetFolder.id : null,
        name: restoredName,
        relativePath: targetRelPath,
      },
    });
  }

  private async restoreFolder(
    user: AuthenticatedUser,
    folderId: string,
  ): Promise<void> {
    const folder = await this.prisma.folder.findFirst({
      where: {
        id: folderId,
        ownerId: user.sub,
        isTrashed: true,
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

    let targetParent: Folder | null = null;
    if (folder.parentId) {
      targetParent = await this.prisma.folder.findFirst({
        where: {
          id: folder.parentId,
          ownerId: user.sub,
          isTrashed: false,
          storagePoolId: folder.storagePoolId,
        },
      });
    }

    const restoredName = await this.findUniqueFolderName(
      user.sub,
      folder.storagePoolId,
      targetParent ? targetParent.relativePath : null,
      folder.name,
    );

    const targetRelPath = targetParent
      ? `${targetParent.relativePath}/${restoredName}`
      : restoredName;

    const trashDiskPath = this.storageEngine.getTrashItemPath(
      pool.rootPath,
      user.sub,
      folder.id,
    );
    const destDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      targetRelPath,
    );

    if (await this.storageEngine.pathExists(trashDiskPath)) {
      await this.storageEngine.movePathSafely(
        pool.rootPath,
        trashDiskPath,
        destDiskPath,
      );
    } else {
      await this.storageEngine.ensureDirectory(pool.rootPath, destDiskPath);
    }

    const oldPrefix = `${folder.relativePath}/`;
    const newPrefix = `${targetRelPath}/`;

    await this.prisma.$transaction(async (tx) => {
      await tx.folder.update({
        where: { id: folder.id },
        data: {
          isTrashed: false,
          trashedAt: null,
          parentId: targetParent ? targetParent.id : null,
          name: restoredName,
          relativePath: targetRelPath,
        },
      });

      const childFolders = await tx.folder.findMany({
        where: {
          ownerId: user.sub,
          storagePoolId: folder.storagePoolId,
          isTrashed: true,
          relativePath: { startsWith: oldPrefix },
        },
      });

      for (const child of childFolders) {
        const nextChildPath =
          newPrefix + child.relativePath.slice(oldPrefix.length);
        await tx.folder.update({
          where: { id: child.id },
          data: {
            isTrashed: false,
            trashedAt: null,
            relativePath: nextChildPath,
          },
        });
      }

      const childFiles = await tx.fileItem.findMany({
        where: {
          ownerId: user.sub,
          storagePoolId: folder.storagePoolId,
          isTrashed: true,
          relativePath: { startsWith: oldPrefix },
        },
      });

      for (const childFile of childFiles) {
        const nextFilePath =
          newPrefix + childFile.relativePath.slice(oldPrefix.length);
        await tx.fileItem.update({
          where: { id: childFile.id },
          data: {
            isTrashed: false,
            trashedAt: null,
            relativePath: nextFilePath,
          },
        });
      }
    });
  }

  private async permanentlyDeleteFile(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<bigint> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: true,
        isVaultItem: false,
      },
      include: {
        versions: {
          select: { id: true, sizeBytes: true },
        },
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

    const versionsBytes = file.versions.reduce(
      (sum, v) => sum + v.sizeBytes,
      0n,
    );
    const reclaimedBytes = file.sizeBytes + versionsBytes;

    const trashDiskPath = this.storageEngine.getTrashItemPath(
      pool.rootPath,
      user.sub,
      file.id,
    );
    const versionsDirPath = this.storageEngine.getVersionDirectoryPath(
      pool.rootPath,
      user.sub,
      file.id,
    );

    await this.storageEngine.removePathSafely(pool.rootPath, trashDiskPath);
    await this.storageEngine.removePathSafely(pool.rootPath, versionsDirPath);

    await this.prisma.fileItem.delete({
      where: { id: file.id },
    });

    if (reclaimedBytes > 0n) {
      await this.storageEngine.adjustUsedBytes(user.sub, -reclaimedBytes);
    }

    return reclaimedBytes;
  }

  private async permanentlyDeleteFolder(
    user: AuthenticatedUser,
    folderId: string,
  ): Promise<bigint> {
    const folder = await this.prisma.folder.findFirst({
      where: {
        id: folderId,
        ownerId: user.sub,
        isTrashed: true,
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

    const allFolderIds = await this.collectDescendantFolderIds(
      user.sub,
      folder.storagePoolId,
      folder.id,
      folder.relativePath,
    );

    const descendantFiles = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        storagePoolId: folder.storagePoolId,
        OR: [
          { relativePath: { startsWith: `${folder.relativePath}/` } },
          { folderId: { in: allFolderIds } },
        ],
      },
      include: {
        versions: {
          select: { id: true, sizeBytes: true },
        },
      },
    });

    let reclaimedBytes = 0n;
    for (const file of descendantFiles) {
      reclaimedBytes += file.sizeBytes;
      for (const version of file.versions) {
        reclaimedBytes += version.sizeBytes;
      }

      const fileTrashDiskPath = this.storageEngine.getTrashItemPath(
        pool.rootPath,
        user.sub,
        file.id,
      );
      await this.storageEngine.removePathSafely(
        pool.rootPath,
        fileTrashDiskPath,
      );

      const versionsDirPath = this.storageEngine.getVersionDirectoryPath(
        pool.rootPath,
        user.sub,
        file.id,
      );
      await this.storageEngine.removePathSafely(pool.rootPath, versionsDirPath);
    }

    const trashDiskPath = this.storageEngine.getTrashItemPath(
      pool.rootPath,
      user.sub,
      folder.id,
    );
    await this.storageEngine.removePathSafely(pool.rootPath, trashDiskPath);

    await this.prisma.folder.delete({
      where: { id: folder.id },
    });

    if (reclaimedBytes > 0n) {
      await this.storageEngine.adjustUsedBytes(user.sub, -reclaimedBytes);
    }

    return reclaimedBytes;
  }

  private async collectDescendantFolderIds(
    ownerId: string,
    storagePoolId: string,
    rootFolderId: string,
    rootRelativePath: string,
  ): Promise<string[]> {
    const collected = new Set<string>([rootFolderId]);

    const byPath = await this.prisma.folder.findMany({
      where: {
        ownerId,
        storagePoolId,
        relativePath: { startsWith: `${rootRelativePath}/` },
      },
      select: { id: true },
    });
    for (const row of byPath) {
      collected.add(row.id);
    }

    let frontier: string[] = Array.from(collected);
    while (frontier.length > 0) {
      const children = await this.prisma.folder.findMany({
        where: {
          ownerId,
          storagePoolId,
          parentId: { in: frontier },
        },
        select: { id: true },
      });

      const nextFrontier: string[] = [];
      for (const child of children) {
        if (!collected.has(child.id)) {
          collected.add(child.id);
          nextFrontier.push(child.id);
        }
      }
      frontier = nextFrontier;
    }

    return Array.from(collected);
  }

  private stripTrashPrefix(relativePath: string): string {
    const match = /^\.trash\/[^/]+\/(.+)$/.exec(relativePath);
    return match ? match[1] : relativePath;
  }

  private toFolderDto(folder: Folder): FolderItemDto {
    return {
      id: folder.id,
      parentId: folder.parentId,
      name: folder.name,
      relativePath: this.stripTrashPrefix(folder.relativePath),
      colorHex: folder.colorHex,
      icon: folder.icon,
      isFavorite: folder.isFavorite,
      isTrashed: folder.isTrashed,
      trashedAt: folder.trashedAt ? folder.trashedAt.toISOString() : null,
      createdAt: folder.createdAt.toISOString(),
      updatedAt: folder.updatedAt.toISOString(),
    };
  }

  private toFileDto(file: FileItem): FileItemDto {
    return {
      id: file.id,
      folderId: file.folderId,
      name: file.name,
      relativePath: this.stripTrashPrefix(file.relativePath),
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
        attempt === 1
          ? `${base} (restored)${ext}`
          : `${base} (restored ${attempt})${ext}`;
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
      candidate =
        attempt === 1
          ? `${desiredName} (restored)`
          : `${desiredName} (restored ${attempt})`;
    }

    return `${desiredName}-${Date.now()}`;
  }
}
