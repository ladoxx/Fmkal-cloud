import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from '../security/crypto.service';

export interface MailAuditMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  async sendNotificationEmail(
    to: string,
    subject: string,
    text: string,
  ): Promise<boolean> {
    const config = await this.prisma.smtpConfig.findUnique({
      where: { id: 'default' },
    });

    if (
      !config ||
      !config.isEnabled ||
      !config.host.trim() ||
      !config.fromEmail.trim()
    ) {
      return false;
    }

    try {
      const transporter = this.createTransporter(config);
      const fromHeader = this.formatFromHeader(
        config.fromName,
        config.fromEmail,
      );

      await transporter.sendMail({
        from: fromHeader,
        to,
        subject,
        text,
      });

      return true;
    } catch (error) {
      this.logger.warn(
        `Failed to send notification email to "${to}": ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return false;
    }
  }

  async sendTestEmail(
    toEmail: string,
    actorId: string,
    meta: MailAuditMeta,
  ): Promise<{ sent: boolean; toEmail: string }> {
    const config = await this.prisma.smtpConfig.findUnique({
      where: { id: 'default' },
    });

    if (
      !config ||
      !config.isEnabled ||
      !config.host.trim() ||
      !config.fromEmail.trim()
    ) {
      throw new BadRequestException({
        code: 'SMTP_NOT_CONFIGURED',
        messageKey: 'system.errors.smtpNotConfigured',
      });
    }

    try {
      const transporter = this.createTransporter(config);
      const fromHeader = this.formatFromHeader(
        config.fromName,
        config.fromEmail,
      );

      await transporter.sendMail({
        from: fromHeader,
        to: toEmail.trim(),
        subject: 'FMKAL Cloud — SMTP Test Email',
        text: [
          'FMKAL Cloud SMTP configuration test succeeded.',
          `Timestamp: ${new Date().toISOString()}`,
        ].join('\n'),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'SMTP error';
      this.logger.warn(`SMTP test email failed: ${reason}`);
      throw new BadRequestException({
        code: 'SMTP_SEND_FAILED',
        messageKey: 'system.errors.smtpSendFailed',
        details: { reason },
      });
    }

    await this.prisma.auditLog.create({
      data: {
        actorId,
        action: 'SMTP_TEST_EMAIL_SENT',
        targetType: 'SmtpConfig',
        targetId: 'default',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: { toEmail: toEmail.trim() },
      },
    });

    return { sent: true, toEmail: toEmail.trim() };
  }

  private createTransporter(config: {
    host: string;
    port: number;
    secure: boolean;
    username: string;
    passwordEnc: string;
  }): nodemailer.Transporter {
    const decryptedPassword = config.passwordEnc
      ? this.crypto.decryptText(config.passwordEnc)
      : '';

    const hasAuth = config.username.trim().length > 0;

    return nodemailer.createTransport({
      host: config.host.trim(),
      port: config.port,
      secure: config.secure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      ...(hasAuth
        ? {
            auth: {
              user: config.username.trim(),
              pass: decryptedPassword,
            },
          }
        : {}),
    });
  }

  private formatFromHeader(fromName: string, fromEmail: string): string {
    const cleanName = fromName.trim().replace(/["\r\n]/g, '');
    const cleanEmail = fromEmail.trim().replace(/[\r\n]/g, '');
    return cleanName ? `"${cleanName}" <${cleanEmail}>` : cleanEmail;
  }
}
