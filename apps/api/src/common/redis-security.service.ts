import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ThrottlerStorage } from '@nestjs/throttler';
import Redis from 'ioredis';

interface MemoryEntry {
  value: string;
  expiresAt: number;
}

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

const CHALLENGE_MAX_FAILED_ATTEMPTS = 5;
const TOTP_STEP_TTL_SEC = 180;

@Injectable()
export class RedisSecurityService implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(RedisSecurityService.name);
  private redis: Redis | null = null;
  private redisReady = false;
  private readonly memoryStore = new Map<string, MemoryEntry>();

  constructor(private readonly configService: ConfigService) {
    const redisUrl = this.configService.get<string>('REDIS_URL')?.trim();
    if (redisUrl) {
      try {
        const client = new Redis(redisUrl, {
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          lazyConnect: true,
          retryStrategy: (times) => Math.min(times * 500, 10_000),
        });
        client.on('ready', () => {
          this.redisReady = true;
        });
        client.on('error', (err) => {
          if (this.redisReady) {
            this.logger.warn(
              `Redis security store degraded to in-memory fallback: ${err.message}`,
            );
          }
          this.redisReady = false;
        });
        client.on('close', () => {
          this.redisReady = false;
        });
        void client.connect().catch(() => {
          this.redisReady = false;
        });
        this.redis = client;
      } catch {
        this.redis = null;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      try {
        await this.redis.quit();
      } catch {
        this.redis.disconnect();
      }
    }
  }

  /**
   * ThrottlerStorage implementation backed by Redis (with in-memory fallback).
   */
  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const prefixedKey = `fmkal:throttle:${throttlerName}:${key}`;
    const blockKey = `${prefixedKey}:blocked`;
    const ttlMs = Math.max(1000, ttl);
    const blockMs = Math.max(0, blockDuration);

    if (this.redis && this.redisReady) {
      try {
        const existingBlockPttl = await this.redis.pttl(blockKey);
        if (existingBlockPttl > 0) {
          const hitsRaw = await this.redis.get(prefixedKey);
          const totalHits = hitsRaw ? Number.parseInt(hitsRaw, 10) || limit : limit;
          const pttl = await this.redis.pttl(prefixedKey);
          return {
            totalHits,
            timeToExpire: Math.ceil(Math.max(pttl, existingBlockPttl) / 1000),
            isBlocked: true,
            timeToBlockExpire: Math.ceil(existingBlockPttl / 1000),
          };
        }

        const totalHits = await this.redis.incr(prefixedKey);
        let pttl = await this.redis.pttl(prefixedKey);
        if (totalHits === 1 || pttl < 0) {
          await this.redis.pexpire(prefixedKey, ttlMs);
          pttl = ttlMs;
        }

        let isBlocked = false;
        let timeToBlockExpire = 0;
        if (totalHits > limit && blockMs > 0) {
          await this.redis.set(blockKey, '1', 'PX', blockMs);
          isBlocked = true;
          timeToBlockExpire = Math.ceil(blockMs / 1000);
        }

        return {
          totalHits,
          timeToExpire: Math.ceil(Math.max(pttl, 1000) / 1000),
          isBlocked,
          timeToBlockExpire,
        };
      } catch {
        // Fall through to in-memory store
      }
    }

    return this.incrementMemory(prefixedKey, blockKey, ttlMs, limit, blockMs);
  }

  /**
   * Prevents TOTP replay within the 90s validity window atomically via Redis Lua
   * by ensuring each accepted 30-second counter step is strictly greater than
   * the user's last accepted step.
   */
  async consumeTotpStep(userId: string, step: number): Promise<boolean> {
    const key = `fmkal:totp:last_step:${userId}`;
    if (this.redis) {
      try {
        const lua = `
          local cur = redis.call('GET', KEYS[1])
          local nextStep = tonumber(ARGV[1])
          if cur and tonumber(cur) >= nextStep then
            return 0
          end
          redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
          return 1
        `;
        const res = await this.redis.eval(
          lua,
          1,
          key,
          String(step),
          String(TOTP_STEP_TTL_SEC),
        );
        return Number(res) === 1;
      } catch {
        // Fallback to get/set below if Redis eval fails
      }
    }

    const existingRaw = await this.getString(key);
    if (existingRaw !== null) {
      const lastStep = Number.parseInt(existingRaw, 10);
      if (Number.isFinite(lastStep) && step <= lastStep) {
        return false;
      }
    }
    await this.setString(key, String(step), TOTP_STEP_TTL_SEC);
    return true;
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.getString(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, value: unknown, ttlSec: number): Promise<void> {
    await this.setString(key, JSON.stringify(value), ttlSec);
  }

  async deleteSecurityKey(key: string): Promise<void> {
    await this.deleteKey(key);
  }

  /**
   * Registers a single-use 2FA challenge token ID (`jti`) so it can be locked
   * after repeated failed attempts and invalidated immediately on success.
   */
  async register2faChallenge(
    jti: string,
    userId: string,
    ttlSec = 300,
  ): Promise<void> {
    await this.setString(`fmkal:2fa:challenge:${jti}`, userId, ttlSec);
    await this.setString(`fmkal:2fa:challenge_fails:${jti}`, '0', ttlSec);
  }

  async is2faChallengeActive(jti: string, userId: string): Promise<boolean> {
    const owner = await this.getString(`fmkal:2fa:challenge:${jti}`);
    return owner === userId;
  }

  async record2faChallengeFailure(
    jti: string,
    maxAttempts = CHALLENGE_MAX_FAILED_ATTEMPTS,
  ): Promise<{ locked: boolean; attempts: number }> {
    const failKey = `fmkal:2fa:challenge_fails:${jti}`;
    const attempts = await this.incrWithTtl(failKey, 300);
    if (attempts >= maxAttempts) {
      await this.deleteKey(`fmkal:2fa:challenge:${jti}`);
      return { locked: true, attempts };
    }
    return { locked: false, attempts };
  }

  async consume2faChallenge(jti: string, userId: string): Promise<boolean> {
    const key = `fmkal:2fa:challenge:${jti}`;
    if (this.redis && this.redisReady) {
      try {
        const script = `
          local v = redis.call('GET', KEYS[1])
          if v == ARGV[1] then
            redis.call('DEL', KEYS[1])
            return 1
          end
          return 0
        `;
        const res = await this.redis.eval(script, 1, key, userId);
        await this.deleteKey(`fmkal:2fa:challenge_fails:${jti}`);
        return Number(res) === 1;
      } catch {
        // Fallback below
      }
    }

    const owner = this.getMemory(key);
    if (owner !== userId) {
      return false;
    }
    this.memoryStore.delete(key);
    this.memoryStore.delete(`fmkal:2fa:challenge_fails:${jti}`);
    return true;
  }

  /**
   * Records a recently rotated refresh token hash so if an attacker or stale
   * client replays the old token, reuse detection can revoke the session.
   */
  async recordRotatedRefreshToken(
    oldTokenHash: string,
    sessionId: string,
    userId: string,
    ttlSec: number,
  ): Promise<void> {
    const safeTtl = Math.max(60, Math.min(ttlSec, 7 * 24 * 3600));
    await this.setString(
      `fmkal:refresh:rotated:${oldTokenHash}`,
      JSON.stringify({ sessionId, userId }),
      safeTtl,
    );
  }

  async lookupRotatedRefreshToken(
    tokenHash: string,
  ): Promise<{ sessionId: string; userId: string } | null> {
    const raw = await this.getString(`fmkal:refresh:rotated:${tokenHash}`);
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as { sessionId?: string; userId?: string };
      if (parsed.sessionId && parsed.userId) {
        return { sessionId: parsed.sessionId, userId: parsed.userId };
      }
      return null;
    } catch {
      return null;
    }
  }

  /**
   * Stores a single-use password reset token hash mapped to a userId (default 15m TTL).
   */
  async registerPasswordResetToken(
    tokenHash: string,
    userId: string,
    ttlSec = 900,
  ): Promise<void> {
    await this.setString(`fmkal:pwreset:${tokenHash}`, userId, ttlSec);
  }

  async consumePasswordResetToken(tokenHash: string): Promise<string | null> {
    const key = `fmkal:pwreset:${tokenHash}`;
    if (this.redis && this.redisReady) {
      try {
        const script = `
          local v = redis.call('GET', KEYS[1])
          if v then
            redis.call('DEL', KEYS[1])
            return v
          end
          return nil
        `;
        const res = await this.redis.eval(script, 1, key);
        return typeof res === 'string' && res.length > 0 ? res : null;
      } catch {
        // Fallback below
      }
    }

    const userId = this.getMemory(key);
    if (!userId) {
      return null;
    }
    this.memoryStore.delete(key);
    return userId;
  }

  /**
   * Stores a single-use device pairing code hash mapped to a userId (default 5m TTL).
   */
  async registerDevicePairingCode(
    codeHash: string,
    userId: string,
    ttlSec = 300,
  ): Promise<void> {
    await this.setString(`fmkal:device:pair:${codeHash}`, userId, ttlSec);
  }

  async consumeDevicePairingCode(codeHash: string): Promise<string | null> {
    const key = `fmkal:device:pair:${codeHash}`;
    if (this.redis && this.redisReady) {
      try {
        const script = `
          local v = redis.call('GET', KEYS[1])
          if v then
            redis.call('DEL', KEYS[1])
            return v
          end
          return nil
        `;
        const res = await this.redis.eval(script, 1, key);
        return typeof res === 'string' && res.length > 0 ? res : null;
      } catch {
        // Fallback below
      }
    }

    const userId = this.getMemory(key);
    if (!userId) {
      return null;
    }
    this.memoryStore.delete(key);
    return userId;
  }

  /**
   * Stores a single-use hashed 6-digit email OTP code (for 2FA setup, login, or disable).
   */
  async storeEmailOtpCode(
    scope: 'setup' | 'login' | 'disable',
    keyId: string,
    codeHash: string,
    ttlSec = 600,
  ): Promise<void> {
    await this.setString(`fmkal:2fa:email_otp:${scope}:${keyId}`, codeHash, ttlSec);
  }

  async verifyAndConsumeEmailOtpCode(
    scope: 'setup' | 'login' | 'disable',
    keyId: string,
    codeHash: string,
  ): Promise<boolean> {
    const key = `fmkal:2fa:email_otp:${scope}:${keyId}`;
    if (this.redis && this.redisReady) {
      try {
        const script = `
          local v = redis.call('GET', KEYS[1])
          if v == ARGV[1] then
            redis.call('DEL', KEYS[1])
            return 1
          end
          return 0
        `;
        const res = await this.redis.eval(script, 1, key, codeHash);
        return Number(res) === 1;
      } catch {
        // Fallback below
      }
    }

    const stored = this.getMemory(key);
    if (!stored || stored !== codeHash) {
      return false;
    }
    this.memoryStore.delete(key);
    return true;
  }

  private async getString(key: string): Promise<string | null> {
    if (this.redis && this.redisReady) {
      try {
        return await this.redis.get(key);
      } catch {
        // Fallback below
      }
    }
    return this.getMemory(key);
  }

  private async setString(
    key: string,
    value: string,
    ttlSec: number,
  ): Promise<void> {
    if (this.redis && this.redisReady) {
      try {
        await this.redis.set(key, value, 'EX', Math.max(1, Math.ceil(ttlSec)));
        return;
      } catch {
        // Fallback below
      }
    }
    this.setMemory(key, value, Math.max(1, ttlSec) * 1000);
  }

  private async deleteKey(key: string): Promise<void> {
    if (this.redis && this.redisReady) {
      try {
        await this.redis.del(key);
      } catch {
        // Ignore
      }
    }
    this.memoryStore.delete(key);
  }

  private async incrWithTtl(key: string, ttlSec: number): Promise<number> {
    if (this.redis && this.redisReady) {
      try {
        const val = await this.redis.incr(key);
        if (val === 1) {
          await this.redis.expire(key, Math.max(1, Math.ceil(ttlSec)));
        }
        return val;
      } catch {
        // Fallback below
      }
    }
    const existing = this.getMemory(key);
    const next = (existing ? Number.parseInt(existing, 10) || 0 : 0) + 1;
    this.setMemory(key, String(next), ttlSec * 1000);
    return next;
  }

  private getMemory(key: string): string | null {
    const entry = this.memoryStore.get(key);
    if (!entry) {
      return null;
    }
    if (Date.now() >= entry.expiresAt) {
      this.memoryStore.delete(key);
      return null;
    }
    return entry.value;
  }

  private setMemory(key: string, value: string, ttlMs: number): void {
    if (this.memoryStore.size > 10_000) {
      const now = Date.now();
      for (const [k, v] of this.memoryStore) {
        if (now >= v.expiresAt) {
          this.memoryStore.delete(k);
        }
      }
    }
    this.memoryStore.set(key, {
      value,
      expiresAt: Date.now() + ttlMs,
    });
  }

  private incrementMemory(
    prefixedKey: string,
    blockKey: string,
    ttlMs: number,
    limit: number,
    blockMs: number,
  ): ThrottlerStorageRecord {
    const now = Date.now();
    const blockEntry = this.memoryStore.get(blockKey);
    if (blockEntry && now < blockEntry.expiresAt) {
      const hitEntry = this.memoryStore.get(prefixedKey);
      const totalHits = hitEntry
        ? Number.parseInt(hitEntry.value, 10) || limit
        : limit;
      return {
        totalHits,
        timeToExpire: Math.ceil(
          Math.max((hitEntry?.expiresAt ?? now) - now, blockEntry.expiresAt - now) /
            1000,
        ),
        isBlocked: true,
        timeToBlockExpire: Math.ceil((blockEntry.expiresAt - now) / 1000),
      };
    }

    const existing = this.memoryStore.get(prefixedKey);
    let totalHits = 1;
    let expiresAt = now + ttlMs;
    if (existing && now < existing.expiresAt) {
      totalHits = (Number.parseInt(existing.value, 10) || 0) + 1;
      expiresAt = existing.expiresAt;
    }
    this.memoryStore.set(prefixedKey, {
      value: String(totalHits),
      expiresAt,
    });

    let isBlocked = false;
    let timeToBlockExpire = 0;
    if (totalHits > limit && blockMs > 0) {
      this.memoryStore.set(blockKey, {
        value: '1',
        expiresAt: now + blockMs,
      });
      isBlocked = true;
      timeToBlockExpire = Math.ceil(blockMs / 1000);
    }

    return {
      totalHits,
      timeToExpire: Math.ceil(Math.max(expiresAt - now, 1000) / 1000),
      isBlocked,
      timeToBlockExpire,
    };
  }
}
