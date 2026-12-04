import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import {
  UserRole,
  type DuplicateGroupDto,
  type DuplicateScanResponse,
  type FileItemDto,
  type LocalScanResponse,
  type OcrIndexStatusResponse,
  type OcrSearchResultDto,
} from '@fmkal/shared';
import type { FileItem, Prisma } from '@prisma/client';
import { execFile } from 'child_process';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { promisify } from 'util';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import {
  StorageEngineService,
  type ResolvedStoragePool,
} from './storage-engine.service';

const execFileAsync = promisify(execFile);

const SKIPPED_SYSTEM_DIRS = new Set<string>([
  '.trash',
  '.versions',
  '.vault',
  '.thumbs',
  '.demo',
]);

const TEXT_OCR_EXTENSIONS = new Set<string>(['.txt', '.md', '.csv']);
const MAX_TEXT_OCR_BYTES = 512 * 1024; // 512 KB
const MAX_OCR_BATCH_SIZE = 25;
const MAX_SCAN_DEPTH = 32;

const EXTENSION_MIME_MAP: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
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
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.zip': 'application/zip',
  '.epub': 'application/epub+zip',
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx':
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

@Injectable()
export class SmartToolsService {
  private readonly logger = new Logger(SmartToolsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  async findDuplicates(
    user: AuthenticatedUser,
  ): Promise<DuplicateScanResponse> {
    const files = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        sha256Hash: { not: null },
      },
      orderBy: { createdAt: 'asc' },
    });

    const grouped = new Map<string, FileItem[]>();
    for (const file of files) {
      if (!file.sha256Hash) {
        continue;
      }
      const list = grouped.get(file.sha256Hash);
      if (list) {
        list.push(file);
      } else {
        grouped.set(file.sha256Hash, [file]);
      }
    }

    const groupsWithBigInt: Array<{
      dto: DuplicateGroupDto;
      wastedBytes: bigint;
    }> = [];
    let totalWastedBytes = 0n;
    let duplicateFileCount = 0;

    for (const [sha256Hash, groupFiles] of grouped.entries()) {
      if (groupFiles.length < 2) {
        continue;
      }

      const unitSize = groupFiles[0].sizeBytes;
      const redundantCount = groupFiles.length - 1;
      const wastedBytes = unitSize * BigInt(redundantCount);

      totalWastedBytes += wastedBytes;
      duplicateFileCount += redundantCount;

      groupsWithBigInt.push({
        wastedBytes,
        dto: {
          sha256Hash,
          sizeBytes: unitSize.toString(),
          wastedBytes: wastedBytes.toString(),
          files: groupFiles.map((f) => this.toFileDto(f)),
        },
      });
    }

    groupsWithBigInt.sort((a, b) => {
      if (a.wastedBytes === b.wastedBytes) return 0;
      return a.wastedBytes > b.wastedBytes ? -1 : 1;
    });

    return {
      groups: groupsWithBigInt.map((g) => g.dto),
      totalWastedBytes: totalWastedBytes.toString(),
      duplicateFileCount,
    };
  }

  async runLocalScan(user: AuthenticatedUser): Promise<LocalScanResponse> {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_FORBIDDEN',
        messageKey: 'errors.demoActionForbidden',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      requireWritable: true,
    });

    const userRoot = this.storageEngine.getUserRootPath(
      pool.rootPath,
      user.username,
    );

    if (!(await this.storageEngine.pathExists(userRoot))) {
      return {
        scannedFolders: 0,
        indexedFiles: 0,
        skippedFiles: 0,
      };
    }

    await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, userRoot);

    const counters = {
      scannedFolders: 0,
      indexedFiles: 0,
      skippedFiles: 0,
    };

    await this.scanDirectoryRecursive(
      user,
      pool,
      userRoot,
      null,
      null,
      0,
      counters,
    );

    return counters;
  }

  async getOcrStatus(
    user: AuthenticatedUser,
  ): Promise<OcrIndexStatusResponse> {
    const [indexedCount, pendingCount, tesseractAvailable] = await Promise.all([
      this.prisma.fileOcrIndex.count({
        where: {
          ownerId: user.sub,
          file: {
            isTrashed: false,
            isVaultItem: false,
          },
        },
      }),
      this.prisma.fileItem.count({
        where: this.buildOcrCandidateWhere(user.sub),
      }),
      this.isTesseractAvailable(),
    ]);

    return {
      indexedCount,
      pendingCount,
      tesseractAvailable,
    };
  }

  async runOcrIndexing(
    user: AuthenticatedUser,
  ): Promise<{ indexed: number }> {
    const candidates = await this.prisma.fileItem.findMany({
      where: this.buildOcrCandidateWhere(user.sub),
      orderBy: { createdAt: 'desc' },
      take: MAX_OCR_BATCH_SIZE,
    });

    if (candidates.length === 0) {
      return { indexed: 0 };
    }

    const tesseractAvailable = await this.isTesseractAvailable();
    const poolCache = new Map<string, ResolvedStoragePool>();
    let indexed = 0;

    for (const file of candidates) {
      const ext = path.extname(file.name).toLowerCase();
      const isTextFile = TEXT_OCR_EXTENSIONS.has(ext);
      const isImageFile =
        file.mimeType.toLowerCase().startsWith('image/') &&
        file.mimeType.toLowerCase() !== 'image/svg+xml';

      if (!isTextFile && (!isImageFile || !tesseractAvailable)) {
        continue;
      }

      try {
        let pool = poolCache.get(file.storagePoolId);
        if (!pool) {
          pool = await this.storageEngine.resolveStorageRoot(user.role, {
            storagePoolId: file.storagePoolId,
            requireWritable: false,
          });
          poolCache.set(file.storagePoolId, pool);
        }

        const diskPath = this.storageEngine.getUserItemPath(
          pool.rootPath,
          user.username,
          file.relativePath,
        );
        await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, diskPath);

        if (!(await this.storageEngine.pathExists(diskPath))) {
          continue;
        }

        let extractedText = '';
        let language = 'text';

        if (isTextFile) {
          extractedText = await this.readTextFileHead(diskPath);
          language = 'text';
        } else if (isImageFile && tesseractAvailable) {
          const { stdout } = await execFileAsync(
            'tesseract',
            [diskPath, 'stdout', '-l', 'tur+eng+kor'],
            {
              timeout: 20_000,
              maxBuffer: 4 * 1024 * 1024,
              windowsHide: true,
            },
          );
          extractedText = stdout.trim();
          language = 'tur+eng+kor';
        }

        await this.prisma.fileOcrIndex.upsert({
          where: { fileId: file.id },
          create: {
            fileId: file.id,
            ownerId: user.sub,
            extractedText,
            language,
          },
          update: {
            extractedText,
            language,
            indexedAt: new Date(),
          },
        });

        indexed += 1;
      } catch (error) {
        this.logger.warn(
          `OCR indexing skipped for file "${file.id}": ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }

    return { indexed };
  }

  async searchOcr(
    user: AuthenticatedUser,
    rawQuery?: string,
  ): Promise<OcrSearchResultDto[]> {
    const query = (rawQuery ?? '').trim();
    if (query.length < 2) {
      return [];
    }

    const matches = await this.prisma.fileOcrIndex.findMany({
      where: {
        ownerId: user.sub,
        extractedText: {
          contains: query,
          mode: 'insensitive',
        },
        file: {
          isTrashed: false,
          isVaultItem: false,
        },
      },
      include: {
        file: {
          select: {
            id: true,
            name: true,
            mimeType: true,
          },
        },
      },
      orderBy: { indexedAt: 'desc' },
      take: 30,
    });

    return matches.map((entry) => ({
      fileId: entry.file.id,
      fileName: entry.file.name,
      mimeType: entry.file.mimeType,
      snippet: this.buildSnippet(entry.extractedText, query),
      indexedAt: entry.indexedAt.toISOString(),
    }));
  }

  private async scanDirectoryRecursive(
    user: AuthenticatedUser,
    pool: ResolvedStoragePool,
    currentDiskDir: string,
    parentFolderId: string | null,
    parentRelativePath: string | null,
    depth: number,
    counters: {
      scannedFolders: number;
      indexedFiles: number;
      skippedFiles: number;
    },
  ): Promise<void> {
    if (depth > MAX_SCAN_DEPTH) {
      return;
    }

    let entries: Array<{
      name: string;
      isDirectory: () => boolean;
      isFile: () => boolean;
      isSymbolicLink: () => boolean;
    }>;

    try {
      entries = await fsp.readdir(currentDiskDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const name = entry.name;

      if (
        entry.isSymbolicLink() ||
        SKIPPED_SYSTEM_DIRS.has(name) ||
        name.startsWith('.fmkal-')
      ) {
        continue;
      }

      let sanitizedName: string;
      try {
        sanitizedName = this.storageEngine.sanitizeSegment(name);
      } catch {
        if (entry.isFile()) {
          counters.skippedFiles += 1;
        }
        continue;
      }

      const childRelPath = parentRelativePath
        ? `${parentRelativePath}/${sanitizedName}`
        : sanitizedName;

      let childDiskPath: string;
      try {
        childDiskPath = this.storageEngine.resolveSafePath(
          pool.rootPath,
          'users',
          this.storageEngine.sanitizeSegment(user.username),
          childRelPath,
        );
        await this.storageEngine.assertNoSymlinkEscape(
          pool.rootPath,
          childDiskPath,
        );
      } catch {
        if (entry.isFile()) {
          counters.skippedFiles += 1;
        }
        continue;
      }

      if (entry.isDirectory()) {
        counters.scannedFolders += 1;

        let folder = await this.prisma.folder.findUnique({
          where: {
            ownerId_storagePoolId_relativePath: {
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              relativePath: childRelPath,
            },
          },
          select: { id: true },
        });

        if (!folder) {
          folder = await this.prisma.folder.create({
            data: {
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              parentId: parentFolderId,
              name: sanitizedName,
              relativePath: childRelPath,
            },
            select: { id: true },
          });
        }

        await this.scanDirectoryRecursive(
          user,
          pool,
          childDiskPath,
          folder.id,
          childRelPath,
          depth + 1,
          counters,
        );
        continue;
      }

      if (entry.isFile()) {
        const existing = await this.prisma.fileItem.findUnique({
          where: {
            ownerId_storagePoolId_relativePath: {
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              relativePath: childRelPath,
            },
          },
          select: { id: true },
        });

        if (existing) {
          counters.skippedFiles += 1;
          continue;
        }

        let quotaAdjusted = false;
        let adjustedBytes = 0n;
        try {
          const stat = await fsp.stat(childDiskPath);
          const sizeBytes = BigInt(stat.size);

          await this.storageEngine.assertQuotaAvailable(user.sub, sizeBytes);
          const sha256Hash =
            await this.storageEngine.computeFileSha256(childDiskPath);
          const mimeType = this.resolveMimeType(sanitizedName);

          await this.storageEngine.adjustUsedBytes(user.sub, sizeBytes);
          quotaAdjusted = true;
          adjustedBytes = sizeBytes;

          await this.prisma.fileItem.create({
            data: {
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              folderId: parentFolderId,
              name: sanitizedName,
              relativePath: childRelPath,
              mimeType,
              sizeBytes,
              sha256Hash,
            },
          });

          counters.indexedFiles += 1;
        } catch {
          if (quotaAdjusted && adjustedBytes > 0n) {
            await this.storageEngine
              .adjustUsedBytes(user.sub, -adjustedBytes)
              .catch(() => undefined);
          }
          counters.skippedFiles += 1;
        }
      }
    }
  }

  private buildOcrCandidateWhere(ownerId: string): Prisma.FileItemWhereInput {
    const typeFilters: Prisma.FileItemWhereInput[] = [
      {
        AND: [
          { mimeType: { startsWith: 'image/' } },
          { NOT: { mimeType: 'image/svg+xml' } },
        ],
      },
      { name: { endsWith: '.txt', mode: 'insensitive' } },
      { name: { endsWith: '.md', mode: 'insensitive' } },
      { name: { endsWith: '.csv', mode: 'insensitive' } },
    ];

    return {
      ownerId,
      isTrashed: false,
      isVaultItem: false,
      ocrIndex: { is: null },
      OR: typeFilters,
    };
  }

  private async isTesseractAvailable(): Promise<boolean> {
    try {
      await execFileAsync('tesseract', ['--version'], {
        timeout: 5_000,
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  private async readTextFileHead(diskPath: string): Promise<string> {
    const handle = await fsp.open(diskPath, 'r');
    try {
      const buffer = Buffer.alloc(MAX_TEXT_OCR_BYTES);
      const { bytesRead } = await handle.read(
        buffer,
        0,
        MAX_TEXT_OCR_BYTES,
        0,
      );
      return buffer.subarray(0, bytesRead).toString('utf8').trim();
    } finally {
      await handle.close();
    }
  }

  private buildSnippet(text: string, query: string): string {
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return '';
    }

    const lowerText = normalized.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const matchIndex = lowerText.indexOf(lowerQuery);

    const targetLength = 160;
    if (matchIndex < 0) {
      return normalized.length <= targetLength
        ? normalized
        : `${normalized.slice(0, targetLength)}...`;
    }

    const half = Math.floor((targetLength - query.length) / 2);
    const start = Math.max(0, matchIndex - Math.max(20, half));
    const end = Math.min(normalized.length, start + targetLength);

    const prefix = start > 0 ? '...' : '';
    const suffix = end < normalized.length ? '...' : '';
    return `${prefix}${normalized.slice(start, end).trim()}${suffix}`;
  }

  private resolveMimeType(fileName: string): string {
    const ext = path.extname(fileName).toLowerCase();
    return EXTENSION_MIME_MAP[ext] ?? 'application/octet-stream';
  }

  private toFileDto(file: FileItem): FileItemDto {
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
}
