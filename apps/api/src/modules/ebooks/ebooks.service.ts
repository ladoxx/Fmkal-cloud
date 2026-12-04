import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  UserRole,
  type EbookCategory,
  type EbookFormat,
  type EbookItemDto,
  type OpenLibraryBookDto,
  type OpenLibrarySearchResponse,
} from '@fmkal/shared';
import type { EbookProgress, FileItem, Prisma } from '@prisma/client';
import * as dns from 'dns/promises';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as net from 'net';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { StorageEngineService } from '../storage/storage-engine.service';
import {
  EBOOK_CATEGORIES,
  type EbookProgressDto,
  type ImportOpenLibraryBookDto,
  type ListEbooksQueryDto,
  type SearchOpenLibraryQueryDto,
  type UpdateEbookCategoryDto,
} from './dto/ebooks.dto';

const DEFAULT_MARKER_FILE = '.fmkal-mount';
const MAX_OPEN_LIBRARY_EPUB_BYTES = 50 * 1024 * 1024; // 50 MB
const ALLOWED_OPEN_LIBRARY_HOSTS = new Set<string>([
  'gutenberg.org',
  'www.gutenberg.org',
  'archive.org',
]);

const TOPIC_MAP: Readonly<Record<string, string>> = {
  comics: 'comic',
  manga: 'manga',
  fiction: 'fiction',
  scifi: 'science fiction',
  history: 'history',
  children: 'children',
};

const OL_LANG_MAP: Readonly<Record<string, string>> = {
  tr: 'tur',
  en: 'eng',
  ko: 'kor',
  ja: 'jpn',
  fr: 'fre',
  de: 'ger',
  es: 'spa',
};

const OL_LANG_REVERSE: Readonly<Record<string, string>> = {
  tur: 'tr',
  eng: 'en',
  kor: 'ko',
  jpn: 'ja',
  fre: 'fr',
  ger: 'de',
  spa: 'es',
};

type FileWithEbookProgress = FileItem & {
  ebookProgress: EbookProgress[];
};

export interface EbookContentPayload {
  readonly stream: fs.ReadStream;
  readonly contentType: 'application/pdf' | 'application/epub+zip';
  readonly sizeBytes: string;
}

@Injectable()
export class EbooksService {
  private readonly logger = new Logger(EbooksService.name);
  private readonly coverCache = new Map<
    number,
    { readonly buffer: Buffer; readonly contentType: string }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  async listEbooks(
    user: AuthenticatedUser,
    query: ListEbooksQueryDto,
  ): Promise<EbookItemDto[]> {
    const ebookTypeFilter: Prisma.FileItemWhereInput = {
      OR: [
        { mimeType: 'application/epub+zip' },
        { mimeType: 'application/pdf' },
        { name: { endsWith: '.epub', mode: 'insensitive' } },
        { name: { endsWith: '.pdf', mode: 'insensitive' } },
      ],
    };

    const andConditions: Prisma.FileItemWhereInput[] = [ebookTypeFilter];

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      andConditions.push({
        name: { contains: trimmedSearch, mode: 'insensitive' },
      });
    }

