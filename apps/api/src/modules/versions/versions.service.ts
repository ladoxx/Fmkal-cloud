import { Injectable, NotFoundException } from '@nestjs/common';
import type { FileItemDto, FileVersionDto } from '@fmkal/shared';
import type { FileItem, FileVersion } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BillingService } from '../billing/billing.service';
import { StorageEngineService } from '../storage/storage-engine.service';

@Injectable()
export class VersionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
    private readonly billingService: BillingService,
  ) {}

  toVersionDto(version: FileVersion): FileVersionDto {
    return {
      id: version.id,
      fileId: version.fileId,
      versionNumber: version.versionNumber,
      sizeBytes: version.sizeBytes.toString(),
      sha256Hash: version.sha256Hash,
      createdAt: version.createdAt.toISOString(),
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

  async listVersions(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<FileVersionDto[]> {
    await this.billingService.assertFeature(
      user.sub,
      'fileVersionHistory',
      'billing.errors.versionHistoryRequired',
    );

    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isVaultItem: false,
      },
      select: { id: true },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const versions = await this.prisma.fileVersion.findMany({
      where: { fileId: file.id },
      orderBy: { versionNumber: 'desc' },
    });

    return versions.map((v) => this.toVersionDto(v));
  }

  async restoreVersion(
    user: AuthenticatedUser,
    versionId: string,
  ): Promise<FileItemDto> {
    await this.billingService.assertFeature(
      user.sub,
      'fileVersionHistory',
      'billing.errors.versionHistoryRequired',
    );

    const version = await this.prisma.fileVersion.findUnique({
      where: { id: versionId },
      include: { file: true },
    });

    if (
      !version ||
      version.file.ownerId !== user.sub ||
      version.file.isTrashed ||
      version.file.isVaultItem
    ) {
      throw new NotFoundException({
        code: 'VERSION_NOT_FOUND',
        messageKey: 'errors.versionNotFound',
      });
    }

    const file = version.file;
    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: true,
    });

    const selectedVersionDiskPath = this.storageEngine.resolveSafePath(
      pool.rootPath,
      version.storagePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(
      pool.rootPath,
      selectedVersionDiskPath,
    );

    if (!(await this.storageEngine.pathExists(selectedVersionDiskPath))) {
      throw new NotFoundException({
        code: 'VERSION_MISSING_ON_DISK',
        messageKey: 'errors.versionNotFound',
      });
    }

    // Archiving current file as a new version + restoring selected version increases disk usage by version.sizeBytes
    await this.storageEngine.assertQuotaAvailable(user.sub, version.sizeBytes);

    const latestVersion = await this.prisma.fileVersion.findFirst({
      where: { fileId: file.id },
      orderBy: { versionNumber: 'desc' },
      select: { versionNumber: true },
    });
    const nextVersionNumber = (latestVersion?.versionNumber ?? 0) + 1;

    const archivedCurrentRelPath = this.storageEngine.getVersionRelativePath(
      user.sub,
      file.id,
      nextVersionNumber,
    );
    const archivedCurrentDiskPath = this.storageEngine.getVersionAbsolutePath(
      pool.rootPath,
      user.sub,
      file.id,
      nextVersionNumber,
    );
    const currentFileDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      file.relativePath,
    );

    if (await this.storageEngine.pathExists(currentFileDiskPath)) {
      await this.storageEngine.copyFileSafely(
        pool.rootPath,
        currentFileDiskPath,
        archivedCurrentDiskPath,
      );
    }

    await this.storageEngine.copyFileSafely(
      pool.rootPath,
      selectedVersionDiskPath,
      currentFileDiskPath,
    );

    const updatedFile = await this.prisma.$transaction(async (tx) => {
      await tx.fileVersion.create({
        data: {
          fileId: file.id,
          versionNumber: nextVersionNumber,
          storagePath: archivedCurrentRelPath,
          sizeBytes: file.sizeBytes,
          sha256Hash: file.sha256Hash,
          createdById: user.sub,
        },
      });

      return tx.fileItem.update({
        where: { id: file.id },
        data: {
          sizeBytes: version.sizeBytes,
          sha256Hash: version.sha256Hash,
        },
      });
    });

    await this.storageEngine.adjustUsedBytes(user.sub, version.sizeBytes);

    return this.toFileDto(updatedFile);
  }
}
