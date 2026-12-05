import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  UserRole,
  type ChangePasswordRequest,
  type SecurityAuditItem,
  type SessionInfo,
  type TotpSetupResponse,
} from '@fmkal/shared';
import { randomInt } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisSecurityService } from '../../common/redis-security.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { CryptoService } from './crypto.service';
import { MailService } from './mail.service';

export interface SecurityRequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

const SECURITY_AUDIT_ACTIONS: string[] = [
  'LOGIN_SUCCESS',
  'LOGIN_FAILED',
  'LOGIN_2FA_SUCCESS',
  'LOGIN_2FA_FAILED',
  'LOGOUT',
  'PASSWORD_CHANGED',
  'TOTP_ENABLED',
  'TOTP_DISABLED',
  'SESSION_REVOKED',
  'ADMIN_APPROVAL_FAILED',
  'SYSTEM_INITIALIZED',
];

@Injectable()
export class SecurityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly mailService: MailService,
    private readonly redisSecurity: RedisSecurityService,
  ) {}

  async listSessions(currentUser: AuthenticatedUser): Promise<SessionInfo[]> {
    const now = new Date();
    const isDemo = currentUser.role === UserRole.DEMO;
    const sessions = await this.prisma.session.findMany({
      where: {
        userId: currentUser.sub,
        ...(isDemo ? { id: currentUser.sessionId } : {}),
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
    });

    return sessions.map((session) => ({
      id: session.id,
      deviceName: isDemo
        ? 'Demo Session'
        : (session.deviceName ?? 'Unknown Device'),
      ipAddress: isDemo ? 'hidden' : (session.ipAddress ?? 'unknown'),
      userAgent: isDemo ? '' : (session.userAgent ?? ''),
      createdAt: session.createdAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      isCurrent: session.id === currentUser.sessionId,
    }));
  }

  async revokeSession(
    currentUser: AuthenticatedUser,
    sessionId: string,
    meta: SecurityRequestMeta,
  ): Promise<{ revoked: boolean; sessionId: string }> {
    if (
      currentUser.role === UserRole.DEMO &&
      sessionId !== currentUser.sessionId
    ) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }

    const session = await this.prisma.session.findFirst({
      where: {
        id: sessionId,
        userId: currentUser.sub,
      },
      select: { id: true, revokedAt: true },
    });

    if (!session) {
      throw new NotFoundException({
        code: 'SESSION_NOT_FOUND',
        messageKey: 'security.errors.sessionNotFound',
      });
    }

    if (session.revokedAt === null) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { revokedAt: new Date() },
      });

      await this.prisma.auditLog.create({
        data: {
          actorId: currentUser.sub,
          action: 'SESSION_REVOKED',
          targetType: 'Session',
          targetId: session.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      });
    }

    return { revoked: true, sessionId: session.id };
  }

  async getLoginHistory(
    currentUser: AuthenticatedUser,
  ): Promise<SecurityAuditItem[]> {
    const isDemo = currentUser.role === UserRole.DEMO;
    const logs = await this.prisma.auditLog.findMany({
      where: {
        actorId: currentUser.sub,
        action: { in: SECURITY_AUDIT_ACTIONS },
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        action: true,
        ipAddress: true,
        userAgent: true,
        approvedByMasterPin: true,
        createdAt: true,
      },
    });

    return logs.map((log) => ({
      id: log.id,
      action: log.action,
      ipAddress: isDemo ? null : log.ipAddress,
      userAgent: isDemo ? null : log.userAgent,
      approvedByMasterPin: log.approvedByMasterPin,
      createdAt: log.createdAt.toISOString(),
    }));
  }

  async changePassword(
    currentUser: AuthenticatedUser,
    dto: ChangePasswordRequest,
    meta: SecurityRequestMeta,
  ): Promise<{ changed: boolean }> {
    this.assertNotDemo(currentUser);

    if (dto.currentPassword === dto.newPassword) {
      throw new BadRequestException({
        code: 'PASSWORD_UNCHANGED',
        messageKey: 'security.errors.passwordUnchanged',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: { id: true, passwordHash: true, isActive: true },
    });

    if (!user || !user.isActive) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    const currentValid = await this.crypto.verifySecret(
      user.passwordHash,
      dto.currentPassword,
    );

    if (!currentValid) {
      throw new UnauthorizedException({
        code: 'INVALID_CURRENT_PASSWORD',
        messageKey: 'security.errors.invalidCurrentPassword',
      });
    }

    const newPasswordHash = await this.crypto.hashSecret(dto.newPassword);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: newPasswordHash },
      }),
      this.prisma.session.updateMany({
        where: {
          userId: user.id,
          id: { not: currentUser.sessionId },
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'PASSWORD_CHANGED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    return { changed: true };
  }

  async setupTotp(
    currentUser: AuthenticatedUser,
    meta?: SecurityRequestMeta,
  ): Promise<TotpSetupResponse> {
    this.assertNotDemo(currentUser);

    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: {
        id: true,
        username: true,
        displayName: true,
        email: true,
        totpEnabled: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    if (user.totpEnabled) {
      throw new BadRequestException({
        code: 'TOTP_ALREADY_ENABLED',
        messageKey: 'security.errors.totpAlreadyEnabled',
      });
    }

    const secret = this.crypto.generateTotpSecret();
    const encryptedSecret = this.crypto.encryptText(secret);
    const otpauthUrl = this.crypto.buildOtpAuthUrl(
      secret,
      user.email,
      'FMKAL Cloud',
    );

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        totpSecretEnc: encryptedSecret,
        totpEnabled: false,
      },
    });

    const emailCode = String(randomInt(100000, 1000000));
    await this.redisSecurity.storeEmailOtpCode(
      'setup',
      user.id,
      this.crypto.sha256(emailCode),
      600,
    );

    let emailSent = false;
    if (user.email) {
      try {
        const res = await this.mailService.sendTemplatedEmail(
          user.email,
          'TWO_FACTOR_ALERT',
          {
            username: user.username,
            displayName: user.displayName,
            code: emailCode,
            ipAddress: meta?.ipAddress ?? '—',
            userAgent: meta?.userAgent ?? '—',
          },
        );
        emailSent = res.sent;
      } catch {
        emailSent = false;
      }
    }

    return {
      secret,
      otpauthUrl,
      emailSent,
      maskedEmail: this.maskEmail(user.email),
    };
  }

  async sendDisable2faCode(
    currentUser: AuthenticatedUser,
    meta?: SecurityRequestMeta,
  ): Promise<{ emailSent: boolean; maskedEmail: string }> {
    this.assertNotDemo(currentUser);

    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: {
        id: true,
        username: true,
        displayName: true,
        email: true,
        totpEnabled: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    if (!user.totpEnabled) {
      throw new BadRequestException({
        code: 'TOTP_NOT_ENABLED',
        messageKey: 'security.errors.totpNotEnabled',
      });
    }

    const emailCode = String(randomInt(100000, 1000000));
    await this.redisSecurity.storeEmailOtpCode(
      'disable',
      user.id,
      this.crypto.sha256(emailCode),
      600,
    );

    let emailSent = false;
    if (user.email) {
      try {
        const res = await this.mailService.sendTemplatedEmail(
          user.email,
          'TWO_FACTOR_ALERT',
          {
            username: user.username,
            displayName: user.displayName,
            code: emailCode,
            ipAddress: meta?.ipAddress ?? '—',
            userAgent: meta?.userAgent ?? '—',
          },
        );
        emailSent = res.sent;
      } catch {
        emailSent = false;
      }
    }

    return {
      emailSent,
      maskedEmail: this.maskEmail(user.email),
    };
  }

  async enableTotp(
    currentUser: AuthenticatedUser,
    code: string,
    meta: SecurityRequestMeta,
  ): Promise<{ totpEnabled: boolean }> {
    this.assertNotDemo(currentUser);

    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: { id: true, totpEnabled: true, totpSecretEnc: true },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    if (user.totpEnabled) {
      throw new BadRequestException({
        code: 'TOTP_ALREADY_ENABLED',
        messageKey: 'security.errors.totpAlreadyEnabled',
      });
    }

    const normalizedCode = code.trim();
    let verified = await this.redisSecurity.verifyAndConsumeEmailOtpCode(
      'setup',
      user.id,
      this.crypto.sha256(normalizedCode),
    );

    if (!verified && user.totpSecretEnc) {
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
          verified = true;
        }
      } catch {
        verified = false;
      }
    }

    if (!verified) {
      throw new UnauthorizedException({
        code: 'INVALID_2FA_CODE',
        messageKey: 'auth.errors.invalid2faCode',
      });
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { totpEnabled: true },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'TOTP_ENABLED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    return { totpEnabled: true };
  }

  async disableTotp(
    currentUser: AuthenticatedUser,
    code: string,
    password: string | undefined,
    meta: SecurityRequestMeta,
  ): Promise<{ totpEnabled: boolean }> {
    this.assertNotDemo(currentUser);

    const user = await this.prisma.user.findUnique({
      where: { id: currentUser.sub },
      select: {
        id: true,
        passwordHash: true,
        totpEnabled: true,
        totpSecretEnc: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        messageKey: 'auth.errors.unauthorized',
      });
    }

    if (!user.totpEnabled || !user.totpSecretEnc) {
      throw new BadRequestException({
        code: 'TOTP_NOT_ENABLED',
        messageKey: 'security.errors.totpNotEnabled',
      });
    }

    if (!password || password.length === 0) {
      throw new UnauthorizedException({
        code: 'INVALID_CURRENT_PASSWORD',
        messageKey: 'security.errors.invalidCurrentPassword',
      });
    }

    const passwordValid = await this.crypto.verifySecret(
      user.passwordHash,
      password,
    );
    if (!passwordValid) {
      throw new UnauthorizedException({
        code: 'INVALID_CURRENT_PASSWORD',
        messageKey: 'security.errors.invalidCurrentPassword',
      });
    }

    const normalizedCode = code.trim();
    let verified = await this.redisSecurity.verifyAndConsumeEmailOtpCode(
      'disable',
      user.id,
      this.crypto.sha256(normalizedCode),
    );

    if (!verified && user.totpSecretEnc) {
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
          verified = true;
        }
      } catch {
        verified = false;
      }
    }

    if (!verified) {
      throw new UnauthorizedException({
        code: 'INVALID_2FA_CODE',
        messageKey: 'auth.errors.invalid2faCode',
      });
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          totpEnabled: false,
          totpSecretEnc: null,
        },
      }),
      this.prisma.auditLog.create({
        data: {
          actorId: user.id,
          action: 'TOTP_DISABLED',
          targetType: 'User',
          targetId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
      }),
    ]);

    return { totpEnabled: false };
  }

  private maskEmail(email: string): string {
    const trimmed = (email || '').trim();
    const atIdx = trimmed.indexOf('@');
    if (atIdx <= 1) {
      return trimmed;
    }
    const local = trimmed.slice(0, atIdx);
    const domain = trimmed.slice(atIdx);
    const visible = local.slice(0, Math.min(2, local.length));
    return `${visible}***${domain}`;
  }

  private assertNotDemo(currentUser: AuthenticatedUser): void {
    if (currentUser.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }
  }
}
