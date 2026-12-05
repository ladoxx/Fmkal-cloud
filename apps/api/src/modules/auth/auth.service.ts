import { randomInt } from 'crypto';
import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  UserRole,
  type AuthUserProfile,
  type LoginResponse,
  type ShareDiscoveryPolicy,
} from '@fmkal/shared';
import type { User } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisSecurityService } from '../../common/redis-security.service';
import { CryptoService } from '../security/crypto.service';
import { MailService } from '../security/mail.service';
import type {
  ForgotPasswordDto,
  LoginDto,
  ResetPasswordDto,
  Verify2faDto,
} from './dto/auth.dto';

export interface AuthRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AuthSessionResult {
  response: LoginResponse;
  refreshToken?: string;
  refreshTtlMs?: number;
}

export interface RefreshSessionResult {
  accessToken: string;
  user: AuthUserProfile;
  refreshToken: string;
  refreshTtlMs: number;
}

interface TwoFactorChallengePayload {
  sub: string;
  purpose: string;
  jti?: string;
}

export const REFRESH_COOKIE_NAME = 'fmkal_refresh_token';
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

const DEFAULT_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

@Injectable()
export class AuthService {
  private readonly accessTtl: string;
  private readonly refreshTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly crypto: CryptoService,
    private readonly redisSecurity: RedisSecurityService,
    private readonly mailService: MailService,
  ) {
    this.accessTtl = this.configService.get<string>('JWT_ACCESS_TTL', '15m');
    const rawRefreshTtl = this.configService.get<string>(
      'JWT_REFRESH_TTL',
      '7d',
    );
    this.refreshTtlMs = this.parseDurationMs(
      rawRefreshTtl,
      DEFAULT_REFRESH_TTL_MS,
    );
  }

  async login(
    dto: LoginDto,
    meta: AuthRequestMeta,
  ): Promise<AuthSessionResult> {
    const normalizedIdentifier = dto.identifier.trim().toLowerCase();

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [
          { username: normalizedIdentifier },
          { email: normalizedIdentifier },
        ],
      },
    });

    if (!user || !user.isActive) {
      await this.prisma.auditLog.create({
        data: {
          actorId: user?.id ?? null,
          action: 'LOGIN_FAILED',
          targetType: 'User',
          targetId: user?.id ?? null,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          metadata: {
            reason: user ? 'account_inactive' : 'user_not_found',
            identifier: normalizedIdentifier,
          },
        },
      });

      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        messageKey: 'auth.errors.invalidCredentials',
      });
    }

    const passwordValid = await this.crypto.verifySecret(
      user.passwordHash,
      dto.password,
    );

    if (!passwordValid) {
      await this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'LOGIN_FAILED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          metadata: {
            reason: 'invalid_password',
          },
        },
      });

      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        messageKey: 'auth.errors.invalidCredentials',
      });
    }

    if (user.totpEnabled) {
      const challengeJti = this.crypto.randomToken(16);
      await this.redisSecurity.register2faChallenge(challengeJti, user.id, 300);

      const challengeToken = await this.jwtService.signAsync(
        {
          sub: user.id,
          purpose: '2fa-challenge',
          jti: challengeJti,
        },
        { expiresIn: '5m' },
      );

      if (user.role !== UserRole.DEMO && user.email) {
        const emailCode = String(randomInt(100000, 1000000));
        await this.redisSecurity.storeEmailOtpCode(
          'login',
          challengeJti,
          this.crypto.sha256(emailCode),
          300,
        );
        void this.mailService.sendTemplatedEmail(
          user.email,
          'TWO_FACTOR_ALERT',
          {
            username: user.username,
            displayName: user.displayName,
            code: emailCode,
            ipAddress: meta.ipAddress ?? '—',
            userAgent: meta.userAgent ?? '—',
          },
        );
      }

      return {
        response: {
          requires2fa: true,
          challengeToken,
        },
      };
    }

    return this.createAuthenticatedSession(user, meta, 'LOGIN_SUCCESS');
  }

  async verify2fa(
    dto: Verify2faDto,
    meta: AuthRequestMeta,
  ): Promise<AuthSessionResult> {
    let payload: TwoFactorChallengePayload;
    try {
      payload = await this.jwtService.verifyAsync<TwoFactorChallengePayload>(
        dto.challengeToken,
      );
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    if (payload.purpose !== '2fa-challenge' || !payload.sub || !payload.jti) {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    const challengeActive = await this.redisSecurity.is2faChallengeActive(
      payload.jti,
      payload.sub,
    );
    if (!challengeActive) {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });

    if (!user || !user.isActive || !user.totpEnabled) {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    const normalizedCode = dto.code.trim();
    let codeAccepted = await this.redisSecurity.verifyAndConsumeEmailOtpCode(
      'login',
      payload.jti,
      this.crypto.sha256(normalizedCode),
    );

    if (!codeAccepted && user.totpSecretEnc) {
      try {
        const decryptedSecret = this.crypto.decryptText(user.totpSecretEnc);
        const matchedStep = this.crypto.verifyTotpCodeWithStep(
          decryptedSecret,
          normalizedCode,
        );
        if (
          matchedStep !== null &&
          (await this.redisSecurity.consumeTotpStep(user.id, matchedStep))
        ) {
          codeAccepted = true;
        }
      } catch {
        codeAccepted = false;
      }
    }

    if (!codeAccepted) {
      const failResult = await this.redisSecurity.record2faChallengeFailure(
        payload.jti,
      );
      await this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'LOGIN_2FA_FAILED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          metadata: {
            attempts: failResult.attempts,
            locked: failResult.locked,
          },
        },
      });

      throw new UnauthorizedException({
        code: failResult.locked
          ? 'CHALLENGE_LOCKED'
          : 'INVALID_2FA_CODE',
        messageKey: failResult.locked
          ? 'auth.errors.invalidChallengeToken'
          : 'auth.errors.invalid2faCode',
      });
    }

    const challengeConsumed = await this.redisSecurity.consume2faChallenge(
      payload.jti,
      user.id,
    );
    if (!challengeConsumed) {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    return this.createAuthenticatedSession(user, meta, 'LOGIN_2FA_SUCCESS');
  }

  async resend2faCode(
    challengeToken: string,
    meta: AuthRequestMeta,
  ): Promise<{ sent: boolean }> {
    let payload: TwoFactorChallengePayload;
    try {
      payload = await this.jwtService.verifyAsync<TwoFactorChallengePayload>(
        challengeToken,
      );
    } catch {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    if (payload.purpose !== '2fa-challenge' || !payload.sub || !payload.jti) {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    const challengeActive = await this.redisSecurity.is2faChallengeActive(
      payload.jti,
      payload.sub,
    );
    if (!challengeActive) {
      throw new UnauthorizedException({
        code: 'INVALID_CHALLENGE_TOKEN',
        messageKey: 'auth.errors.invalidChallengeToken',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
    });
    if (!user || !user.isActive || !user.totpEnabled || user.role === UserRole.DEMO || !user.email) {
      return { sent: false };
    }

    const emailCode = String(randomInt(100000, 1000000));
    await this.redisSecurity.storeEmailOtpCode(
      'login',
      payload.jti,
      this.crypto.sha256(emailCode),
      300,
    );

    const result = await this.mailService.sendTemplatedEmail(
      user.email,
      'TWO_FACTOR_ALERT',
      {
        username: user.username,
        displayName: user.displayName,
        code: emailCode,
        ipAddress: meta.ipAddress ?? '—',
        userAgent: meta.userAgent ?? '—',
      },
    );

    return { sent: result.sent };
  }

  async refresh(
    rawRefreshToken: string | undefined,
    meta: AuthRequestMeta,
  ): Promise<RefreshSessionResult> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException({
        code: 'MISSING_REFRESH_TOKEN',
        messageKey: 'auth.errors.sessionExpired',
      });
    }

    const tokenHash = this.crypto.sha256(rawRefreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      include: { user: true },
    });

    if (!session) {
      // Reuse detection: check if this token was previously rotated
      const rotated = await this.redisSecurity.lookupRotatedRefreshToken(
        tokenHash,
      );
      if (rotated) {
        await this.prisma.session.updateMany({
          where: { id: rotated.sessionId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await this.prisma.auditLog.create({
          data: {
            actorId: rotated.userId,
            action: 'REFRESH_TOKEN_REUSE_DETECTED',
            targetType: 'Session',
            targetId: rotated.sessionId,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
          },
        });
      }

      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        messageKey: 'auth.errors.sessionExpired',
      });
    }

    if (
      session.revokedAt !== null ||
      session.expiresAt.getTime() <= Date.now() ||
      !session.user.isActive
    ) {
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        messageKey: 'auth.errors.sessionExpired',
      });
    }

    const nextRawRefreshToken = this.crypto.randomToken(48);
    const nextRefreshTokenHash = this.crypto.sha256(nextRawRefreshToken);
    const nextExpiresAt = new Date(Date.now() + this.refreshTtlMs);

    // Atomic rotation: ensure the session still holds the exact presented hash and is not revoked
    const rotatedResult = await this.prisma.session.updateMany({
      where: {
        id: session.id,
        refreshTokenHash: tokenHash,
        revokedAt: null,
      },
      data: {
        refreshTokenHash: nextRefreshTokenHash,
        expiresAt: nextExpiresAt,
        ipAddress: meta.ipAddress ?? session.ipAddress,
        userAgent: meta.userAgent ?? session.userAgent,
      },
    });

    if (rotatedResult.count !== 1) {
      await this.prisma.session.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.prisma.auditLog.create({
        data: {
          actorId: session.userId,
          action: 'REFRESH_TOKEN_REUSE_DETECTED',
          targetType: 'Session',
          targetId: session.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        messageKey: 'auth.errors.sessionExpired',
      });
    }

    await this.redisSecurity.recordRotatedRefreshToken(
      tokenHash,
      session.id,
      session.userId,
      Math.ceil(this.refreshTtlMs / 1000),
    );

    const accessToken = await this.signAccessToken(session.user, session.id);

    return {
      accessToken,
      user: this.toAuthUserProfile(session.user),
      refreshToken: nextRawRefreshToken,
      refreshTtlMs: this.refreshTtlMs,
    };
  }

  async logout(
    rawRefreshToken: string | undefined,
    meta: AuthRequestMeta,
  ): Promise<void> {
    if (!rawRefreshToken) {
      return;
    }

    const tokenHash = this.crypto.sha256(rawRefreshToken);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      select: { id: true, userId: true, revokedAt: true },
    });

    if (session && session.revokedAt === null) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { revokedAt: new Date() },
      });

      await this.prisma.auditLog.create({
        data: {
          actorId: session.userId,
          action: 'LOGOUT',
          targetType: 'Session',
          targetId: session.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });
    }
  }

  async getMe(userId: string): Promise<AuthUserProfile> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    return this.toAuthUserProfile(user);
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
    meta: AuthRequestMeta,
  ): Promise<{ requested: boolean }> {
    const normalized = dto.identifier.trim().toLowerCase();
    const user = await this.prisma.user.findFirst({
      where: {
        isActive: true,
        OR: [{ username: normalized }, { email: normalized }],
      },
      select: {
        id: true,
        username: true,
        displayName: true,
        email: true,
        role: true,
      },
    });

    // Always return generic success to prevent account enumeration; never reset DEMO account
    if (!user || user.role === UserRole.DEMO || !user.email) {
      return { requested: true };
    }

    const rawToken = this.crypto.randomToken(12);
    const tokenHash = this.crypto.sha256(rawToken);
    await this.redisSecurity.registerPasswordResetToken(tokenHash, user.id, 900);

    const domain =
      this.configService.get<string>('FMKAL_DOMAIN')?.trim() || 'cloud.fmkal.com';
    const resetUrl = `https://${domain}/?resetToken=${encodeURIComponent(rawToken)}`;

    void this.mailService.sendTemplatedEmail(user.email, 'PASSWORD_RESET', {
      username: user.username,
      displayName: user.displayName,
      code: rawToken,
      resetUrl,
      ipAddress: meta.ipAddress ?? '—',
      userAgent: meta.userAgent ?? '—',
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: user.id,
        action: 'PASSWORD_RESET_REQUESTED',
        targetType: 'User',
        targetId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    return { requested: true };
  }

  async resetPassword(
    dto: ResetPasswordDto,
    meta: AuthRequestMeta,
  ): Promise<{ reset: boolean }> {
    const tokenHash = this.crypto.sha256(dto.token.trim());
    const userId = await this.redisSecurity.consumePasswordResetToken(tokenHash);
    if (!userId) {
      throw new BadRequestException({
        code: 'INVALID_RESET_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isActive: true, role: true },
    });

    if (!user || !user.isActive || user.role === UserRole.DEMO) {
      throw new BadRequestException({
        code: 'INVALID_RESET_TOKEN',
        messageKey: 'auth.errors.invalidToken',
      });
    }

    const nextHash = await this.crypto.hashSecret(dto.newPassword);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: nextHash },
      }),
      this.prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'PASSWORD_RESET_COMPLETED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    return { reset: true };
  }

  private async createAuthenticatedSession(
    user: User,
    meta: AuthRequestMeta,
    auditAction: 'LOGIN_SUCCESS' | 'LOGIN_2FA_SUCCESS',
  ): Promise<AuthSessionResult> {
    const rawRefreshToken = this.crypto.randomToken(48);
    const refreshTokenHash = this.crypto.sha256(rawRefreshToken);
    const expiresAt = new Date(Date.now() + this.refreshTtlMs);
    const now = new Date();

    const [session, updatedUser] = await this.prisma.$transaction([
      this.prisma.session.create({
        data: {
          userId: user.id,
          refreshTokenHash,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          deviceName: this.deriveDeviceName(meta.userAgent),
          expiresAt,
        },
      }),
      this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: now },
      }),
    ]);

    await this.prisma.auditLog.create({
      data: {
        actorId: user.id,
        action: auditAction,
        targetType: 'Session',
        targetId: session.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      },
    });

    const accessToken = await this.signAccessToken(updatedUser, session.id);

    if (updatedUser.role !== UserRole.DEMO && updatedUser.email) {
      void this.mailService.sendTemplatedEmail(updatedUser.email, 'LOGIN_ALERT', {
        username: updatedUser.username,
        displayName: updatedUser.displayName,
        ipAddress: meta.ipAddress ?? '—',
        userAgent: meta.userAgent ?? '—',
      });
    }

    return {
      response: {
        requires2fa: false,
        accessToken,
        user: this.toAuthUserProfile(updatedUser),
      },
      refreshToken: rawRefreshToken,
      refreshTtlMs: this.refreshTtlMs,
    };
  }

  private async signAccessToken(user: User, sessionId: string): Promise<string> {
    return this.jwtService.signAsync(
      {
        sub: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        sessionId,
        purpose: 'access',
      },
      { expiresIn: this.accessTtl },
    );
  }

  private toAuthUserProfile(user: User): AuthUserProfile {
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      displayName: user.displayName,
      avatarPath: user.avatarPath,
      role: user.role as UserRole,
      quotaBytes: user.quotaBytes !== null ? user.quotaBytes.toString() : null,
      usedBytes: user.usedBytes.toString(),
      totpEnabled: user.totpEnabled,
      locale: user.locale,
      themeId: user.themeId,
      discoveryPolicy: user.discoveryPolicy as ShareDiscoveryPolicy,
      enabledModules: user.enabledModules,
      subscriptionPlan: user.subscriptionPlan as AuthUserProfile['subscriptionPlan'],
      lastLoginAt: user.lastLoginAt ? user.lastLoginAt.toISOString() : null,
    };
  }

  private deriveDeviceName(userAgent: string | null): string {
    if (!userAgent) {
      return 'Unknown Device';
    }
    const ua = userAgent.toLowerCase();
    let os = 'Unknown OS';
    if (ua.includes('windows')) os = 'Windows';
    else if (ua.includes('mac os') || ua.includes('macintosh')) os = 'macOS';
    else if (ua.includes('android')) os = 'Android';
    else if (ua.includes('iphone') || ua.includes('ipad')) os = 'iOS';
    else if (ua.includes('linux')) os = 'Linux';

    let browser = 'Browser';
    if (ua.includes('edg/')) browser = 'Edge';
    else if (ua.includes('chrome/')) browser = 'Chrome';
    else if (ua.includes('firefox/')) browser = 'Firefox';
    else if (ua.includes('safari/')) browser = 'Safari';

    return `${browser} on ${os}`;
  }

  private parseDurationMs(value: string, fallbackMs: number): number {
    const match = /^(\d+)([smhd])$/i.exec(value.trim());
    if (!match) {
      return fallbackMs;
    }
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    switch (unit) {
      case 's':
        return amount * 1000;
      case 'm':
        return amount * 60 * 1000;
      case 'h':
        return amount * 60 * 60 * 1000;
      case 'd':
        return amount * 24 * 60 * 60 * 1000;
      default:
        return fallbackMs;
    }
  }
}
