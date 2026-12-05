import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  UserRole,
  type DocumentItemDto,
  type OfficeEditorConfigResponse,
  type RunSmartRulesResponse,
  type SmartFolderRuleDto,
  type SmartRuleMatchField,
  type SmartRuleMatchOperator,
} from '@fmkal/shared';
import type { FileItem, Folder, Prisma, SmartFolderRule } from '@prisma/client';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  CreateSmartFolderRuleDto,
  DocumentTypeFilter,
  ListDocumentsQueryDto,
  PdfSignDto,
  UpdateDocumentTagsDto,
  UpdateSmartFolderRuleDto,
} from './dto/documents.dto';

const PDF_EXTENSIONS = ['.pdf'] as const;
const OFFICE_EXTENSIONS = [
  '.docx',
  '.xlsx',
  '.pptx',
  '.doc',
  '.xls',
  '.ppt',
  '.odt',
  '.ods',
  '.odp',
] as const;
const OFFICE_EDITABLE_EXTENSIONS = new Set<string>([
  '.docx',
  '.xlsx',
  '.pptx',
  '.odt',
  '.ods',
  '.odp',
]);
const TEXT_EXTENSIONS = ['.txt', '.md', '.csv', '.rtf'] as const;
const ALL_DOCUMENT_EXTENSIONS = [
  ...PDF_EXTENSIONS,
  ...OFFICE_EXTENSIONS,
  ...TEXT_EXTENSIONS,
] as const;

const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const MAX_SIGNATURE_PNG_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_OFFICE_DOWNLOAD_BYTES = 100 * 1024 * 1024; // 100 MB
const OFFICE_TOKEN_TTL = '30m';
const OFFICE_FETCH_TIMEOUT_MS = 30_000;
const MAX_TAGS_PER_ITEM = 20;
const MAX_TAG_LENGTH = 40;

interface OfficeTokenPayload {
  purpose: 'office-file' | 'office-callback';
  fileId: string;
  ownerId: string;
  role: UserRole;
  username: string;
  sessionId?: string;
  documentKey?: string;
}

export interface OfficeFileStreamPayload {
  readonly stream: fs.ReadStream;
  readonly mimeType: string;
  readonly sizeBytes: string;
  readonly fileName: string;
}

