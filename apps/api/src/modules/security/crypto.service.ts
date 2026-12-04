import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const AES_ALGORITHM = 'aes-256-gcm';
const AES_IV_LENGTH = 12;
const AES_AUTH_TAG_LENGTH = 16;
const CIPHER_VERSION = 'v1';
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;

@Injectable()
export class CryptoService {
  private readonly logger = new Logger(CryptoService.name);
  private readonly encryptionKey: Buffer;

  constructor(private readonly configService: ConfigService) {
    const rawKey = this.configService.get<string>('APP_ENCRYPTION_KEY')?.trim();
    const nodeEnv = this.configService.get<string>('NODE_ENV', 'development');

    if (!rawKey) {
      if (nodeEnv === 'production') {
        throw new Error(
          'APP_ENCRYPTION_KEY environment variable is required in production',
        );
      }
      const ephemeral = randomBytes(32);
      this.encryptionKey = createHash('sha256').update(ephemeral).digest();
      this.logger.warn(
        'APP_ENCRYPTION_KEY is not set; using an ephemeral per-process encryption key for non-production mode.',
      );
    } else {
      this.encryptionKey = createHash('sha256').update(rawKey, 'utf8').digest();
    }
  }

  async hashSecret(plain: string): Promise<string> {
    return argon2.hash(plain, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });
  }

  async verifySecret(hash: string, plain: string): Promise<boolean> {
    if (!hash || !plain) {
      return false;
    }
    try {
      return await argon2.verify(hash, plain);
    } catch {
      return false;
    }
  }

  encryptText(plain: string): string {
    const iv = randomBytes(AES_IV_LENGTH);
    const cipher = createCipheriv(AES_ALGORITHM, this.encryptionKey, iv);
    const encrypted = Buffer.concat([
      cipher.update(plain, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return [
      CIPHER_VERSION,
      iv.toString('base64'),
      authTag.toString('base64'),
      encrypted.toString('base64'),
    ].join(':');
  }

  decryptText(cipherText: string): string {
    const parts = cipherText.split(':');
    if (parts.length !== 4 || parts[0] !== CIPHER_VERSION) {
      throw new Error('Invalid encrypted payload format');
    }

    const iv = Buffer.from(parts[1], 'base64');
    const authTag = Buffer.from(parts[2], 'base64');
    const encrypted = Buffer.from(parts[3], 'base64');

    if (iv.length !== AES_IV_LENGTH || authTag.length !== AES_AUTH_TAG_LENGTH) {
      throw new Error('Invalid encrypted payload parameters');
    }

    const decipher = createDecipheriv(AES_ALGORITHM, this.encryptionKey, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }

  sha256(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  randomToken(bytes = 32): string {
    return randomBytes(bytes).toString('hex');
  }

  generateTotpSecret(): string {
    const buffer = randomBytes(20);
    return this.base32Encode(buffer);
  }

  buildOtpAuthUrl(
    secret: string,
    label: string,
    issuer = 'FMKAL Cloud',
  ): string {
    const encodedIssuer = encodeURIComponent(issuer);
    const encodedLabel = encodeURIComponent(label);
    return `otpauth://totp/${encodedIssuer}:${encodedLabel}?secret=${secret}&issuer=${encodedIssuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
  }

  verifyTotpCode(secret: string, code: string): boolean {
    return this.verifyTotpCodeWithStep(secret, code) !== null;
  }

  /**
   * Verifies a 6-digit TOTP code and returns the matched 30-second counter step
   * so callers can enforce monotonic single-use consumption against replay attacks.
   */
  verifyTotpCodeWithStep(secret: string, code: string): number | null {
    const normalizedCode = code.trim();
    if (!/^\d{6}$/.test(normalizedCode)) {
      return null;
    }

    let keyBuffer: Buffer;
    try {
      keyBuffer = this.base32Decode(secret);
    } catch {
      return null;
    }

    if (keyBuffer.length === 0) {
      return null;
    }

    const currentCounter = Math.floor(Date.now() / 1000 / TOTP_STEP_SECONDS);
    const providedBuffer = Buffer.from(normalizedCode, 'utf8');
    let matchedStep: number | null = null;

    for (let offset = -TOTP_WINDOW; offset <= TOTP_WINDOW; offset += 1) {
      const candidateStep = currentCounter + offset;
      const expectedCode = this.generateHotp(
        keyBuffer,
        BigInt(candidateStep),
      );
      const expectedBuffer = Buffer.from(expectedCode, 'utf8');
      if (
        expectedBuffer.length === providedBuffer.length &&
        timingSafeEqual(expectedBuffer, providedBuffer)
      ) {
        matchedStep = candidateStep;
      }
    }

    return matchedStep;
  }

  private generateHotp(secretKey: Buffer, counter: bigint): string {
    const counterBuffer = Buffer.alloc(8);
    counterBuffer.writeBigUInt64BE(counter);

    const hmac = createHmac('sha1', secretKey).update(counterBuffer).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binaryCode =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);

    const otp = binaryCode % 10 ** TOTP_DIGITS;
    return otp.toString().padStart(TOTP_DIGITS, '0');
  }

  private base32Encode(buffer: Buffer): string {
    let bits = 0;
    let value = 0;
    let output = '';

    for (const byte of buffer) {
      value = (value << 8) | byte;
      bits += 8;

      while (bits >= 5) {
        output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }

    if (bits > 0) {
      output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }

    return output;
  }

  private base32Decode(input: string): Buffer {
    const cleaned = input.toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];

    for (const char of cleaned) {
      const idx = BASE32_ALPHABET.indexOf(char);
      if (idx === -1) {
        throw new Error('Invalid Base32 character');
      }
      value = (value << 5) | idx;
      bits += 5;

      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }

    return Buffer.from(bytes);
  }
}
