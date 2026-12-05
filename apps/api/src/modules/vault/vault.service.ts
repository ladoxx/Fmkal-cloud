import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  UserRole,
  type PasswordEntryDto,
  type VaultFileItemDto,
  type VaultStatusResponse,
  type VaultUnlockResponse,
} from '@fmkal/shared';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
} from 'crypto';
import * as fsp from 'fs/promises';
import { promisify } from 'util';

const scryptAsync = promisify(scrypt);
import { RedisSecurityService } from '../../common/redis-security.service';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { CryptoService } from '../security/crypto.service';
import { StorageEngineService } from '../storage/storage-engine.service';
import type {
  CreatePasswordEntryDto,
  UpdatePasswordEntryDto,
  VaultSetupDto,
  VaultUnlockDto,
} from './dto/vault.dto';

export interface VaultRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface DecryptedVaultDownload {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
}

interface VaultSessionPayload {
  sub: string;
  sid?: string;
  jti?: string;
  purpose: string;
  wk: string;
}

interface UnlockAttemptState {
  failures: number;
  lockoutStage: number;
  lockedUntilMs: number;
  lastAttemptMs: number;
}

const VAULT_SESSION_TTL_SEC = 15 * 60; // 15 minutes
const AES_ALGORITHM = 'aes-256-gcm';
const AES_IV_LENGTH = 12;
const AES_AUTH_TAG_LENGTH = 16;
const VAULT_KEY_LENGTH = 32;
const MAX_UNLOCK_FAILURES = 5;
const LOCKOUT_DURATIONS_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000] as const;

