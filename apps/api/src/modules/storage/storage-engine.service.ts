import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DEMO_BLOCKED_EXTENSIONS,
  StoragePoolType,
  UserRole,
  type StoragePoolInfo,
} from '@fmkal/shared';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as net from 'net';
import * as path from 'path';
import sharp from 'sharp';
import { PrismaService } from '../../prisma/prisma.service';

export interface ResolvedStoragePool {
  readonly poolId: string;
  readonly rootPath: string;
  readonly markerFile: string;
  readonly isReadOnly: boolean;
  readonly isDemo: boolean;
}

const DEFAULT_MARKER_FILE = '.fmkal-mount';
const DEFAULT_DEMO_STORAGE_DIR = '/mnt/fmkal/demo';
const CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const WINDOWS_DRIVE_REGEX = /^[a-zA-Z]:/;

const EXECUTABLE_SIGNATURES: ReadonlyArray<readonly number[]> = [
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x4d, 0x5a], // PE / DOS MZ
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O 32-bit BE
  [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32-bit LE
  [0xfe, 0xed, 0xfa, 0xcf], // Mach-O 64-bit BE
  [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64-bit LE
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O Universal / Java class
  [0xbe, 0xba, 0xfe, 0xca], // Mach-O Universal LE
  [0x23, 0x21], // Shebang (#!)
];

const DEMO_FORBIDDEN_TEXT_PREFIXES = [
  '<!doctype html',
  '<html',
  '<script',
  '<svg',
  '<?php',
] as const;

const DEMO_REENCODE_IMAGE_EXTENSIONS = new Set<string>([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
]);

const DEMO_IMAGE_MAX_INPUT_PIXELS = 40_000_000;

@Injectable()
export class StorageEngineService {
  private readonly logger = new Logger(StorageEngineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Resolves the active storage pool for the given user role and verifies
   * the Mount Guard (mount directory + marker file) before any I/O.
   */
  async resolveStorageRoot(
    role: UserRole,
    options?: { storagePoolId?: string; requireWritable?: boolean },
  ): Promise<ResolvedStoragePool> {
    const requireWritable = options?.requireWritable ?? false;

    if (role === UserRole.DEMO) {
      const demoRoot = (
        this.configService.get<string>('FMKAL_DEMO_STORAGE_DIR') ??
        DEFAULT_DEMO_STORAGE_DIR
      ).trim();

      let demoPool = await this.prisma.storagePool.findFirst({
        where: { type: StoragePoolType.DEMO_SANDBOX, isActive: true },
      });

      if (!demoPool) {
        demoPool = await this.prisma.storagePool.upsert({
          where: { slug: 'demo-sandbox' },
          create: {
            name: 'Demo Sandbox',
            slug: 'demo-sandbox',
            type: StoragePoolType.DEMO_SANDBOX,
            mountPath: demoRoot,
            markerFile: DEFAULT_MARKER_FILE,
            isDefault: false,
            isReadOnly: false,
            isActive: true,
          },
          update: {
            mountPath: demoRoot,
            isActive: true,
          },
        });
      }

      const markerFile = demoPool.markerFile || DEFAULT_MARKER_FILE;
      // Isolated demo tmpfs is always ephemeral; ensure directory & mount marker exist automatically
      await fsp.mkdir(demoRoot, { recursive: true }).catch(() => undefined);
      const demoMarkerPath = path.join(demoRoot, markerFile);
      if (!(await this.pathExists(demoMarkerPath))) {
        await fsp.writeFile(demoMarkerPath, '').catch(() => undefined);
      }
      await this.assertMountReady(demoRoot, markerFile);

      if (requireWritable && demoPool.isReadOnly) {
        throw new ForbiddenException({
          code: 'STORAGE_READ_ONLY',
          messageKey: 'errors.storageReadOnly',
        });
      }

      return {
        poolId: demoPool.id,
        rootPath: path.resolve(demoRoot),
        markerFile,
        isReadOnly: demoPool.isReadOnly,
        isDemo: true,
      };
    }

    if (requireWritable && role === UserRole.USER) {
      const config = await this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: { centralStorageEnabledForUsers: true },
      });
      if (!(config?.centralStorageEnabledForUsers ?? false)) {
        throw new ForbiddenException({
          code: 'CENTRAL_STORAGE_DISABLED',
          messageKey: 'devices.errors.centralStorageDisabled',
        });
      }
    }

    const pool = options?.storagePoolId
      ? await this.prisma.storagePool.findFirst({
          where: { id: options.storagePoolId, isActive: true },
        })
      : await this.prisma.storagePool.findFirst({
          where: { isDefault: true, isActive: true },
        });

    if (!pool) {
      throw new ServiceUnavailableException({
        code: 'MOUNT_GUARD_BLOCKED',
        messageKey: 'errors.mountGuardBlocked',
      });
    }

    const markerFile = pool.markerFile || DEFAULT_MARKER_FILE;
    await this.assertMountReady(pool.mountPath, markerFile);

    if (requireWritable && pool.isReadOnly) {
      throw new ForbiddenException({
        code: 'STORAGE_READ_ONLY',
        messageKey: 'errors.storageReadOnly',
      });
    }

    return {
      poolId: pool.id,
      rootPath: path.resolve(pool.mountPath),
      markerFile,
      isReadOnly: pool.isReadOnly,
      isDemo: false,
    };
  }

  /**
   * Mount Guard: verifies mountPath exists as a directory and contains markerFile.
   * Never silently falls back to the OS/root SSD.
   */
  async assertMountReady(mountPath: string, markerFile: string): Promise<void> {
    const mounted = await this.isMountReady(mountPath, markerFile);
    if (!mounted) {
      this.logger.error(
        `Mount Guard blocked I/O: mountPath="${mountPath}", markerFile="${markerFile}"`,
      );
      throw new ServiceUnavailableException({
        code: 'MOUNT_GUARD_BLOCKED',
        messageKey: 'errors.mountGuardBlocked',
      });
    }
  }

  async isMountReady(mountPath: string, markerFile: string): Promise<boolean> {
    try {
      if (!mountPath || mountPath.includes('\0') || markerFile.includes('\0')) {
        return false;
      }
      const resolvedRoot = path.resolve(mountPath);
      const rootStat = await fsp.stat(resolvedRoot);
      if (!rootStat.isDirectory()) {
        return false;
      }

      const safeMarker = this.resolveSafePath(
        resolvedRoot,
        markerFile || DEFAULT_MARKER_FILE,
      );
      await fsp.access(safeMarker, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sanitizes a single path segment (file or folder name).
   * Rejects empty names, '.', '..', separators, null bytes, and control characters.
   */
  sanitizeSegment(name: string): string {
    const trimmed = name.trim();
    if (
      !trimmed ||
      trimmed === '.' ||
      trimmed === '..' ||
      trimmed.includes('\0') ||
      trimmed.includes('/') ||
      trimmed.includes('\\') ||
      CONTROL_CHAR_REGEX.test(trimmed) ||
      WINDOWS_DRIVE_REGEX.test(trimmed)
    ) {
      throw new BadRequestException({
        code: 'INVALID_NAME',
        messageKey: 'errors.invalidFileName',
      });
    }
    return trimmed;
  }

  /**
   * Normalizes and validates a POSIX-style relative path (e.g. "docs/2026/file.pdf").
   */
  normalizeRelativePath(rawPath: string): string {
    if (!rawPath || rawPath.includes('\0')) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidPath',
      });
    }

    const unified = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!unified) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidPath',
      });
    }

    const parts = unified.split('/');
    const sanitized = parts.map((segment) => this.sanitizeSegment(segment));
    return sanitized.join('/');
  }

  /**
   * Strict Safe Path Resolver: blocks '..', null bytes, absolute escapes, and
   * verifies the resolved path remains strictly inside rootDir.
   */
  resolveSafePath(rootDir: string, ...segments: string[]): string {
    if (!rootDir || rootDir.includes('\0')) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidPath',
      });
    }

    const resolvedRoot = path.resolve(rootDir);
    const cleanSegments: string[] = [];

    for (const rawSeg of segments) {
      if (typeof rawSeg !== 'string' || rawSeg.includes('\0')) {
        throw new BadRequestException({
          code: 'INVALID_PATH',
          messageKey: 'errors.invalidPath',
        });
      }

      const trimmed = rawSeg.replace(/\\/g, '/');
      if (
        trimmed.startsWith('/') ||
        WINDOWS_DRIVE_REGEX.test(trimmed)
      ) {
        throw new ForbiddenException({
          code: 'PATH_TRAVERSAL_BLOCKED',
          messageKey: 'errors.pathTraversalBlocked',
        });
      }

      for (const part of trimmed.split('/')) {
        if (!part || part === '.') {
          continue;
        }
        if (part === '..' || CONTROL_CHAR_REGEX.test(part)) {
          throw new ForbiddenException({
            code: 'PATH_TRAVERSAL_BLOCKED',
            messageKey: 'errors.pathTraversalBlocked',
          });
        }
        cleanSegments.push(part);
      }
    }

    const targetPath = path.resolve(resolvedRoot, ...cleanSegments);
    const relative = path.relative(resolvedRoot, targetPath);

    if (
      relative === '..' ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw new ForbiddenException({
        code: 'PATH_TRAVERSAL_BLOCKED',
        messageKey: 'errors.pathTraversalBlocked',
      });
    }

    return targetPath;
  }

  /**
   * Verifies no existing path component inside rootDir is a symlink and that
   * the canonical realpath of the nearest existing ancestor stays inside realRoot.
   */
  async assertNoSymlinkEscape(rootDir: string, targetPath: string): Promise<void> {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(targetPath);

    const rel = path.relative(resolvedRoot, resolvedTarget);
    if (
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      throw new ForbiddenException({
        code: 'PATH_TRAVERSAL_BLOCKED',
        messageKey: 'errors.pathTraversalBlocked',
      });
    }

    const realRoot = await fsp.realpath(resolvedRoot);
    const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
    let current = resolvedRoot;
    let lastExisting = resolvedRoot;

    for (const part of parts) {
      current = path.join(current, part);
      try {
        const lstat = await fsp.lstat(current);
        if (lstat.isSymbolicLink()) {
          throw new ForbiddenException({
            code: 'SYMLINK_ESCAPE_BLOCKED',
            messageKey: 'errors.pathTraversalBlocked',
          });
        }
        lastExisting = current;
      } catch (error) {
        if (error instanceof ForbiddenException) {
          throw error;
        }
        const nodeErr = error as NodeJS.ErrnoException;
        if (nodeErr.code === 'ENOENT') {
          break;
        }
        throw error;
      }
    }

    const realExisting = await fsp.realpath(lastExisting);
    const realRel = path.relative(realRoot, realExisting);
    if (
      realRel === '..' ||
      realRel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRel)
    ) {
      throw new ForbiddenException({
        code: 'SYMLINK_ESCAPE_BLOCKED',
        messageKey: 'errors.pathTraversalBlocked',
      });
    }
  }

  getUserRootPath(poolRoot: string, username: string): string {
    return this.resolveSafePath(poolRoot, 'users', this.sanitizeSegment(username));
  }

  getUserItemPath(poolRoot: string, username: string, relativePath: string): string {
    const normalized = this.normalizeRelativePath(relativePath);
    return this.resolveSafePath(
      poolRoot,
      'users',
      this.sanitizeSegment(username),
      normalized,
    );
  }

  getVersionRelativePath(
    userId: string,
    fileId: string,
    versionNumber: number,
  ): string {
    return `.versions/${this.sanitizeSegment(userId)}/${this.sanitizeSegment(fileId)}/v${versionNumber}`;
  }

  getVersionAbsolutePath(
    poolRoot: string,
    userId: string,
    fileId: string,
    versionNumber: number,
  ): string {
    return this.resolveSafePath(
      poolRoot,
      '.versions',
      this.sanitizeSegment(userId),
      this.sanitizeSegment(fileId),
      `v${versionNumber}`,
    );
  }

  getVersionDirectoryPath(
    poolRoot: string,
    userId: string,
    fileId: string,
  ): string {
    return this.resolveSafePath(
      poolRoot,
      '.versions',
      this.sanitizeSegment(userId),
      this.sanitizeSegment(fileId),
    );
  }

  getTrashItemPath(poolRoot: string, userId: string, itemId: string): string {
    return this.resolveSafePath(
      poolRoot,
      '.trash',
      this.sanitizeSegment(userId),
      this.sanitizeSegment(itemId),
    );
  }

  /**
   * Purges all on-disk directories belonging to a deleted user across active
   * storage pools so reusing the username later can never expose orphaned files.
   */
  async purgeUserDirectories(userId: string, username: string): Promise<void> {
    const safeUserId = this.sanitizeSegment(userId);
    const safeUsername = this.sanitizeSegment(username);

    const pools = await this.prisma.storagePool.findMany({
      where: { isActive: true, isReadOnly: false },
    });

    const rootsToClean: Array<{ rootPath: string; markerFile: string }> =
      pools.map((p) => ({
        rootPath: path.resolve(p.mountPath),
        markerFile: p.markerFile,
      }));

    const demoRoot = path.resolve(
      (
        this.configService.get<string>('FMKAL_DEMO_STORAGE_DIR') ??
        DEFAULT_DEMO_STORAGE_DIR
      ).trim(),
    );
    if (
      !rootsToClean.some(
        (r) => r.rootPath.toLowerCase() === demoRoot.toLowerCase(),
      )
    ) {
      rootsToClean.push({ rootPath: demoRoot, markerFile: '.fmkal-mount' });
    }

    for (const pool of rootsToClean) {
      try {
        const markerPath = path.join(pool.rootPath, pool.markerFile);
        if (!(await this.pathExists(markerPath))) {
          continue;
        }
        const candidateDirs = [
          this.resolveSafePath(pool.rootPath, 'users', safeUsername),
          this.resolveSafePath(pool.rootPath, '.versions', safeUserId),
          this.resolveSafePath(pool.rootPath, '.trash', safeUserId),
          this.resolveSafePath(pool.rootPath, '.vault', safeUserId),
          this.resolveSafePath(pool.rootPath, '.thumbs', safeUserId),
          this.resolveSafePath(pool.rootPath, '.posters', safeUserId),
          this.resolveSafePath(pool.rootPath, '.covers', safeUserId),
        ];

        for (const dir of candidateDirs) {
          if (await this.pathExists(dir)) {
            await this.assertNoSymlinkEscape(pool.rootPath, dir);
            await fsp.rm(dir, { recursive: true, force: true });
          }
        }
      } catch (error) {
        this.logger.warn(
          `Failed cleaning disk directories for deleted user "${safeUsername}" in "${pool.rootPath}": ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  /**
   * Checks whether the user has enough quota for incomingBytes.
   * Super Admin (quotaBytes === null) is unlimited.
   */
  async assertQuotaAvailable(
    userId: string,
    incomingBytes: bigint | number,
  ): Promise<void> {
    const incoming = BigInt(incomingBytes);
    if (incoming <= 0n) {
      return;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { quotaBytes: true, usedBytes: true },
    });

    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    if (user.quotaBytes === null) {
      return;
    }

    if (user.usedBytes + incoming > user.quotaBytes) {
      throw new PayloadTooLargeException({
        code: 'QUOTA_EXCEEDED',
        messageKey: 'errors.quotaExceeded',
        details: {
          quotaBytes: user.quotaBytes.toString(),
          usedBytes: user.usedBytes.toString(),
          incomingBytes: incoming.toString(),
        },
      });
    }
  }

  /**
   * Atomically adjusts usedBytes for a user (clamped to >= 0).
   * Enforces quota ceiling when increasing usage.
   */
  async adjustUsedBytes(
    userId: string,
    deltaBytes: bigint | number,
  ): Promise<bigint> {
    const delta = BigInt(deltaBytes);
    if (delta === 0n) {
      const current = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { usedBytes: true },
      });
      return current?.usedBytes ?? 0n;
    }

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { quotaBytes: true, usedBytes: true },
      });

      if (!user) {
        throw new NotFoundException({
          code: 'USER_NOT_FOUND',
          messageKey: 'errors.userNotFound',
        });
      }

      let nextUsed = user.usedBytes + delta;
      if (nextUsed < 0n) {
        nextUsed = 0n;
      }

      if (delta > 0n && user.quotaBytes !== null && nextUsed > user.quotaBytes) {
        throw new PayloadTooLargeException({
          code: 'QUOTA_EXCEEDED',
          messageKey: 'errors.quotaExceeded',
          details: {
            quotaBytes: user.quotaBytes.toString(),
            usedBytes: user.usedBytes.toString(),
            incomingBytes: delta.toString(),
          },
        });
      }

      const updated = await tx.user.update({
        where: { id: userId },
        data: { usedBytes: nextUsed },
        select: { usedBytes: true },
      });

      return updated.usedBytes;
    });
  }

  /**
   * Blocks dangerous extensions for DEMO role (used on upload, rename, copy).
   */
  assertDemoFileNameAllowed(role: UserRole, filename: string): void {
    const cleanName = this.sanitizeSegment(filename);
    if (role !== UserRole.DEMO) {
      return;
    }

    const ext = path.extname(cleanName).toLowerCase();
    if ((DEMO_BLOCKED_EXTENSIONS as readonly string[]).includes(ext)) {
      throw new BadRequestException({
        code: 'DEMO_FILE_TYPE_BLOCKED',
        messageKey: 'errors.demoFileTypeBlocked',
        details: { extension: ext },
      });
    }
  }

  /**
   * Magic Bytes & Demo upload security validation.
   * For DEMO role, blocks dangerous extensions and executable/script magic bytes.
   */
  validateUploadSafety(
    role: UserRole,
    filename: string,
    buffer: Buffer,
  ): void {
    this.assertDemoFileNameAllowed(role, filename);

    if (role !== UserRole.DEMO) {
      return;
    }

    for (const signature of EXECUTABLE_SIGNATURES) {
      if (buffer.length >= signature.length) {
        let matched = true;
        for (let i = 0; i < signature.length; i += 1) {
          if (buffer[i] !== signature[i]) {
            matched = false;
            break;
          }
        }
        if (matched) {
          throw new BadRequestException({
            code: 'DEMO_EXECUTABLE_BLOCKED',
            messageKey: 'errors.demoExecutableBlocked',
          });
        }
      }
    }

    const headText = buffer
      .subarray(0, Math.min(buffer.length, 512))
      .toString('utf8')
      .trimStart()
      .toLowerCase();

    for (const forbiddenPrefix of DEMO_FORBIDDEN_TEXT_PREFIXES) {
      if (headText.startsWith(forbiddenPrefix)) {
        throw new BadRequestException({
          code: 'DEMO_EXECUTABLE_BLOCKED',
          messageKey: 'errors.demoExecutableBlocked',
        });
      }
    }
  }

  /**
   * Pixel-level image re-encoding for DEMO role uploads (strips EXIF, XMP,
   * IPTC metadata and any trailing polyglot payloads).
   */
  async sanitizeDemoImageIfApplicable(
    role: UserRole,
    filename: string,
    buffer: Buffer,
  ): Promise<Buffer> {
    if (role !== UserRole.DEMO) {
      return buffer;
    }

    const ext = path.extname(filename).toLowerCase();
    const detectedByMagic = this.detectImageFormatByMagic(buffer);

    if (!DEMO_REENCODE_IMAGE_EXTENSIONS.has(ext) && !detectedByMagic) {
      return buffer;
    }

    try {
      const isGif = ext === '.gif' || detectedByMagic === 'gif';
      const instance = sharp(buffer, {
        limitInputPixels: DEMO_IMAGE_MAX_INPUT_PIXELS,
        animated: isGif,
      });

      const metadata = await instance.metadata();
      const targetFormat = this.resolveReencodeFormat(ext, metadata.format);

      // .rotate() auto-orients pixels using EXIF; omitting .withMetadata() strips all EXIF/metadata
      const pipeline = instance.rotate();

      switch (targetFormat) {
        case 'jpeg':
          return await pipeline.jpeg({ quality: 88 }).toBuffer();
        case 'webp':
          return await pipeline.webp({ quality: 85 }).toBuffer();
        case 'gif':
          return await pipeline.gif().toBuffer();
        case 'png':
        default:
          return await pipeline.png({ compressionLevel: 6 }).toBuffer();
      }
    } catch {
      throw new BadRequestException({
        code: 'INVALID_IMAGE_PAYLOAD',
        messageKey: 'errors.demoFileTypeBlocked',
      });
    }
  }

  private detectImageFormatByMagic(
    buffer: Buffer,
  ): 'jpeg' | 'png' | 'webp' | 'gif' | null {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'jpeg';
    }
    if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return 'png';
    }
    if (
      buffer.length >= 6 &&
      buffer[0] === 0x47 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x38 &&
      (buffer[4] === 0x37 || buffer[4] === 0x39) &&
      buffer[5] === 0x61
    ) {
      return 'gif';
    }
    if (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'webp';
    }
    return null;
  }

  private resolveReencodeFormat(
    ext: string,
    sharpFormat?: string,
  ): 'jpeg' | 'png' | 'webp' | 'gif' {
    if (ext === '.jpg' || ext === '.jpeg') return 'jpeg';
    if (ext === '.png') return 'png';
    if (ext === '.webp') return 'webp';
    if (ext === '.gif') return 'gif';

    if (sharpFormat === 'jpeg' || sharpFormat === 'jpg') return 'jpeg';
    if (sharpFormat === 'webp') return 'webp';
    if (sharpFormat === 'gif') return 'gif';
    return 'png';
  }

  /**
   * ClamAV INSTREAM scanner hook.
   * Always active for DEMO uploads when CLAMAV_HOST is set, and active for ALL
   * users whenever CLAMAV_ENABLED=true. Fails closed on any non-OK response.
   */
  async scanWithClamAvIfConfigured(
    role: UserRole,
    buffer: Buffer,
    filename: string,
  ): Promise<void> {
    const enabledFlag =
      this.configService.get<string>('CLAMAV_ENABLED')?.trim().toLowerCase() ===
      'true';
    const host = this.configService.get<string>('CLAMAV_HOST')?.trim();
    const portRaw = this.configService.get<string>('CLAMAV_PORT')?.trim();

    if (role !== UserRole.DEMO && !enabledFlag) {
      return;
    }

    if (!host) {
      if (enabledFlag) {
        throw new ServiceUnavailableException({
          code: 'ANTIVIRUS_UNAVAILABLE',
          messageKey: 'errors.antivirusUnavailable',
        });
      }
      return;
    }

    const port = Number(portRaw ?? '3310');
    const result = await this.scanBufferViaClamd(host, port, buffer);
    if (result.infected) {
      this.logger.warn(
        `ClamAV rejected upload "${filename}" (role=${role}): ${result.signature ?? 'UNKNOWN'}`,
      );
      throw new BadRequestException({
        code: 'MALWARE_DETECTED',
        messageKey: 'errors.malwareDetected',
      });
    }
  }

  computeSha256(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
  }

  async computeFileSha256(filePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk: string | Buffer) => {
        hash.update(chunk);
      });
      stream.on('error', (err) => reject(err));
      stream.on('end', () => resolve(hash.digest('hex')));
    });
  }

  /**
   * Lists all configured StoragePools with real-time mount status and disk stats.
   */
  async listPoolsWithStats(): Promise<StoragePoolInfo[]> {
    const pools = await this.prisma.storagePool.findMany({
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });

    const results: StoragePoolInfo[] = [];

    for (const pool of pools) {
      const markerFile = pool.markerFile || DEFAULT_MARKER_FILE;
      const mounted = await this.isMountReady(pool.mountPath, markerFile);

      let totalBytes: string | null =
        pool.totalBytes !== null ? pool.totalBytes.toString() : null;
      let freeBytes: string | null =
        pool.freeBytes !== null ? pool.freeBytes.toString() : null;

      if (mounted) {
        try {
          const stats = await fsp.statfs(path.resolve(pool.mountPath));
          const bsize = BigInt(stats.bsize);
          totalBytes = (BigInt(stats.blocks) * bsize).toString();
          freeBytes = (BigInt(stats.bavail) * bsize).toString();
        } catch (error) {
          this.logger.warn(
            `Failed to statfs pool "${pool.slug}": ${error instanceof Error ? error.message : 'unknown error'}`,
          );
        }
      }

      results.push({
        id: pool.id,
        name: pool.name,
        slug: pool.slug,
        type: pool.type as StoragePoolType,
        mountPath: pool.mountPath,
        isDefault: pool.isDefault,
        isReadOnly: pool.isReadOnly,
        isActive: pool.isActive,
        mounted,
        totalBytes,
        freeBytes,
        assignedModules: pool.assignedModules,
      });
    }

    return results;
  }

  async ensureDirectory(rootDir: string, dirPath: string): Promise<void> {
    await this.assertNoSymlinkEscape(rootDir, dirPath);
    await fsp.mkdir(dirPath, { recursive: true });
  }

  async writeFileSafely(
    rootDir: string,
    targetPath: string,
    buffer: Buffer,
  ): Promise<void> {
    const parentDir = path.dirname(targetPath);
    await this.ensureDirectory(rootDir, parentDir);
    await this.assertNoSymlinkEscape(rootDir, targetPath);

    const tempPath = path.join(
      parentDir,
      `.fmkal-tmp-${randomBytes(8).toString('hex')}`,
    );
    await this.assertNoSymlinkEscape(rootDir, tempPath);

    try {
      await fsp.writeFile(tempPath, buffer);
      await fsp.rename(tempPath, targetPath);
    } catch (error) {
      await fsp.rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async copyFileSafely(
    rootDir: string,
    srcPath: string,
    destPath: string,
  ): Promise<void> {
    await this.assertNoSymlinkEscape(rootDir, srcPath);
    await this.ensureDirectory(rootDir, path.dirname(destPath));
    await this.assertNoSymlinkEscape(rootDir, destPath);
    await fsp.copyFile(srcPath, destPath);
  }

  async movePathSafely(
    rootDir: string,
    srcPath: string,
    destPath: string,
  ): Promise<void> {
    await this.assertNoSymlinkEscape(rootDir, srcPath);
    await this.ensureDirectory(rootDir, path.dirname(destPath));
    await this.assertNoSymlinkEscape(rootDir, destPath);

    try {
      await fsp.rename(srcPath, destPath);
    } catch (error) {
      const nodeErr = error as NodeJS.ErrnoException;
      if (nodeErr.code === 'EXDEV') {
        await fsp.cp(srcPath, destPath, { recursive: true });
        await fsp.rm(srcPath, { recursive: true, force: true });
        return;
      }
      throw error;
    }
  }

  async removePathSafely(rootDir: string, targetPath: string): Promise<void> {
    await this.assertNoSymlinkEscape(rootDir, targetPath);
    await fsp.rm(targetPath, { recursive: true, force: true });
  }

  async pathExists(targetPath: string): Promise<boolean> {
    try {
      await fsp.access(targetPath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  private scanBufferViaClamd(
    host: string,
    port: number,
    buffer: Buffer,
  ): Promise<{ infected: boolean; signature?: string }> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port });
      const chunks: Buffer[] = [];

      socket.setTimeout(15000);

      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < buffer.length; offset += chunkSize) {
          const slice = buffer.subarray(
            offset,
            Math.min(offset + chunkSize, buffer.length),
          );
          const lenBuf = Buffer.alloc(4);
          lenBuf.writeUInt32BE(slice.length, 0);
          socket.write(lenBuf);
          socket.write(slice);
        }
        const endBuf = Buffer.alloc(4, 0);
        socket.write(endBuf);
      });

      socket.on('data', (data: Buffer) => {
        chunks.push(data);
      });

      socket.on('end', () => {
        const response = Buffer.concat(chunks)
          .toString('utf8')
          .replace(/\0/g, '')
          .trim();
        if (response.endsWith('FOUND')) {
          resolve({ infected: true, signature: response });
        } else if (response.endsWith('OK')) {
          resolve({ infected: false });
        } else {
          this.logger.warn(
            `ClamAV returned unexpected non-OK response (fail-closed): "${response || '(empty)'}"`,
          );
          reject(
            new ServiceUnavailableException({
              code: 'ANTIVIRUS_SCAN_FAILED',
              messageKey: 'errors.antivirusUnavailable',
            }),
          );
        }
      });

      socket.on('timeout', () => {
        socket.destroy();
        reject(
          new ServiceUnavailableException({
            code: 'ANTIVIRUS_UNAVAILABLE',
            messageKey: 'errors.antivirusUnavailable',
          }),
        );
      });

      socket.on('error', () => {
        socket.destroy();
        reject(
          new ServiceUnavailableException({
            code: 'ANTIVIRUS_UNAVAILABLE',
            messageKey: 'errors.antivirusUnavailable',
          }),
        );
      });
    });
  }
}