    const files = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        AND: andConditions,
      },
      include: {
        ebookProgress: {
          where: { userId: user.sub },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    files.sort((a, b) => {
      const readA = a.ebookProgress[0]?.lastReadAt.getTime() ?? 0;
      const readB = b.ebookProgress[0]?.lastReadAt.getTime() ?? 0;
      if (readB !== readA) {
        return readB - readA;
      }
      return b.createdAt.getTime() - a.createdAt.getTime();
    });

    let items = files.map((file) => this.toEbookItemDto(file));

    const trimmedCat = query.category?.trim().toLowerCase();
    if (trimmedCat && trimmedCat !== 'all') {
      items = items.filter((item) => item.category === trimmedCat);
    }

    const trimmedLang = query.language?.trim().toLowerCase();
    if (trimmedLang && trimmedLang !== 'all') {
      items = items.filter(
        (item) => (item.language ?? '').toLowerCase() === trimmedLang,
      );
    }

    return items;
  }

  async updateCategory(
    user: AuthenticatedUser,
    fileId: string,
    dto: UpdateEbookCategoryDto,
  ): Promise<EbookItemDto> {
    const file = await this.findOwnedEbookFile(user.sub, fileId);
    const format = this.detectFormat(file.name, file.mimeType);
    const normalizedLang =
      dto.language === undefined
        ? undefined
        : dto.language === null || dto.language.trim() === ''
          ? null
          : dto.language.trim().toLowerCase().slice(0, 8);

    const saved = await this.prisma.ebookProgress.upsert({
      where: {
        userId_fileId: {
          userId: user.sub,
          fileId: file.id,
        },
      },
      create: {
        userId: user.sub,
        fileId: file.id,
        format,
        category: dto.category,
        language: normalizedLang ?? null,
        currentPage: 1,
        totalPages: 1,
        percentComplete: 0,
      },
      update: {
        category: dto.category,
        ...(normalizedLang !== undefined ? { language: normalizedLang } : {}),
      },
    });

    return this.toEbookItemDto({
      ...file,
      ebookProgress: [saved],
    });
  }

  async searchOpenLibrary(
    query: SearchOpenLibraryQueryDto,
  ): Promise<OpenLibrarySearchResponse> {
    const trimmedQ = query.q?.trim() ?? '';
    const trimmedLang = query.lang?.trim().toLowerCase() ?? 'all';
    const trimmedTopic = query.topic?.trim().toLowerCase() ?? 'all';
    const page = query.page && query.page > 1 ? query.page : 1;

    // Build Open Library Search query (fast, ~800ms, real covers + Archive.org public-domain EPUBs)
    const parts: string[] = [];
    if (trimmedQ) {
      parts.push(trimmedQ);
    }
    if (trimmedTopic && trimmedTopic !== 'all') {
      const mappedTopic = TOPIC_MAP[trimmedTopic] ?? trimmedTopic;
      parts.push(`subject:"${mappedTopic}"`);
    }
    if (trimmedLang && trimmedLang !== 'all') {
      const olLang = OL_LANG_MAP[trimmedLang] ?? trimmedLang;
      parts.push(`language:${olLang}`);
    }
    if (parts.length === 0) {
      parts.push('classic');
    }

    const params = new URLSearchParams({
      q: parts.join(' '),
      has_fulltext: 'true',
      public_scan_b: 'true',
      limit: '24',
      page: String(page),
      fields:
        'key,title,author_name,language,subject,cover_i,ia,edition_count,ebook_access',
    });

    interface OlDoc {
      key?: string;
      title?: string;
      author_name?: string[];
      language?: string[];
      subject?: string[];
      cover_i?: number;
      ia?: string[];
      edition_count?: number;
      ebook_access?: string;
    }

    try {
      const res = await fetch(
        `https://openlibrary.org/search.json?${params.toString()}`,
        {
          headers: { 'User-Agent': 'FMKAL-Cloud/1.0' },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (!res.ok) {
        return { count: 0, items: [] };
      }

      const data = (await res.json()) as {
        numFound?: number;
        docs?: OlDoc[];
      };

      const items: OpenLibraryBookDto[] = [];
      for (let idx = 0; idx < (data.docs ?? []).length; idx += 1) {
        const doc = data.docs?.[idx];
        if (!doc) {
          continue;
        }
        const title = (doc.title ?? '').trim();
        const iaId = doc.ia?.find(
          (id) => typeof id === 'string' && /^[a-zA-Z0-9._-]+$/.test(id),
        );
        if (!title || !iaId) {
          continue;
        }

        const coverId =
          typeof doc.cover_i === 'number' && doc.cover_i > 0
            ? doc.cover_i
            : 1000000 + idx;
        const subjects = (doc.subject ?? []).slice(0, 5);
        const lowerSubj = subjects.join(' ').toLowerCase();
        let suggestedCategory: EbookCategory = 'ebook';
        if (
          trimmedTopic === 'comics' ||
          lowerSubj.includes('comic') ||
          lowerSubj.includes('cartoon')
        ) {
          suggestedCategory = 'comic';
        } else if (
          trimmedTopic === 'manga' ||
          lowerSubj.includes('manga') ||
          lowerSubj.includes('japan')
        ) {
          suggestedCategory = 'manga';
        }

        const langs = (doc.language ?? [])
          .map((code) => OL_LANG_REVERSE[code.toLowerCase()] ?? code.toLowerCase())
          .filter((code) => code.length <= 3)
          .slice(0, 3);

        items.push({
          gutenbergId: coverId,
          title,
          authors: (doc.author_name ?? []).slice(0, 3),
          languages: langs.length > 0 ? langs : ['en'],
          subjects,
          coverUrl: `/api/v1/ebooks/open-library/cover/${coverId}?title=${encodeURIComponent(title.slice(0, 120))}`,
          epubUrl: `https://archive.org/download/${encodeURIComponent(iaId)}/${encodeURIComponent(iaId)}.epub`,
          downloadCount: doc.edition_count ?? 1,
          suggestedCategory,
        });
      }

      return {
        count: data.numFound ?? items.length,
        items,
      };
    } catch (err) {
      this.logger.warn(
        `Open Library search failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return { count: 0, items: [] };
    }
  }

  async getOpenLibraryCover(
    coverId: number,
    title?: string,
  ): Promise<{ buffer: Buffer; contentType: string; isFallback: boolean }> {
    if (!Number.isInteger(coverId) || coverId <= 0 || coverId > 999999999) {
      throw new NotFoundException({
        code: 'COVER_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }

    const cached = this.coverCache.get(coverId);
    if (cached) {
      return { ...cached, isFallback: false };
    }

    const storeAndReturn = (
      buffer: Buffer,
      contentType: string,
    ): { buffer: Buffer; contentType: string; isFallback: boolean } => {
      if (this.coverCache.size > 300) {
        const firstKey = this.coverCache.keys().next().value;
        if (firstKey !== undefined) {
          this.coverCache.delete(firstKey);
        }
      }
      const entry = { buffer, contentType };
      this.coverCache.set(coverId, entry);
      return { ...entry, isFallback: false };
    };

    // 1. Direct Open Library Covers API by cover_i (~200ms)
    try {
      const imgRes = await fetch(
        `https://covers.openlibrary.org/b/id/${coverId}-M.jpg?default=false`,
        {
          headers: { 'User-Agent': 'FMKAL-Cloud/1.0' },
          signal: AbortSignal.timeout(5000),
        },
      );
      if (imgRes.ok) {
        const arrayBuf = await imgRes.arrayBuffer();
        if (arrayBuf.byteLength > 500 && arrayBuf.byteLength <= 2 * 1024 * 1024) {
          return storeAndReturn(
            Buffer.from(arrayBuf),
            imgRes.headers.get('content-type') || 'image/jpeg',
          );
        }
      }
    } catch {
      // Fall through to typographic SVG cover
    }

    // 2. Final fallback: clean typographic SVG book cover (never cached to prevent cache poisoning)
    const cleanTitle = (title ?? '').trim();
    const palette = [
      ['#0f172a', '#0284c7'],
      ['#1e1b4b', '#7c3aed'],
      ['#064e3b', '#10b981'],
      ['#3b0764', '#db2777'],
      ['#1f2937', '#f59e0b'],
    ] as const;
    const [bg1, bg2] = palette[coverId % palette.length];
    const safeText = (cleanTitle || `Book #${coverId}`)
      .slice(0, 42)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${bg1}"/><stop offset="100%" stop-color="${bg2}"/></linearGradient></defs>
  <rect width="200" height="300" rx="12" fill="url(#g)"/>
  <rect x="14" y="14" width="172" height="272" rx="8" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.5"/>
  <text x="100" y="145" text-anchor="middle" fill="#f8fafc" font-family="sans-serif" font-size="14" font-weight="600">${safeText}</text>
  <text x="100" y="268" text-anchor="middle" fill="rgba(248,250,252,0.7)" font-family="sans-serif" font-size="10">OPEN LIBRARY</text>
</svg>`;
    return {
      buffer: Buffer.from(svg, 'utf8'),
      contentType: 'image/svg+xml',
      isFallback: true,
    };
  }

  async importFromOpenLibrary(
    user: AuthenticatedUser,
    dto: ImportOpenLibraryBookDto,
  ): Promise<EbookItemDto> {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(dto.epubUrl.trim());
    } catch {
      throw new BadRequestException({
        code: 'INVALID_BOOK_URL',
        messageKey: 'errors.invalidInput',
      });
    }

    if (!this.isAllowedOpenLibraryHost(parsedUrl)) {
      throw new BadRequestException({
        code: 'DISALLOWED_BOOK_HOST',
        messageKey: 'errors.invalidInput',
      });
    }

    let downloadedFormat: EbookFormat = 'epub';
    let buffer: Buffer;
    try {
      buffer = await this.fetchOpenLibrarySafely(
        parsedUrl,
        MAX_OPEN_LIBRARY_EPUB_BYTES,
      );
    } catch (firstErr) {
      if (
        parsedUrl.hostname.toLowerCase() === 'archive.org' &&
        parsedUrl.pathname.endsWith('.epub')
      ) {
        const pdfFallbackUrl = new URL(
          parsedUrl.toString().replace(/\.epub$/i, '.pdf'),
        );
        buffer = await this.fetchOpenLibrarySafely(
          pdfFallbackUrl,
          MAX_OPEN_LIBRARY_EPUB_BYTES,
        );
        downloadedFormat = 'pdf';
      } else {
        throw firstErr;
      }
    }

    if (buffer.byteLength <= 0 || buffer.byteLength > MAX_OPEN_LIBRARY_EPUB_BYTES) {
      throw new BadRequestException({
        code: 'BOOK_FILE_INVALID_SIZE',
        messageKey: 'errors.fileTooLarge',
      });
    }

    // Strict Magic-Byte Verification (%PDF- for PDF, PK\x03\x04 for EPUB/ZIP)
    const isPdfMagic =
      buffer.length >= 5 &&
      buffer[0] === 0x25 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x44 &&
      buffer[3] === 0x46 &&
      buffer[4] === 0x2d;
    const isZipMagic =
      buffer.length >= 4 &&
      buffer[0] === 0x50 &&
      buffer[1] === 0x4b &&
      buffer[2] === 0x03 &&
      buffer[3] === 0x04;

    if (
      (downloadedFormat === 'pdf' && !isPdfMagic) ||
      (downloadedFormat === 'epub' && !isZipMagic)
    ) {
      throw new BadRequestException({
        code: 'INVALID_BOOK_FORMAT',
        messageKey: 'errors.invalidInput',
      });
    }

    const sizeBytes = BigInt(buffer.byteLength);

    await this.storageEngine.assertQuotaAvailable(user.sub, sizeBytes);
    const resolvedPool = await this.storageEngine.resolveStorageRoot(
      user.role,
      { requireWritable: true },
    );

    const safeStem =
      dto.title
        .trim()
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120) || `book-${dto.gutenbergId}`;
    const ext = downloadedFormat === 'pdf' ? 'pdf' : 'epub';
    const mimeType =
      downloadedFormat === 'pdf' ? 'application/pdf' : 'application/epub+zip';
    const fileName = this.storageEngine.sanitizeSegment(
      `${safeStem} (${dto.gutenbergId}).${ext}`,
    );

    // Security checks: upload safety + ClamAV antivirus scan before persisting
    this.storageEngine.validateUploadSafety(user.role, fileName, buffer);
    await this.storageEngine.scanWithClamAvIfConfigured(
      user.role,
      buffer,
      fileName,
    );

    const relativePath = `Ebooks/${fileName}`;

    const diskPath = this.storageEngine.getUserItemPath(
      resolvedPool.rootPath,
      user.username,
      relativePath,
    );
    await this.storageEngine.writeFileSafely(
      resolvedPool.rootPath,
      diskPath,
      buffer,
    );

    const sha256Hash = this.storageEngine.computeSha256(buffer);
    const normalizedLang =
      dto.language && dto.language.trim()
        ? dto.language.trim().toLowerCase().slice(0, 8)
        : null;

    const createdFile = await this.prisma.fileItem.create({
      data: {
        ownerId: user.sub,
        storagePoolId: resolvedPool.poolId,
        name: fileName,
        relativePath,
        mimeType,
        sizeBytes,
        sha256Hash,
        isVaultItem: false,
        isTrashed: false,
      },
    });

    await this.storageEngine.adjustUsedBytes(user.sub, sizeBytes);

    const progress = await this.prisma.ebookProgress.create({
      data: {
        userId: user.sub,
        fileId: createdFile.id,
        format: downloadedFormat,
        category: dto.category,
        language: normalizedLang,
        currentPage: 1,
        totalPages: 1,
        percentComplete: 0,
      },
    });

    return this.toEbookItemDto({
      ...createdFile,
      ebookProgress: [progress],
    });
  }

  async updateProgress(
    user: AuthenticatedUser,
    fileId: string,
    dto: EbookProgressDto,
  ): Promise<EbookItemDto> {
    const file = await this.findOwnedEbookFile(user.sub, fileId);
    const format = this.detectFormat(file.name, file.mimeType);

    const totalPages = Math.max(1, dto.totalPages);
    const currentPage = Math.max(1, Math.min(dto.currentPage, totalPages));
    const percentComplete =
      dto.percentComplete !== undefined
        ? Math.max(0, Math.min(100, dto.percentComplete))
        : Math.round((currentPage / totalPages) * 10000) / 100;
    const now = new Date();

    const saved = await this.prisma.ebookProgress.upsert({
      where: {
        userId_fileId: {
          userId: user.sub,
          fileId: file.id,
        },
      },
      create: {
        userId: user.sub,
        fileId: file.id,
        format,
        currentPage,
        totalPages,
        cfiLocation: dto.cfiLocation ?? null,
        percentComplete,
        lastReadAt: now,
      },
      update: {
        format,
        currentPage,
        totalPages,
        cfiLocation:
          dto.cfiLocation !== undefined ? dto.cfiLocation : undefined,
        percentComplete,
        lastReadAt: now,
      },
    });

    return this.toEbookItemDto({
      ...file,
      ebookProgress: [saved],
    });
  }

  async getContentStream(
    user: AuthenticatedUser,
    fileId: string,
  ): Promise<EbookContentPayload> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isTrashed: false,
        isVaultItem: false,
        OR: [
          { mimeType: 'application/epub+zip' },
          { mimeType: 'application/pdf' },
          { name: { endsWith: '.epub', mode: 'insensitive' } },
          { name: { endsWith: '.pdf', mode: 'insensitive' } },
        ],
      },
      include: {
        storagePool: true,
        owner: { select: { id: true, username: true } },
      },
    });

    if (!file || !file.storagePool || !file.owner) {
      throw new NotFoundException({
        code: 'EBOOK_NOT_FOUND',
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
      if (!stat.isFile()) {
        throw new Error('Not a file');
      }
    } catch {
      throw new NotFoundException({
        code: 'EBOOK_FILE_MISSING',
        messageKey: 'errors.fileNotFound',
      });
    }

    const format = this.detectFormat(file.name, file.mimeType);
    const contentType =
      format === 'epub' ? 'application/epub+zip' : 'application/pdf';

    return {
      stream: fs.createReadStream(diskPath),
      contentType,
      sizeBytes: stat.size.toString(),
    };
  }

  private async findOwnedEbookFile(
    ownerId: string,
    fileId: string,
  ): Promise<FileItem> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId,
        isTrashed: false,
        isVaultItem: false,
        OR: [
          { mimeType: 'application/epub+zip' },
          { mimeType: 'application/pdf' },
          { name: { endsWith: '.epub', mode: 'insensitive' } },
          { name: { endsWith: '.pdf', mode: 'insensitive' } },
        ],
      },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'EBOOK_NOT_FOUND',
        messageKey: 'errors.fileNotFound',
      });
    }

    return file;
  }

  private detectFormat(name: string, mimeType: string): EbookFormat {
    const ext = path.extname(name).toLowerCase();
    if (ext === '.epub' || mimeType === 'application/epub+zip') {
      return 'epub';
    }
    return 'pdf';
  }

  private toEbookItemDto(file: FileWithEbookProgress): EbookItemDto {
    const progress = file.ebookProgress[0] ?? null;
    const format = this.detectFormat(file.name, file.mimeType);
    const rawCat = progress?.category ?? 'ebook';
    const category: EbookCategory = EBOOK_CATEGORIES.includes(
      rawCat as EbookCategory,
    )
      ? (rawCat as EbookCategory)
      : 'ebook';

    return {
      fileId: file.id,
      name: file.name,
      format,
      category,
      language: progress?.language ?? null,
      sizeBytes: file.sizeBytes.toString(),
      currentPage: progress?.currentPage ?? 1,
      totalPages: progress?.totalPages ?? 1,
      cfiLocation: progress?.cfiLocation ?? null,
      percentComplete: progress?.percentComplete ?? 0,
      lastReadAt: progress?.lastReadAt
        ? progress.lastReadAt.toISOString()
        : null,
      createdAt: file.createdAt.toISOString(),
    };
  }

  private isAllowedOpenLibraryHost(url: URL): boolean {
    if (url.protocol !== 'https:') {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (ALLOWED_OPEN_LIBRARY_HOSTS.has(host)) {
      return true;
    }
    return (
      host.endsWith('.archive.org') ||
      host.endsWith('.gutenberg.org') ||
      host.endsWith('.openlibrary.org')
    );
  }

  private isPrivateOrLoopbackIp(address: string): boolean {
    const ipVersion = net.isIP(address);
    if (ipVersion === 4) {
      const parts = address.split('.').map((p) => Number.parseInt(p, 10));
      if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
        return true;
      }
      const [a, b] = parts;
      if (a === 10 || a === 127 || a === 0) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224) return true;
      return false;
    }
    if (ipVersion === 6) {
      const normalized = address.toLowerCase();
      if (normalized === '::1' || normalized === '::') return true;
      if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
      if (
        normalized.startsWith('fe8') ||
        normalized.startsWith('fe9') ||
        normalized.startsWith('fea') ||
        normalized.startsWith('feb')
      ) {
        return true;
      }
      if (normalized.startsWith('::ffff:')) {
        return this.isPrivateOrLoopbackIp(normalized.slice(7));
      }
      return false;
    }
    return true;
  }

  private async assertPublicDnsTarget(hostname: string): Promise<void> {
    if (net.isIP(hostname) !== 0) {
      if (this.isPrivateOrLoopbackIp(hostname)) {
        throw new BadRequestException({
          code: 'DISALLOWED_BOOK_HOST',
          messageKey: 'errors.invalidInput',
        });
      }
      return;
    }

    let records: Array<{ address: string; family: number }>;
    try {
      records = await dns.lookup(hostname, { all: true });
    } catch {
      throw new BadRequestException({
        code: 'BOOK_DOWNLOAD_FAILED',
        messageKey: 'common.errorGeneric',
      });
    }

    if (
      records.length === 0 ||
      records.some((r) => this.isPrivateOrLoopbackIp(r.address))
    ) {
      throw new BadRequestException({
        code: 'DISALLOWED_BOOK_HOST',
        messageKey: 'errors.invalidInput',
      });
    }
  }

  private async fetchOpenLibrarySafely(
    initialUrl: URL,
    maxBytes: number,
  ): Promise<Buffer> {
    const MAX_REDIRECTS = 5;
    let currentUrl = initialUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!this.isAllowedOpenLibraryHost(currentUrl)) {
        throw new BadRequestException({
          code: 'DISALLOWED_BOOK_HOST',
          messageKey: 'errors.invalidInput',
        });
      }
      await this.assertPublicDnsTarget(currentUrl.hostname);

      const res = await fetch(currentUrl.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': 'FMKAL-Cloud/1.0' },
        signal: AbortSignal.timeout(25_000),
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) {
          throw new BadRequestException({
            code: 'BOOK_DOWNLOAD_FAILED',
            messageKey: 'common.errorGeneric',
          });
        }
        try {
          currentUrl = new URL(location, currentUrl);
        } catch {
          throw new BadRequestException({
            code: 'INVALID_BOOK_URL',
            messageKey: 'errors.invalidInput',
          });
        }
        continue;
      }

      if (!res.ok) {
        throw new BadRequestException({
          code: 'BOOK_DOWNLOAD_FAILED',
          messageKey: 'common.errorGeneric',
        });
      }

      const contentLengthHeader = res.headers.get('content-length');
      if (contentLengthHeader) {
        const declared = Number.parseInt(contentLengthHeader, 10);
        if (Number.isFinite(declared) && declared > maxBytes) {
          throw new BadRequestException({
            code: 'BOOK_FILE_INVALID_SIZE',
            messageKey: 'errors.fileTooLarge',
          });
        }
      }

      if (!res.body) {
        throw new BadRequestException({
          code: 'BOOK_DOWNLOAD_FAILED',
          messageKey: 'common.errorGeneric',
        });
      }

      const reader = res.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value && value.byteLength > 0) {
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
              await reader.cancel().catch(() => undefined);
              throw new BadRequestException({
                code: 'BOOK_FILE_INVALID_SIZE',
                messageKey: 'errors.fileTooLarge',
              });
            }
            chunks.push(Buffer.from(value));
          }
        }
      } finally {
        reader.releaseLock();
      }

      return Buffer.concat(chunks, totalBytes);
    }

    throw new BadRequestException({
      code: 'BOOK_DOWNLOAD_FAILED',
      messageKey: 'common.errorGeneric',
    });
  }
}