@Injectable()
export class VaultService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly crypto: CryptoService,
    private readonly storageEngine: StorageEngineService,
    private readonly configService: ConfigService,
    private readonly redisSecurity: RedisSecurityService,
  ) {}

  private getVaultJwtSecret(): string {
    const dedicated = this.configService.get<string>('JWT_VAULT_SECRET')?.trim();
    if (dedicated && dedicated.length >= 32) {
      return dedicated;
    }
    const base =
      this.configService.get<string>('JWT_ACCESS_SECRET')?.trim() ||
      'fmkal-vault-fallback';
    return createHash('sha256').update(`${base}:fmkal-vault-v2`).digest('hex');
  }

  private async assertNotRateLimited(key: string): Promise<void> {
    const state = await this.redisSecurity.getJson<UnlockAttemptState>(
      `fmkal:vault:lock:${key}`,
    );
    if (!state) {
      return;
    }
    const now = Date.now();
    if (state.lockedUntilMs > now) {
      throw new HttpException(
        {
          code: 'VAULT_RATE_LIMITED',
          messageKey: 'vault.errors.rateLimited',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (now - state.lastAttemptMs > 60 * 60_000) {
      await this.redisSecurity.deleteSecurityKey(`fmkal:vault:lock:${key}`);
    }
  }

  private async recordUnlockFailure(key: string): Promise<void> {
    const now = Date.now();
    const redisKey = `fmkal:vault:lock:${key}`;
    const prev = (await this.redisSecurity.getJson<UnlockAttemptState>(
      redisKey,
    )) ?? {
      failures: 0,
      lockoutStage: 0,
      lockedUntilMs: 0,
      lastAttemptMs: now,
    };
    const nextFailures = prev.failures + 1;
    if (nextFailures >= MAX_UNLOCK_FAILURES) {
      const duration =
        LOCKOUT_DURATIONS_MS[
          Math.min(prev.lockoutStage, LOCKOUT_DURATIONS_MS.length - 1)
        ];
      await this.redisSecurity.setJson(
        redisKey,
        {
          failures: 0,
          lockoutStage: prev.lockoutStage + 1,
          lockedUntilMs: now + duration,
          lastAttemptMs: now,
        },
        Math.ceil(duration / 1000) + 3600,
      );
    } else {
      await this.redisSecurity.setJson(
        redisKey,
        {
          ...prev,
          failures: nextFailures,
          lastAttemptMs: now,
        },
        3600,
      );
    }
  }

  // ==========================================================================
  // VAULT STATUS, SETUP & UNLOCK
  // ==========================================================================

  async getStatus(user: AuthenticatedUser): Promise<VaultStatusResponse> {
    this.assertNotDemo(user);

    const config = await this.prisma.userVaultConfig.findUnique({
      where: { userId: user.sub },
      select: { id: true },
    });

    return { configured: config !== null };
  }

  async setupVault(
    user: AuthenticatedUser,
    dto: VaultSetupDto,
    meta: VaultRequestMeta,
  ): Promise<VaultStatusResponse> {
    this.assertNotDemo(user);

    const existing = await this.prisma.userVaultConfig.findUnique({
      where: { userId: user.sub },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException({
        code: 'VAULT_ALREADY_CONFIGURED',
        messageKey: 'vault.errors.alreadyConfigured',
      });
    }

    const pinHash = await this.crypto.hashSecret(dto.pin);
    const keySalt = this.crypto.randomToken(32);

    await this.prisma.$transaction([
      this.prisma.userVaultConfig.create({
        data: {
          userId: user.sub,
          pinHash,
          keySalt,
        },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'VAULT_CONFIGURED',
          targetType: 'UserVaultConfig',
          targetId: user.sub,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    return { configured: true };
  }

  async unlockVault(
    user: AuthenticatedUser,
    dto: VaultUnlockDto,
    meta: VaultRequestMeta,
  ): Promise<VaultUnlockResponse> {
    this.assertNotDemo(user);

    const rateKey = `${user.sub}:${meta.ipAddress ?? 'local'}`;
    await this.assertNotRateLimited(rateKey);

    const config = await this.prisma.userVaultConfig.findUnique({
      where: { userId: user.sub },
      select: { pinHash: true, keySalt: true },
    });

    if (!config) {
      throw new BadRequestException({
        code: 'VAULT_NOT_CONFIGURED',
        messageKey: 'vault.errors.notConfigured',
      });
    }

    const pinValid = await this.crypto.verifySecret(config.pinHash, dto.pin);
    if (!pinValid) {
      await this.recordUnlockFailure(rateKey);
      await this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'VAULT_UNLOCK_FAILED',
          targetType: 'UserVaultConfig',
          targetId: user.sub,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });

      throw new ForbiddenException({
        code: 'VAULT_INVALID_PIN',
        messageKey: 'vault.errors.invalidPin',
      });
    }

    await this.redisSecurity.deleteSecurityKey(`fmkal:vault:lock:${rateKey}`);

    const derivedKey = (await scryptAsync(
      dto.pin,
      config.keySalt,
      VAULT_KEY_LENGTH,
    )) as Buffer;
    const wrappedKey = this.crypto.encryptText(derivedKey.toString('base64'));
    derivedKey.fill(0);

    const vaultToken = await this.jwtService.signAsync(
      {
        sub: user.sub,
        sid: user.sessionId,
        jti: randomUUID(),
        purpose: 'vault-session',
        wk: wrappedKey,
      },
      {
        secret: this.getVaultJwtSecret(),
        expiresIn: `${VAULT_SESSION_TTL_SEC}s`,
      },
    );

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'VAULT_UNLOCKED',
        targetType: 'UserVaultConfig',
        targetId: user.sub,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return {
      vaultToken,
      expiresInSec: VAULT_SESSION_TTL_SEC,
    };
  }

  async lockVault(
    user: AuthenticatedUser,
    vaultTokenHeader: string | undefined,
    meta: VaultRequestMeta,
  ): Promise<{ locked: boolean }> {
    this.assertNotDemo(user);
    const token = vaultTokenHeader?.trim();
    if (token) {
      try {
        const payload = await this.jwtService.verifyAsync<VaultSessionPayload>(
          token,
          { secret: this.getVaultJwtSecret() },
        );
        if (payload.jti) {
          await this.redisSecurity.setJson(
            `fmkal:vault:revoked:${payload.jti}`,
            true,
            VAULT_SESSION_TTL_SEC,
          );
        }
      } catch {
        // Token already expired or invalid — treat as locked
      }
    }

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'VAULT_LOCKED',
        targetType: 'UserVaultConfig',
        targetId: user.sub,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { locked: true };
  }

  async resolveVaultKey(
    user: AuthenticatedUser,
    vaultTokenHeader: string | undefined,
  ): Promise<Buffer> {
    this.assertNotDemo(user);

    const token = vaultTokenHeader?.trim();
    if (!token) {
      throw new UnauthorizedException({
        code: 'VAULT_LOCKED',
        messageKey: 'vault.errors.locked',
      });
    }

    let payload: VaultSessionPayload;
    try {
      payload = await this.jwtService.verifyAsync<VaultSessionPayload>(token, {
        secret: this.getVaultJwtSecret(),
      });
    } catch {
      throw new UnauthorizedException({
        code: 'VAULT_SESSION_EXPIRED',
        messageKey: 'vault.errors.sessionExpired',
      });
    }

    const isRevoked = payload.jti
      ? Boolean(
          await this.redisSecurity.getJson<boolean>(
            `fmkal:vault:revoked:${payload.jti}`,
          ),
        )
      : false;

    if (
      payload.purpose !== 'vault-session' ||
      payload.sub !== user.sub ||
      (payload.sid && payload.sid !== user.sessionId) ||
      isRevoked ||
      typeof payload.wk !== 'string' ||
      payload.wk.length === 0
    ) {
      throw new UnauthorizedException({
        code: 'VAULT_SESSION_INVALID',
        messageKey: 'vault.errors.sessionExpired',
      });
    }

    try {
      const keyBase64 = this.crypto.decryptText(payload.wk);
      const key = Buffer.from(keyBase64, 'base64');
      if (key.length !== VAULT_KEY_LENGTH) {
        throw new Error('Invalid vault key length');
      }
      return key;
    } catch {
      throw new UnauthorizedException({
        code: 'VAULT_SESSION_INVALID',
        messageKey: 'vault.errors.sessionExpired',
      });
    }
  }

  // ==========================================================================
  // PRIVATE VAULT FILES (AES-256-GCM ON DISK UNDER <pool>/.vault/<userId>/)
  // ==========================================================================

  async listVaultFiles(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
  ): Promise<VaultFileItemDto[]> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    vaultKey.fill(0);

    const files = await this.prisma.fileItem.findMany({
      where: {
        ownerId: user.sub,
        isVaultItem: true,
        isTrashed: false,
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        mimeType: true,
        sizeBytes: true,
        createdAt: true,
      },
    });

    return files.map((file) => ({
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      createdAt: file.createdAt.toISOString(),
    }));
  }

  async uploadVaultFiles(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
    files: Express.Multer.File[],
    meta: VaultRequestMeta,
  ): Promise<VaultFileItemDto[]> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    try {
      if (!files || files.length === 0) {
        throw new BadRequestException({
          code: 'NO_FILES_UPLOADED',
          messageKey: 'errors.noFilesUploaded',
        });
      }

      const pool = await this.storageEngine.resolveStorageRoot(user.role, {
        requireWritable: true,
      });

      const overheadPerFile = BigInt(AES_IV_LENGTH + AES_AUTH_TAG_LENGTH);
      let totalEncryptedBytes = 0n;
      for (const file of files) {
        totalEncryptedBytes += BigInt(file.buffer.length) + overheadPerFile;
      }

      await this.storageEngine.assertQuotaAvailable(
        user.sub,
        totalEncryptedBytes,
      );

      const safeUserId = this.storageEngine.sanitizeSegment(user.sub);
      const uploaded: VaultFileItemDto[] = [];

      for (const file of files) {
        const safeName = this.storageEngine.sanitizeSegment(file.originalname);
        const storedFileName = `${randomUUID()}.enc`;
        const relativePath = `.vault/${safeUserId}/${storedFileName}`;
        const absPath = this.storageEngine.resolveSafePath(
          pool.rootPath,
          '.vault',
          safeUserId,
          storedFileName,
        );

        await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, absPath);

        const plainBuffer = file.path
          ? await fsp.readFile(file.path)
          : file.buffer;
        let encryptedBuffer: Buffer;
        try {
          encryptedBuffer = this.encryptBufferWithVaultKey(
            plainBuffer,
            vaultKey,
            `${user.sub}:file`,
          );
        } finally {
          plainBuffer.fill(0);
          if (file.path) {
            await fsp.unlink(file.path).catch(() => undefined);
          }
        }
        const sizeBytes = BigInt(encryptedBuffer.length);
        const sha256Hash = this.storageEngine.computeSha256(encryptedBuffer);

        await this.storageEngine.writeFileSafely(
          pool.rootPath,
          absPath,
          encryptedBuffer,
        );

        let quotaAdjusted = false;
        try {
          await this.storageEngine.adjustUsedBytes(user.sub, sizeBytes);
          quotaAdjusted = true;

          const created = await this.prisma.fileItem.create({
            data: {
              ownerId: user.sub,
              storagePoolId: pool.poolId,
              folderId: null,
              name: safeName,
              relativePath,
              mimeType: file.mimetype || 'application/octet-stream',
              sizeBytes,
              sha256Hash,
              isVaultItem: true,
            },
            select: {
              id: true,
              name: true,
              mimeType: true,
              sizeBytes: true,
              createdAt: true,
            },
          });

          await this.prisma.auditLog.create({
            data: {
              actorId: user.sub,
              action: 'VAULT_FILE_UPLOADED',
              targetType: 'FileItem',
              targetId: created.id,
              ipAddress: meta.ipAddress,
              userAgent: meta.userAgent,
              metadata: { sizeBytes: sizeBytes.toString() },
            },
          });

          uploaded.push({
            id: created.id,
            name: created.name,
            mimeType: created.mimeType,
            sizeBytes: created.sizeBytes.toString(),
            createdAt: created.createdAt.toISOString(),
          });
        } catch (error) {
          if (quotaAdjusted) {
            await this.storageEngine
              .adjustUsedBytes(user.sub, -sizeBytes)
              .catch(() => undefined);
          }
          await this.storageEngine
            .removePathSafely(pool.rootPath, absPath)
            .catch(() => undefined);
          throw error;
        }
      }

      return uploaded;
    } finally {
      vaultKey.fill(0);
    }
  }

  async downloadVaultFile(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
    fileId: string,
    meta: VaultRequestMeta,
  ): Promise<DecryptedVaultDownload> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    try {
      const file = await this.prisma.fileItem.findFirst({
        where: {
          id: fileId,
          ownerId: user.sub,
          isVaultItem: true,
          isTrashed: false,
        },
        select: {
          id: true,
          name: true,
          mimeType: true,
          relativePath: true,
          storagePoolId: true,
        },
      });

      if (!file) {
        throw new NotFoundException({
          code: 'VAULT_FILE_NOT_FOUND',
          messageKey: 'vault.errors.fileNotFound',
        });
      }

      const pool = await this.storageEngine.resolveStorageRoot(user.role, {
        storagePoolId: file.storagePoolId,
      });

      const absPath = this.storageEngine.resolveSafePath(
        pool.rootPath,
        file.relativePath,
      );
      await this.storageEngine.assertNoSymlinkEscape(pool.rootPath, absPath);

      const exists = await this.storageEngine.pathExists(absPath);
      if (!exists) {
        throw new NotFoundException({
          code: 'VAULT_FILE_NOT_FOUND',
          messageKey: 'vault.errors.fileNotFound',
        });
      }

      const encryptedBuffer = await fsp.readFile(absPath);
      let plainBuffer: Buffer;
      try {
        plainBuffer = this.decryptBufferWithVaultKey(encryptedBuffer, vaultKey);
      } catch {
        throw new UnauthorizedException({
          code: 'VAULT_DECRYPT_FAILED',
          messageKey: 'vault.errors.decryptFailed',
        });
      }

      await this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'VAULT_FILE_DOWNLOADED',
          targetType: 'FileItem',
          targetId: file.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });

      return {
        buffer: plainBuffer,
        fileName: file.name,
        mimeType: file.mimeType,
      };
    } finally {
      vaultKey.fill(0);
    }
  }

  async deleteVaultFile(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
    fileId: string,
    meta: VaultRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    vaultKey.fill(0);

    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        ownerId: user.sub,
        isVaultItem: true,
      },
      select: {
        id: true,
        relativePath: true,
        storagePoolId: true,
        sizeBytes: true,
      },
    });

    if (!file) {
      throw new NotFoundException({
        code: 'VAULT_FILE_NOT_FOUND',
        messageKey: 'vault.errors.fileNotFound',
      });
    }

    const pool = await this.storageEngine.resolveStorageRoot(user.role, {
      storagePoolId: file.storagePoolId,
      requireWritable: true,
    });

    const absPath = this.storageEngine.resolveSafePath(
      pool.rootPath,
      file.relativePath,
    );
    await this.storageEngine.removePathSafely(pool.rootPath, absPath);

    await this.prisma.fileItem.delete({ where: { id: file.id } });
    await this.storageEngine.adjustUsedBytes(user.sub, -file.sizeBytes);

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'VAULT_FILE_DELETED',
        targetType: 'FileItem',
        targetId: file.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { deleted: true, id: file.id };
  }

  // ==========================================================================
  // PASSWORD VAULT (USER-KEY AES-256-GCM ENCRYPTED SECRETS)
  // ==========================================================================

  async listPasswords(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
  ): Promise<PasswordEntryDto[]> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    try {
      const entries = await this.prisma.passwordVaultEntry.findMany({
        where: { ownerId: user.sub },
        orderBy: { updatedAt: 'desc' },
      });

      return entries.map((entry) => {
        const safeDecrypt = (enc: string, field: string): string => {
          try {
            return this.decryptTextWithVaultKey(
              enc,
              vaultKey,
              `${user.sub}:pwd:${field}`,
            );
          } catch {
            return '[decryption-error]';
          }
        };
        return {
          id: entry.id,
          title: entry.title,
          url: entry.url,
          username: safeDecrypt(entry.usernameEnc, 'username'),
          password: safeDecrypt(entry.passwordEnc, 'password'),
          notes: entry.notesEnc ? safeDecrypt(entry.notesEnc, 'notes') : null,
          category: entry.category,
          createdAt: entry.createdAt.toISOString(),
          updatedAt: entry.updatedAt.toISOString(),
        };
      });
    } finally {
      vaultKey.fill(0);
    }
  }

  async createPassword(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
    dto: CreatePasswordEntryDto,
    meta: VaultRequestMeta,
  ): Promise<PasswordEntryDto> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    try {
      const safeUrl = this.sanitizeHttpUrl(dto.url);
      const usernameEnc = this.encryptTextWithVaultKey(
        dto.username,
        vaultKey,
        `${user.sub}:pwd:username`,
      );
      const passwordEnc = this.encryptTextWithVaultKey(
        dto.password,
        vaultKey,
        `${user.sub}:pwd:password`,
      );
      const notesEnc =
        typeof dto.notes === 'string' && dto.notes.length > 0
          ? this.encryptTextWithVaultKey(
              dto.notes,
              vaultKey,
              `${user.sub}:pwd:notes`,
            )
          : null;

      const created = await this.prisma.passwordVaultEntry.create({
        data: {
          ownerId: user.sub,
          title: dto.title.trim(),
          url: safeUrl,
          usernameEnc,
          passwordEnc,
          notesEnc,
          category: dto.category?.trim() || 'general',
        },
      });

      await this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'PASSWORD_ENTRY_CREATED',
          targetType: 'PasswordVaultEntry',
          targetId: created.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });

      return {
        id: created.id,
        title: created.title,
        url: created.url,
        username: dto.username,
        password: dto.password,
        notes:
          typeof dto.notes === 'string' && dto.notes.length > 0
            ? dto.notes
            : null,
        category: created.category,
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    } finally {
      vaultKey.fill(0);
    }
  }

  async updatePassword(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
    entryId: string,
    dto: UpdatePasswordEntryDto,
    meta: VaultRequestMeta,
  ): Promise<PasswordEntryDto> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    try {
      const existing = await this.prisma.passwordVaultEntry.findFirst({
        where: { id: entryId, ownerId: user.sub },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'PASSWORD_ENTRY_NOT_FOUND',
          messageKey: 'vault.errors.passwordEntryNotFound',
        });
      }

      const nextUrl =
        dto.url !== undefined ? this.sanitizeHttpUrl(dto.url) : existing.url;

      const nextUsernameEnc =
        dto.username !== undefined
          ? this.encryptTextWithVaultKey(dto.username, vaultKey)
          : existing.usernameEnc;

      const nextPasswordEnc =
        dto.password !== undefined
          ? this.encryptTextWithVaultKey(dto.password, vaultKey)
          : existing.passwordEnc;

      const nextNotesEnc =
        dto.notes !== undefined
          ? typeof dto.notes === 'string' && dto.notes.length > 0
            ? this.encryptTextWithVaultKey(dto.notes, vaultKey)
            : null
          : existing.notesEnc;

      const updated = await this.prisma.passwordVaultEntry.update({
        where: { id: existing.id },
        data: {
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          url: nextUrl,
          usernameEnc: nextUsernameEnc,
          passwordEnc: nextPasswordEnc,
          notesEnc: nextNotesEnc,
          ...(dto.category !== undefined
            ? { category: dto.category.trim() || 'general' }
            : {}),
        },
      });

      await this.prisma.auditLog.create({
        data: {
          actorId: user.sub,
          action: 'PASSWORD_ENTRY_UPDATED',
          targetType: 'PasswordVaultEntry',
          targetId: updated.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });

      return {
        id: updated.id,
        title: updated.title,
        url: updated.url,
        username: this.decryptTextWithVaultKey(updated.usernameEnc, vaultKey),
        password: this.decryptTextWithVaultKey(updated.passwordEnc, vaultKey),
        notes: updated.notesEnc
          ? this.decryptTextWithVaultKey(updated.notesEnc, vaultKey)
          : null,
        category: updated.category,
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      };
    } finally {
      vaultKey.fill(0);
    }
  }

  async deletePassword(
    user: AuthenticatedUser,
    vaultToken: string | undefined,
    entryId: string,
    meta: VaultRequestMeta,
  ): Promise<{ deleted: boolean; id: string }> {
    const vaultKey = await this.resolveVaultKey(user, vaultToken);
    vaultKey.fill(0);

    const existing = await this.prisma.passwordVaultEntry.findFirst({
      where: { id: entryId, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'PASSWORD_ENTRY_NOT_FOUND',
        messageKey: 'vault.errors.passwordEntryNotFound',
      });
    }

    await this.prisma.passwordVaultEntry.delete({ where: { id: existing.id } });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.sub,
        action: 'PASSWORD_ENTRY_DELETED',
        targetType: 'PasswordVaultEntry',
        targetId: existing.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { deleted: true, id: existing.id };
  }

  // ==========================================================================
  // PRIVATE CRYPTO & VALIDATION HELPERS
  // ==========================================================================

  private assertNotDemo(user: AuthenticatedUser): void {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }
  }

  private sanitizeHttpUrl(rawUrl: string | null | undefined): string | null {
    if (rawUrl === undefined || rawUrl === null) {
      return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return null;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_URL',
        messageKey: 'vault.errors.invalidUrl',
      });
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException({
        code: 'INVALID_URL_PROTOCOL',
        messageKey: 'vault.errors.invalidUrl',
      });
    }

    return parsed.toString();
  }

  private encryptBufferWithVaultKey(
    plain: Buffer,
    key: Buffer,
    aad?: string,
  ): Buffer {
    const iv = randomBytes(AES_IV_LENGTH);
    const cipher = createCipheriv(AES_ALGORITHM, key, iv);
    if (aad) {
      cipher.setAAD(Buffer.from(aad, 'utf8'));
    }
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([iv, authTag, ciphertext]);
  }

  private decryptBufferWithVaultKey(
    encrypted: Buffer,
    key: Buffer,
    aad?: string,
  ): Buffer {
    if (encrypted.length < AES_IV_LENGTH + AES_AUTH_TAG_LENGTH) {
      throw new Error('Encrypted payload is truncated');
    }

    const iv = encrypted.subarray(0, AES_IV_LENGTH);
    const authTag = encrypted.subarray(
      AES_IV_LENGTH,
      AES_IV_LENGTH + AES_AUTH_TAG_LENGTH,
    );
    const ciphertext = encrypted.subarray(AES_IV_LENGTH + AES_AUTH_TAG_LENGTH);

    const runDecrypt = (useAad: boolean): Buffer => {
      const decipher = createDecipheriv(AES_ALGORITHM, key, iv);
      if (useAad && aad) {
        decipher.setAAD(Buffer.from(aad, 'utf8'));
      }
      decipher.setAuthTag(authTag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    };

    if (aad) {
      try {
        return runDecrypt(true);
      } catch {
        return runDecrypt(false);
      }
    }
    return runDecrypt(false);
  }

  private encryptTextWithVaultKey(
    plain: string,
    key: Buffer,
    aad?: string,
  ): string {
    return this.encryptBufferWithVaultKey(
      Buffer.from(plain, 'utf8'),
      key,
      aad,
    ).toString('base64');
  }

  private decryptTextWithVaultKey(
    encoded: string,
    key: Buffer,
    aad?: string,
  ): string {
    const raw = Buffer.from(encoded, 'base64');
    return this.decryptBufferWithVaultKey(raw, key, aad).toString('utf8');
  }
}