type SmartRuleWithFolder = SmartFolderRule & {
  targetFolder: Pick<Folder, 'id' | 'name'> | null;
};

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  // ==========================================================================
  // 1. LIST & TAG DOCUMENTS
  // ==========================================================================

  async listDocuments(
    user: AuthenticatedUser,
    query: ListDocumentsQueryDto,
  ): Promise<DocumentItemDto[]> {
    const extensions = this.getExtensionsForFilter(query.type);
    const typeCondition: Prisma.FileItemWhereInput = {
      OR: extensions.map((ext) => ({
        name: { endsWith: ext, mode: 'insensitive' as const },
      })),
    };

    const andConditions: Prisma.FileItemWhereInput[] = [typeCondition];

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      andConditions.push({
        name: { contains: trimmedSearch, mode: 'insensitive' },
      });
    }

    const trimmedTag = query.tag?.trim();
    if (trimmedTag) {
      andConditions.push({
        tags: { has: trimmedTag },
      });
    }

    const files = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        AND: andConditions,
      },
      orderBy: { updatedAt: 'desc' },
    });

    return files.map((file) => this.toDocumentItemDto(file));
  }

  async updateDocumentTags(
    user: AuthenticatedUser,
    fileId: string,
    dto: UpdateDocumentTagsDto,
  ): Promise<DocumentItemDto> {
    const file = await this.findOwnedDocumentFile(user.sub, fileId);
    const cleanedTags = this.cleanTags(dto.tags);

    const updated = await this.prisma.fileItem.update({
      where: { id: file.id },
      data: { tags: cleanedTags },
    });

    return this.toDocumentItemDto(updated);
  }

  // ==========================================================================
  // 2. REAL PDF SIGNING (pdf-lib + VERSION ARCHIVE + QUOTA + AUDIT)
  // ==========================================================================

  async signPdf(
    user: AuthenticatedUser,
    fileId: string,
    dto: PdfSignDto,
  ): Promise<DocumentItemDto> {
    const file = await this.findOwnedDocumentFile(user.sub, fileId);
    const ext = path.extname(file.name).toLowerCase();
    if (ext !== '.pdf' && file.mimeType.toLowerCase() !== 'application/pdf') {
      throw new BadRequestException({
        code: 'NOT_A_PDF',
        messageKey: 'errors.notAPdf',
      });
    }

    const pngBuffer = this.decodeSignaturePng(dto.signatureDataUrl);

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: true,
    });

    const fileDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      user.username,
      file.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, fileDiskPath);

    if (!(await this.storageEngine.pathExists(fileDiskPath))) {
      throw new NotFoundException({
        code: 'FILE_MISSING_ON_DISK',
        messageKey: 'errors.fileNotFound',
      });
    }

    const existingPdfBytes = await fsp.readFile(fileDiskPath);

    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(existingPdfBytes);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_PDF',
        messageKey: 'errors.invalidPdf',
      });
    }

    const pages = pdfDoc.getPages();
    if (dto.pageNumber < 1 || dto.pageNumber > pages.length) {
      throw new BadRequestException({
        code: 'INVALID_PAGE_NUMBER',
        messageKey: 'errors.invalidPageNumber',
        details: { totalPages: pages.length },
      });
    }

    let pngImage;
    try {
      pngImage = await pdfDoc.embedPng(pngBuffer);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_SIGNATURE_PNG',
        messageKey: 'errors.invalidSignature',
      });
    }

    const page = pages[dto.pageNumber - 1];
    const { width: pageWidth, height: pageHeight } = page.getSize();

    const drawWidth = Math.max(10, (dto.widthPercent / 100) * pageWidth);
    const aspectRatio =
      pngImage.width > 0 ? pngImage.height / pngImage.width : 0.4;
    const drawHeight = Math.max(10, drawWidth * aspectRatio);

    const rawX = (dto.xPercent / 100) * pageWidth;
    const rawY = pageHeight - (dto.yPercent / 100) * pageHeight - drawHeight;

    const x = Math.max(0, Math.min(rawX, Math.max(0, pageWidth - drawWidth)));
    const y = Math.max(0, Math.min(rawY, Math.max(0, pageHeight - drawHeight)));

    page.drawImage(pngImage, {
      x,
      y,
      width: drawWidth,
      height: drawHeight,
    });

    const trimmedSigner = dto.signerName?.trim();
    if (trimmedSigner) {
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const utcStamp = `${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`;
      const caption = this.toWinAnsiSafeText(`${trimmedSigner} | ${utcStamp}`);
      page.drawText(caption, {
        x,
        y: Math.max(4, y - 12),
        size: 8,
        font,
        color: rgb(0.22, 0.22, 0.25),
      });
    }

    const signedBytes = Buffer.from(await pdfDoc.save());
    const newSizeBytes = BigInt(signedBytes.length);
    const newHash = this.storageEngine.computeSha256(signedBytes);
    const quotaDelta = newSizeBytes - file.sizeBytes;

    if (quotaDelta > 0n) {
      await this.storageEngine.assertQuotaAvailable(user.sub, quotaDelta);
    }

    const nextVersionNumber = await this.getNextVersionNumber(file.id);
    const versionRelPath = this.storageEngine.getVersionRelativePath(
      user.sub,
      file.id,
      nextVersionNumber,
    );
    const versionDiskPath = this.storageEngine.getVersionAbsolutePath(
      pool.rootPath,
      user.sub,
      file.id,
      nextVersionNumber,
    );

    // Archive existing PDF before overwriting
    await this.storageEngine.copyFileSafely(
      pool.rootPath,
      fileDiskPath,
      versionDiskPath,
    );

    // Write signed PDF atomically
    await this.storageEngine.writeFileSafely(
      pool.rootPath,
      fileDiskPath,
      signedBytes,
    );

    const updatedFile = await this.prisma.$transaction(async (tx) => {
      await tx.fileVersion.create({
        data: {
          fileId: file.id,
          versionNumber: nextVersionNumber,
          storagePath: versionRelPath,
          sizeBytes: file.sizeBytes,
          sha256Hash: file.sha256Hash,
          createdById: user.sub,
        },
      });

      const updated = await tx.fileItem.update({
        where: { id: file.id },
        data: {
          sizeBytes: newSizeBytes,
          sha256Hash: newHash,
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'PDF_SIGNED',
          targetType: 'FILE',
          targetId: file.id,
          metadata: {
            fileName: file.name,
            pageNumber: dto.pageNumber,
            signerName: trimmedSigner ?? null,
            archivedVersion: nextVersionNumber,
          },
        },
      });

      return updated;
    });

    if (quotaDelta !== 0n) {
      await this.storageEngine.adjustUsedBytes(user.sub, quotaDelta);
    }

    return this.toDocumentItemDto(updatedFile);
  }

  // ==========================================================================
  // 3. ONLYOFFICE / COLLABORA ONLINE INTEGRATION
  // ==========================================================================

  async getOfficeConfig(
    user: AuthenticatedUser,
    fileId: string,
    _fallbackApiBaseUrl?: string,
  ): Promise<OfficeEditorConfigResponse> {
    const file = await this.findOwnedDocumentFile(user.sub, fileId);
    const ext = path.extname(file.name).toLowerCase();

    if (!OFFICE_EDITABLE_EXTENSIONS.has(ext)) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_OFFICE_FORMAT',
        messageKey: 'errors.unsupportedOfficeFormat',
      });
    }

    const fileType = ext.slice(1);
    const documentKey = this.buildOfficeDocumentKey(file);

    const enabledFlag = (
      this.configService.get<string>('ONLYOFFICE_ENABLED') ?? ''
    )
      .trim()
      .toLowerCase();
    const onlyOfficeUrl = this.getNormalizedOnlyOfficeUrl();

    if (enabledFlag !== 'true' || !onlyOfficeUrl) {
      return {
        enabled: false,
        documentServerUrl: null,
        fileId: file.id,
        fileName: file.name,
        fileType,
        documentKey,
        documentUrl: '',
        callbackUrl: '',
        token: null,
      };
    }

    const [fileToken, callbackToken] = await Promise.all([
      this.jwtService.signAsync(
        {
          purpose: 'office-file',
          fileId: file.id,
          ownerId: user.sub,
          role: user.role,
          username: user.username,
          sessionId: user.sessionId,
          documentKey,
        } satisfies OfficeTokenPayload,
        { expiresIn: OFFICE_TOKEN_TTL },
      ),
      this.jwtService.signAsync(
        {
          purpose: 'office-callback',
          fileId: file.id,
          ownerId: user.sub,
          role: user.role,
          username: user.username,
          sessionId: user.sessionId,
          documentKey,
        } satisfies OfficeTokenPayload,
        { expiresIn: OFFICE_TOKEN_TTL },
      ),
    ]);

    const apiBaseUrl = this.resolveApiBaseUrl();
    const documentUrl = `${apiBaseUrl}/api/v1/documents/office-file/${encodeURIComponent(fileToken)}`;
    const callbackUrl = `${apiBaseUrl}/api/v1/documents/office-callback/${encodeURIComponent(callbackToken)}`;

    const onlyOfficeJwtSecret = this.configService
      .get<string>('ONLYOFFICE_JWT_SECRET')
      ?.trim();

    let officeConfigToken: string | null = null;
    if (onlyOfficeJwtSecret) {
      officeConfigToken = await this.jwtService.signAsync(
        {
          document: {
            fileType,
            key: documentKey,
            title: file.name,
            url: documentUrl,
          },
          editorConfig: {
            callbackUrl,
            mode: 'edit',
            user: {
              id: user.sub,
              name: user.username,
            },
          },
        },
        {
          secret: onlyOfficeJwtSecret,
          expiresIn: OFFICE_TOKEN_TTL,
        },
      );
    }

    return {
      enabled: true,
      documentServerUrl: onlyOfficeUrl,
      fileId: file.id,
      fileName: file.name,
      fileType,
      documentKey,
      documentUrl,
      callbackUrl,
      token: officeConfigToken,
    };
  }

  async getOfficeFileStream(token: string): Promise<OfficeFileStreamPayload> {
    const payload = await this.verifyOfficeToken(token, 'office-file');

    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: payload.fileId,
        ownerId: payload.ownerId,
        isTrashed: false,
        isVaultItem: false,
      },
      include: {
        owner: {
          select: {
            id: true,
            username: true,
            role: true,
            isActive: true,
          },
        },
      },
    });

    if (!file || !file.owner.isActive) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(
      file.owner.role as UserRole,
      {
        storagePoolId: file.storagePoolId,
        requireWritable: false,
      },
    );

    const fileDiskPath = this.storageEngine.getUserItemPath(
      pool.rootPath,
      file.owner.username,
      file.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, fileDiskPath);

    if (!(await this.storageEngine.pathExists(fileDiskPath))) {
      throw new NotFoundException({
        code: 'FILE_MISSING_ON_DISK',
        messageKey: 'errors.fileNotFound',
      });
    }

    const stat = await fsp.stat(fileDiskPath);
    if (!stat.isFile()) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    return {
      stream: fs.createReadStream(fileDiskPath),
      mimeType: file.mimeType || 'application/octet-stream',
      sizeBytes: stat.size.toString(),
      fileName: file.name,
    };
  }

  async handleOfficeCallback(
    token: string,
    authorizationHeader: string | undefined,
    body: Record<string, unknown>,
  ): Promise<{ error: number }> {
    const payload = await this.verifyOfficeToken(token, 'office-callback');

    const onlyOfficeJwtSecret = this.configService
      .get<string>('ONLYOFFICE_JWT_SECRET')
      ?.trim();
    const isProd =
      this.configService.get<string>('NODE_ENV')?.trim() === 'production';

    if (isProd && !onlyOfficeJwtSecret) {
      throw new ServiceUnavailableException({
        code: 'ONLYOFFICE_JWT_NOT_CONFIGURED',
        messageKey: 'errors.serviceUnavailable',
      });
    }

    let verifiedCallbackSource: Record<string, unknown> = body;
    if (onlyOfficeJwtSecret) {
      const incomingJwt = this.extractOnlyOfficeJwt(authorizationHeader, body);
      if (!incomingJwt) {
        throw new UnauthorizedException({
          code: 'ONLYOFFICE_JWT_REQUIRED',
          messageKey: 'auth.errors.invalidToken',
        });
      }

      try {
        const verifiedClaims = await this.jwtService.verifyAsync<
          Record<string, unknown>
        >(incomingJwt, {
          secret: onlyOfficeJwtSecret,
        });
        verifiedCallbackSource =
          verifiedClaims.payload &&
          typeof verifiedClaims.payload === 'object' &&
          !Array.isArray(verifiedClaims.payload)
            ? (verifiedClaims.payload as Record<string, unknown>)
            : verifiedClaims;
      } catch {
        throw new UnauthorizedException({
          code: 'ONLYOFFICE_JWT_INVALID',
          messageKey: 'auth.errors.invalidToken',
        });
      }
    }

    const callbackKey =
      typeof verifiedCallbackSource.key === 'string'
        ? verifiedCallbackSource.key.trim()
        : '';
    if (
      payload.documentKey &&
      callbackKey &&
      callbackKey !== payload.documentKey
    ) {
      throw new UnauthorizedException({
        code: 'ONLYOFFICE_KEY_MISMATCH',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    const status =
      typeof verifiedCallbackSource.status === 'number'
        ? verifiedCallbackSource.status
        : Number(verifiedCallbackSource.status);
    const downloadUrl =
      typeof verifiedCallbackSource.url === 'string'
        ? verifiedCallbackSource.url.trim()
        : '';

    if (status === 2 && downloadUrl) {
      const onlyOfficeUrl = this.getNormalizedOnlyOfficeUrl();
      if (!onlyOfficeUrl) {
        throw new ServiceUnavailableException({
          code: 'ONLYOFFICE_NOT_CONFIGURED',
          messageKey: 'errors.onlyOfficeNotConfigured',
        });
      }

      // Mandatory SSRF Protection: downloaded URL origin & host must strictly match ONLYOFFICE_URL
      this.assertOnlyOfficeDownloadOrigin(downloadUrl, onlyOfficeUrl);

      const file = await this.prisma.fileItem.findFirst({
        where: {
          id: payload.fileId,
          ownerId: payload.ownerId,
          isTrashed: false,
          isVaultItem: false,
        },
        include: {
          owner: {
            select: {
              id: true,
              username: true,
              role: true,
              isActive: true,
            },
          },
        },
      });

      if (!file || !file.owner.isActive) {
        throw new NotFoundException({
          code: 'FILE_NOT_FOUND',
          messageKey: 'errors.fileNotFound',
        });
      }

      const downloadedBuffer = await this.downloadOfficeDocumentSafely(
        downloadUrl,
        MAX_OFFICE_DOWNLOAD_BYTES,
      );

      // Security validation: Magic Bytes + ClamAV antivirus scan before persisting edited document
      this.storageEngine.validateUploadSafety(
        file.owner.role as UserRole,
        file.name,
        downloadedBuffer,
      );
      await this.storageEngine.scanWithClamAvIfConfigured(
        file.owner.role as UserRole,
        downloadedBuffer,
        file.name,
      );

      const pool = await this.storageEngine.resolveStorageRoot(
        file.owner.role as UserRole,
        {
          storagePoolId: file.storagePoolId,
          requireWritable: true,
        },
      );

      const fileDiskPath = this.storageEngine.getUserItemPath(
        pool.rootPath,
        file.owner.username,
        file.relativePath,
      );
      await this.storageEngine.assertNoSymlinkEscape(
        pool.rootPath,
        fileDiskPath,
      );

      const newSizeBytes = BigInt(downloadedBuffer.length);
      const newHash = this.storageEngine.computeSha256(downloadedBuffer);
      const quotaDelta = newSizeBytes - file.sizeBytes;

      if (quotaDelta > 0n) {
        await this.storageEngine.assertQuotaAvailable(file.ownerId, quotaDelta);
      }

      const nextVersionNumber = await this.getNextVersionNumber(file.id);
      const versionRelPath = this.storageEngine.getVersionRelativePath(
        file.ownerId,
        file.id,
        nextVersionNumber,
      );
      const versionDiskPath = this.storageEngine.getVersionAbsolutePath(
        pool.rootPath,
        file.ownerId,
        file.id,
        nextVersionNumber,
      );

      if (await this.storageEngine.pathExists(fileDiskPath)) {
        await this.storageEngine.copyFileSafely(
          pool.rootPath,
          fileDiskPath,
          versionDiskPath,
        );
      }

      await this.storageEngine.writeFileSafely(
        pool.rootPath,
        fileDiskPath,
        downloadedBuffer,
      );

      await this.prisma.$transaction(async (tx) => {
        await tx.fileVersion.create({
          data: {
            fileId: file.id,
            versionNumber: nextVersionNumber,
            storagePath: versionRelPath,
            sizeBytes: file.sizeBytes,
            sha256Hash: file.sha256Hash,
            createdById: file.ownerId,
          },
        });

        await tx.fileItem.update({
          where: { id: file.id },
          data: {
            sizeBytes: newSizeBytes,
            sha256Hash: newHash,
          },
        });

        await tx.auditLog.create({
          data: {
            actorId: file.ownerId,
            action: 'OFFICE_DOCUMENT_SAVED',
            targetType: 'FILE',
            targetId: file.id,
            metadata: {
              fileName: file.name,
              archivedVersion: nextVersionNumber,
              sizeBytes: newSizeBytes.toString(),
            },
          },
        });
      });

      if (quotaDelta !== 0n) {
        await this.storageEngine.adjustUsedBytes(file.ownerId, quotaDelta);
      }
    }

    return { error: 0 };
  }

  // ==========================================================================
  // 4. SMART FOLDER RULES
  // ==========================================================================

  async listRules(user: AuthenticatedUser): Promise<SmartFolderRuleDto[]> {
    const rules = await this.prisma.smartFolderRule.findMany({
      where: { ownerId: user.sub },
      include: {
        targetFolder: {
          select: { id: true, name: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return rules.map((rule) => this.toSmartFolderRuleDto(rule));
  }

  async createRule(
    user: AuthenticatedUser,
    dto: CreateSmartFolderRuleDto,
  ): Promise<SmartFolderRuleDto> {
    const targetFolderId = dto.targetFolderId ?? null;
    if (targetFolderId) {
      await this.assertOwnedActiveFolder(user.sub, targetFolderId);
    }

    const created = await this.prisma.smartFolderRule.create({
      data: {
        ownerId: user.sub,
        name: dto.name.trim(),
        matchField: dto.matchField,
        matchOperator: dto.matchOperator,
        matchValue: dto.matchValue.trim(),
        addTags: this.cleanTags(dto.addTags ?? []),
        targetFolderId,
        isActive: dto.isActive ?? true,
      },
      include: {
        targetFolder: {
          select: { id: true, name: true },
        },
      },
    });

    return this.toSmartFolderRuleDto(created);
  }

  async updateRule(
    user: AuthenticatedUser,
    ruleId: string,
    dto: UpdateSmartFolderRuleDto,
  ): Promise<SmartFolderRuleDto> {
    const existing = await this.prisma.smartFolderRule.findFirst({
      where: {
        id: ruleId,
        ownerId: user.sub,
      },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'SMART_RULE_NOT_FOUND',
        messageKey: 'errors.smartRuleNotFound',
      });
    }

    if (dto.targetFolderId !== undefined && dto.targetFolderId !== null) {
      await this.assertOwnedActiveFolder(user.sub, dto.targetFolderId);
    }

    const updated = await this.prisma.smartFolderRule.update({
      where: { id: existing.id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.matchField !== undefined ? { matchField: dto.matchField } : {}),
        ...(dto.matchOperator !== undefined
          ? { matchOperator: dto.matchOperator }
          : {}),
        ...(dto.matchValue !== undefined
          ? { matchValue: dto.matchValue.trim() }
          : {}),
        ...(dto.addTags !== undefined
          ? { addTags: this.cleanTags(dto.addTags) }
          : {}),
        ...(dto.targetFolderId !== undefined
          ? { targetFolderId: dto.targetFolderId }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
      include: {
        targetFolder: {
          select: { id: true, name: true },
        },
      },
    });

    return this.toSmartFolderRuleDto(updated);
  }

  async deleteRule(
    user: AuthenticatedUser,
    ruleId: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.prisma.smartFolderRule.findFirst({
      where: {
        id: ruleId,
        ownerId: user.sub,
      },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'SMART_RULE_NOT_FOUND',
        messageKey: 'errors.smartRuleNotFound',
      });
    }

    await this.prisma.smartFolderRule.delete({
      where: { id: existing.id },
    });

    return { deleted: true };
  }

  async runRules(user: AuthenticatedUser): Promise<RunSmartRulesResponse> {
    const activeRules = await this.prisma.smartFolderRule.findMany({
      where: {
        ownerId: user.sub,
        isActive: true,
      },
      include: {
        targetFolder: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    if (activeRules.length === 0) {
      return { matchedFiles: 0, taggedFiles: 0, movedFiles: 0 };
    }

    const files = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
      },
      orderBy: { createdAt: 'asc' },
    });

    let matchedFiles = 0;
    let taggedFiles = 0;
    let movedFiles = 0;

    for (const file of files) {
      const tagsToAdd = new Set<string>();
      let targetFolder: Folder | null = null;
      let fileMatched = false;

      for (const rule of activeRules) {
        if (!this.doesRuleMatchFile(rule, file)) {
          continue;
        }

        fileMatched = true;
        for (const tag of rule.addTags) {
          tagsToAdd.add(tag);
        }

        if (
          !targetFolder &&
          rule.targetFolder &&
          rule.targetFolder.ownerId === user.sub &&
          !rule.targetFolder.isTrashed &&
          rule.targetFolder.storagePoolId === file.storagePoolId &&
          rule.targetFolder.id !== file.folderId
        ) {
          targetFolder = rule.targetFolder;
        }
      }

      if (!fileMatched) {
        continue;
      }

      matchedFiles += 1;

      // Apply tag additions
      if (tagsToAdd.size > 0) {
        const mergedTags = this.cleanTags([...file.tags, ...tagsToAdd]);
        const hasNewTag = mergedTags.length !== file.tags.length;
        if (hasNewTag) {
          await this.prisma.fileItem.update({
            where: { id: file.id },
            data: { tags: mergedTags },
          });
          taggedFiles += 1;
        }
      }

      // Physically move file if targetFolder is set
      if (targetFolder) {
        const cleanFileName = this.storageEngine.sanitizeSegment(file.name);
        const newRelativePath = this.storageEngine.normalizeRelativePath(
          `${targetFolder.relativePath}/${cleanFileName}`,
        );

        const conflict = await this.prisma.fileItem.findFirst({
          where: {
            ownerId: user.sub,
            storagePoolId: file.storagePoolId,
            relativePath: newRelativePath,
            NOT: { id: file.id },
          },
          select: { id: true },
        });

        if (conflict) {
          this.logger.warn(
            `Smart rule skipped move for file "${file.id}": destination "${newRelativePath}" already exists.`,
          );
          continue;
        }

        const pool = await this.storageEngine.resolveStorageRoot(user.role, {
          storagePoolId: file.storagePoolId,
          requireWritable: true,
        });

        const srcDiskPath = this.storageEngine.getUserItemPath(
          pool.rootPath,
          user.username,
          file.relativePath,
        );
        const destDiskPath = this.storageEngine.getUserItemPath(
          pool.rootPath,
          user.username,
          newRelativePath,
        );

        await this.storageEngine.assertNoSymlinkEscape(
          pool.rootPath,
          srcDiskPath,
        );
        await this.storageEngine.assertNoSymlinkEscape(
          pool.rootPath,
          destDiskPath,
        );

        if (await this.storageEngine.pathExists(srcDiskPath)) {
          await this.storageEngine.movePathSafely(
            pool.rootPath,
            srcDiskPath,
            destDiskPath,
          );
        }

        await this.prisma.fileItem.update({
          where: { id: file.id },
          data: {
            folderId: targetFolder.id,
            relativePath: newRelativePath,
          },
        });

        movedFiles += 1;
      }
    }

    return { matchedFiles, taggedFiles, movedFiles };
  }

  // ==========================================================================
  // HELPERS
  // ==========================================================================

  private toDocumentItemDto(file: FileItem): DocumentItemDto {
    const extWithDot = path.extname(file.name).toLowerCase();
    const extension = extWithDot.startsWith('.')
      ? extWithDot.slice(1)
      : extWithDot;

    return {
      fileId: file.id,
      folderId: file.folderId,
      name: file.name,
      mimeType: file.mimeType,
      extension,
      sizeBytes: file.sizeBytes.toString(),
      tags: file.tags,
      isFavorite: file.isFavorite,
      canSignPdf:
        extWithDot === '.pdf' ||
        file.mimeType.toLowerCase() === 'application/pdf',
      canOpenOffice: OFFICE_EDITABLE_EXTENSIONS.has(extWithDot),
      createdAt: file.createdAt.toISOString(),
      updatedAt: file.updatedAt.toISOString(),
    };
  }

  private toSmartFolderRuleDto(rule: SmartRuleWithFolder): SmartFolderRuleDto {
    return {
      id: rule.id,
      name: rule.name,
      isActive: rule.isActive,
      matchField: rule.matchField as SmartRuleMatchField,
      matchOperator: rule.matchOperator as SmartRuleMatchOperator,
      matchValue: rule.matchValue,
      addTags: rule.addTags,
      targetFolderId: rule.targetFolderId,
      targetFolderName: rule.targetFolder?.name ?? null,
      createdAt: rule.createdAt.toISOString(),
      updatedAt: rule.updatedAt.toISOString(),
    };
  }

  private getExtensionsForFilter(
    type?: DocumentTypeFilter,
  ): readonly string[] {
    if (type === 'pdf') return PDF_EXTENSIONS;
    if (type === 'office') return OFFICE_EXTENSIONS;
    if (type === 'text') return TEXT_EXTENSIONS;
    return ALL_DOCUMENT_EXTENSIONS;
  }

  private async findOwnedDocumentFile(
    ownerId: string,
    fileId: string,
  ): Promise<FileItem> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId,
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

    return file;
  }

  private async assertOwnedActiveFolder(
    ownerId: string,
    folderId: string,
  ): Promise<Folder> {
    const folder = await this.prisma.folder.findFirst({
      where: {
        id: folderId,
        ownerId,
        isTrashed: false,
      },
    });

    if (!folder) {
      throw new NotFoundException({
        code: 'FOLDER_NOT_FOUND',
        messageKey: 'errors.folderNotFound',
      });
    }

    return folder;
  }

  private cleanTags(tags: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];

    for (const raw of tags) {
      const cleaned = raw.trim().slice(0, MAX_TAG_LENGTH);
      if (!cleaned) {
        continue;
      }
      const key = cleaned.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      result.push(cleaned);
      if (result.length >= MAX_TAGS_PER_ITEM) {
        break;
      }
    }

    return result;
  }

  private decodeSignaturePng(signatureDataUrl: string): Buffer {
    if (!signatureDataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
      throw new BadRequestException({
        code: 'INVALID_SIGNATURE_FORMAT',
        messageKey: 'errors.invalidSignature',
      });
    }

    const base64Body = signatureDataUrl
      .slice(PNG_DATA_URL_PREFIX.length)
      .replace(/\s+/g, '');

    if (!base64Body) {
      throw new BadRequestException({
        code: 'INVALID_SIGNATURE_FORMAT',
        messageKey: 'errors.invalidSignature',
      });
    }

    const buffer = Buffer.from(base64Body, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_SIGNATURE_PNG_BYTES) {
      throw new BadRequestException({
        code: 'SIGNATURE_TOO_LARGE',
        messageKey: 'errors.signatureTooLarge',
        details: { maxBytes: MAX_SIGNATURE_PNG_BYTES },
      });
    }

    // Verify PNG magic bytes (89 50 4E 47 0D 0A 1A 0A)
    const isPng =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;

    if (!isPng) {
      throw new BadRequestException({
        code: 'INVALID_SIGNATURE_PNG',
        messageKey: 'errors.invalidSignature',
      });
    }

    return buffer;
  }

  private toWinAnsiSafeText(input: string): string {
    const map: Record<string, string> = {
      ç: 'c',
      Ç: 'C',
      ğ: 'g',
      Ğ: 'G',
      ı: 'i',
      İ: 'I',
      ö: 'o',
      Ö: 'O',
      ş: 's',
      Ş: 'S',
      ü: 'u',
      Ü: 'U',
    };

    let out = '';
    for (const ch of input) {
      if (map[ch]) {
        out += map[ch];
      } else {
        const code = ch.charCodeAt(0);
        if (code >= 32 && code <= 126) {
          out += ch;
        } else {
          out += ' ';
        }
      }
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  private async getNextVersionNumber(fileId: string): Promise<number> {
    const latest = await this.prisma.fileVersion.findFirst({
      where: { fileId },
      orderBy: { versionNumber: 'desc' },
      select: { versionNumber: true },
    });
    return (latest?.versionNumber ?? 0) + 1;
  }

  private buildOfficeDocumentKey(file: FileItem): string {
    return createHash('sha256')
      .update(
        `${file.id}:${file.updatedAt.getTime()}:${file.sizeBytes.toString()}`,
      )
      .digest('hex')
      .slice(0, 48);
  }

  private getNormalizedOnlyOfficeUrl(): string | null {
    const raw = this.configService.get<string>('ONLYOFFICE_URL')?.trim();
    if (!raw) {
      return null;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      return raw.replace(/\/+$/, '');
    } catch {
      return null;
    }
  }

  private resolveApiBaseUrl(): string {
    const configured = (
      this.configService.get<string>('ONLYOFFICE_API_BASE_URL') ??
      this.configService.get<string>('API_PUBLIC_URL') ??
      this.configService.get<string>('FMKAL_API_PUBLIC_URL') ??
      ''
    ).trim();

    if (configured) {
      return configured.replace(/\/+$/, '');
    }

    const port =
      this.configService.get<string>('PORT') ??
      this.configService.get<string>('FMKAL_API_PORT') ??
      '4000';
    return `http://127.0.0.1:${port}`;
  }

  private async verifyOfficeToken(
    token: string,
    expectedPurpose: OfficeTokenPayload['purpose'],
  ): Promise<OfficeTokenPayload> {
    let payload: OfficeTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<OfficeTokenPayload>(token);
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    if (
      payload.purpose !== expectedPurpose ||
      !payload.fileId ||
      !payload.ownerId ||
      !payload.sessionId
    ) {
      throw new UnauthorizedException({
        code: 'INVALID_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    const activeSession = await this.prisma.session.findFirst({
      where: {
        id: payload.sessionId,
        userId: payload.ownerId,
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

    return payload;
  }

  private extractOnlyOfficeJwt(
    authorizationHeader: string | undefined,
    body: Record<string, unknown>,
  ): string | null {
    if (authorizationHeader) {
      const [scheme, bearerToken] = authorizationHeader.split(' ');
      if (scheme === 'Bearer' && bearerToken?.trim()) {
        return bearerToken.trim();
      }
    }

    if (typeof body.token === 'string' && body.token.trim()) {
      return body.token.trim();
    }

    return null;
  }

  private assertOnlyOfficeDownloadOrigin(
    downloadUrl: string,
    onlyOfficeUrl: string,
  ): void {
    let parsedDownload: URL;
    let parsedOnlyOffice: URL;

    try {
      parsedDownload = new URL(downloadUrl);
      parsedOnlyOffice = new URL(onlyOfficeUrl);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_CALLBACK_URL',
        messageKey: 'errors.invalidUrl',
      });
    }

    if (
      (parsedDownload.protocol !== 'http:' &&
        parsedDownload.protocol !== 'https:') ||
      parsedDownload.origin !== parsedOnlyOffice.origin ||
      parsedDownload.host !== parsedOnlyOffice.host
    ) {
      this.logger.warn(
        `SSRF guard blocked OnlyOffice callback URL host="${parsedDownload.host}" (expected "${parsedOnlyOffice.host}")`,
      );
      throw new ForbiddenException({
        code: 'SSRF_BLOCKED',
        messageKey: 'errors.forbidden',
      });
    }
  }

  private async downloadOfficeDocumentSafely(
    url: string,
    maxBytes: number,
  ): Promise<Buffer> {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      OFFICE_FETCH_TIMEOUT_MS,
    );

    try {
      const response = await fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new ServiceUnavailableException({
          code: 'ONLYOFFICE_DOWNLOAD_FAILED',
          messageKey: 'errors.onlyOfficeDownloadFailed',
        });
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          throw new PayloadTooLargeException({
            code: 'FILE_TOO_LARGE',
            messageKey: 'errors.fileTooLarge',
            details: { maxBytes },
          });
        }
      }

      if (!response.body) {
        const fallbackBuffer = Buffer.from(await response.arrayBuffer());
        if (fallbackBuffer.length > maxBytes) {
          throw new PayloadTooLargeException({
            code: 'FILE_TOO_LARGE',
            messageKey: 'errors.fileTooLarge',
            details: { maxBytes },
          });
        }
        return fallbackBuffer;
      }

      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new PayloadTooLargeException({
              code: 'FILE_TOO_LARGE',
              messageKey: 'errors.fileTooLarge',
              details: { maxBytes },
            });
          }
          chunks.push(Buffer.from(value));
        }
      }

      return Buffer.concat(chunks, totalBytes);
    } catch (error) {
      if (
        error instanceof PayloadTooLargeException ||
        error instanceof ServiceUnavailableException
      ) {
        throw error;
      }
      throw new ServiceUnavailableException({
        code: 'ONLYOFFICE_DOWNLOAD_FAILED',
        messageKey: 'errors.onlyOfficeDownloadFailed',
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private doesRuleMatchFile(rule: SmartFolderRule, file: FileItem): boolean {
    const field = rule.matchField as SmartRuleMatchField;
    const operator = rule.matchOperator as SmartRuleMatchOperator;

    let haystack = '';
    let needle = rule.matchValue.trim().toLowerCase();

    if (!needle) {
      return false;
    }

    if (field === 'name') {
      haystack = file.name.toLowerCase();
    } else if (field === 'extension') {
      haystack = path.extname(file.name).toLowerCase().replace(/^\./, '');
      needle = needle.replace(/^\./, '');
    } else if (field === 'mimeType') {
      haystack = file.mimeType.toLowerCase();
    } else {
      return false;
    }

    switch (operator) {
      case 'contains':
        return haystack.includes(needle);
      case 'startsWith':
        return haystack.startsWith(needle);
      case 'endsWith':
        return haystack.endsWith(needle);
      case 'equals':
        return haystack === needle;
      default:
        return false;
    }
  }
}
