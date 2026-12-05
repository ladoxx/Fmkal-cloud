import {
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { EmailTemplateDto, EmailTemplateKey } from '@fmkal/shared';
import nodemailer from 'nodemailer';
import { PrismaService } from '../../prisma/prisma.service';
import { CryptoService } from './crypto.service';

export const EMAIL_TEMPLATE_KEYS: readonly EmailTemplateKey[] = [
  'PASSWORD_RESET',
  'LOGIN_ALERT',
  'TWO_FACTOR_ALERT',
  'REMINDER',
] as const;

interface DefaultEmailTemplate {
  readonly subject: string;
  readonly htmlBody: string;
}

const DEFAULT_EMAIL_TEMPLATES: Record<EmailTemplateKey, DefaultEmailTemplate> = {
  PASSWORD_RESET: {
    subject: '{{siteName}} — Şifre Sıfırlama Kodu',
    htmlBody: `<!doctype html>
<html lang="tr">
<body style="margin:0;padding:24px;background:#0b1120;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <h2 style="margin:0 0 12px;color:#34d399;">{{siteName}}</h2>
    <p style="margin:0 0 16px;line-height:1.6;">Merhaba <strong>{{displayName}}</strong> (@{{username}}),</p>
    <p style="margin:0 0 16px;line-height:1.6;">Hesabınız için şifre sıfırlama talebi alındı. Aşağıdaki tek kullanımlık sıfırlama kodunu 15 dakika içinde kullanabilirsiniz:</p>
    <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:16px;text-align:center;font-size:22px;font-weight:700;letter-spacing:3px;color:#38bdf8;margin:20px 0;">
      {{code}}
    </div>
    <p style="margin:0 0 18px;text-align:center;">
      <a href="{{resetUrl}}" style="display:inline-block;background:#10b981;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:10px;">Şifremi Sıfırla</a>
    </p>
    <p style="margin:0;font-size:12px;color:#94a3b8;">Bu talebi siz yapmadıysanız bu e-postayı görmezden gelebilirsiniz. İstek IP: {{ipAddress}} • Zaman: {{time}}</p>
  </div>
</body>
</html>`,
  },
  LOGIN_ALERT: {
    subject: '{{siteName}} — Hesabınıza Yeni Giriş Yapıldı',
    htmlBody: `<!doctype html>
<html lang="tr">
<body style="margin:0;padding:24px;background:#0b1120;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <h2 style="margin:0 0 12px;color:#38bdf8;">{{siteName}} Güvenlik Bildirimi</h2>
    <p style="margin:0 0 14px;line-height:1.6;">Merhaba <strong>{{displayName}}</strong>,</p>
    <p style="margin:0 0 16px;line-height:1.6;">Hesabınıza (<strong>@{{username}}</strong>) başarılı bir giriş yapıldı:</p>
    <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:14px;font-size:13px;line-height:1.7;">
      <div><strong>Zaman:</strong> {{time}}</div>
      <div><strong>IP Adresi:</strong> {{ipAddress}}</div>
      <div><strong>Cihaz / Tarayıcı:</strong> {{userAgent}}</div>
    </div>
    <p style="margin:16px 0 0;font-size:12px;color:#94a3b8;">Bu giriş size ait değilse hemen şifrenizi değiştirin ve aktif oturumları kapatın.</p>
  </div>
</body>
</html>`,
  },
  TWO_FACTOR_ALERT: {
    subject: '{{siteName}} — 2FA Doğrulama Kodu: {{code}}',
    htmlBody: `<!doctype html>
<html lang="tr">
<body style="margin:0;padding:24px;background:#0b1120;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <h2 style="margin:0 0 12px;color:#a78bfa;">{{siteName}} — İki Faktörlü Doğrulama (2FA)</h2>
    <p style="margin:0 0 14px;line-height:1.6;">Merhaba <strong>{{displayName}}</strong> (@{{username}}),</p>
    <p style="margin:0 0 16px;line-height:1.6;">Hesabınız için 2FA doğrulama kodunuz aşağıdadır. Bu kod tek kullanımlıktır ve kısa süre içinde geçerliliğini yitirir:</p>
    <div style="background:#0f172a;border:1px solid #4c1d95;border-radius:14px;padding:18px;text-align:center;margin:0 0 18px;">
      <div style="font-size:12px;color:#94a3b8;margin-bottom:6px;">6 Haneli Doğrulama Kodunuz</div>
      <div style="font-family:monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:#c4b5fd;">{{code}}</div>
    </div>
    <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:14px;font-size:13px;line-height:1.7;">
      <div><strong>Zaman:</strong> {{time}}</div>
      <div><strong>IP Adresi:</strong> {{ipAddress}}</div>
      <div><strong>Cihaz / Tarayıcı:</strong> {{userAgent}}</div>
    </div>
    <p style="margin:16px 0 0;font-size:12px;color:#94a3b8;">Bu işlem size ait değilse şifrenizi acilen güncelleyin.</p>
  </div>
</body>
</html>`,
  },
  REMINDER: {
    subject: '{{siteName}} — Hatırlatma Bildirimi',
    htmlBody: `<!doctype html>
<html lang="tr">
<body style="margin:0;padding:24px;background:#0b1120;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <h2 style="margin:0 0 12px;color:#f59e0b;">{{siteName}} Hatırlatma</h2>
    <p style="margin:0 0 14px;line-height:1.6;">Merhaba <strong>{{displayName}}</strong>,</p>
    <p style="margin:0 0 16px;line-height:1.6;">{{message}}</p>
    <p style="margin:0;font-size:12px;color:#94a3b8;">Gönderim Zamanı: {{time}}</p>
  </div>
</body>
</html>`,
  },
};

export interface EmailTemplateVariables {
  readonly siteName?: string;
  readonly username?: string;
  readonly displayName?: string;
  readonly code?: string;
  readonly resetUrl?: string;
  readonly ipAddress?: string;
  readonly userAgent?: string;
  readonly time?: string;
  readonly message?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
  ) {}

  isValidTemplateKey(key: string): key is EmailTemplateKey {
    return (EMAIL_TEMPLATE_KEYS as readonly string[]).includes(key);
  }

  getDefaultTemplate(key: EmailTemplateKey): DefaultEmailTemplate {
    return DEFAULT_EMAIL_TEMPLATES[key];
  }

  async listTemplates(): Promise<EmailTemplateDto[]> {
    const stored = await this.prisma.emailTemplate.findMany();
    const byKey = new Map(stored.map((row) => [row.key, row]));

    return EMAIL_TEMPLATE_KEYS.map((key) => {
      const custom = byKey.get(key);
      const fallback = DEFAULT_EMAIL_TEMPLATES[key];
      return {
        key,
        subject: custom ? custom.subject : fallback.subject,
        htmlBody: custom ? custom.htmlBody : fallback.htmlBody,
        isCustomized: Boolean(custom),
        updatedAt: custom ? custom.updatedAt.toISOString() : null,
      };
    });
  }

  async updateTemplate(
    key: EmailTemplateKey,
    subject: string,
    htmlBody: string,
  ): Promise<EmailTemplateDto> {
    const trimmedSubject = subject.trim();
    const trimmedHtml = htmlBody.trim();
    if (!trimmedSubject || !trimmedHtml) {
      throw new BadRequestException({
        code: 'INVALID_EMAIL_TEMPLATE',
        messageKey: 'errors.invalidInput',
      });
    }

    const saved = await this.prisma.emailTemplate.upsert({
      where: { key },
      create: {
        key,
        subject: trimmedSubject,
        htmlBody: trimmedHtml,
      },
      update: {
        subject: trimmedSubject,
        htmlBody: trimmedHtml,
      },
    });

    return {
      key,
      subject: saved.subject,
      htmlBody: saved.htmlBody,
      isCustomized: true,
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  async resetTemplate(key: EmailTemplateKey): Promise<EmailTemplateDto> {
    await this.prisma.emailTemplate
      .delete({ where: { key } })
      .catch(() => undefined);

    const fallback = DEFAULT_EMAIL_TEMPLATES[key];
    return {
      key,
      subject: fallback.subject,
      htmlBody: fallback.htmlBody,
      isCustomized: false,
      updatedAt: null,
    };
  }

  async sendTemplatedEmail(
    toEmail: string,
    key: EmailTemplateKey,
    variables: EmailTemplateVariables,
    options?: { throwOnDisabled?: boolean },
  ): Promise<{ sent: boolean; reason?: string }> {
    const smtp = await this.prisma.smtpConfig.findUnique({
      where: { id: 'default' },
    });

    if (!smtp || !smtp.isEnabled || !smtp.host || !smtp.fromEmail) {
      if (options?.throwOnDisabled) {
        throw new BadRequestException({
          code: 'SMTP_NOT_CONFIGURED',
          messageKey: 'errors.invalidInput',
        });
      }
      return { sent: false, reason: 'SMTP_DISABLED' };
    }

    let password = '';
    if (smtp.passwordEnc) {
      try {
        password = this.crypto.decryptText(smtp.passwordEnc);
      } catch {
        this.logger.warn('Failed to decrypt SMTP password.');
      }
    }

    const [customTemplate, systemConfig] = await Promise.all([
      this.prisma.emailTemplate.findUnique({ where: { key } }),
      this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: { siteName: true },
      }),
    ]);

    const base = customTemplate ?? DEFAULT_EMAIL_TEMPLATES[key];
    const resolvedVars: Record<string, string> = {
      siteName: variables.siteName ?? systemConfig?.siteName ?? 'FMKAL Cloud',
      username: variables.username ?? 'user',
      displayName: variables.displayName ?? variables.username ?? 'User',
      code: variables.code ?? '',
      resetUrl: variables.resetUrl ?? '',
      ipAddress: variables.ipAddress ?? '—',
      userAgent: variables.userAgent ?? '—',
      time: variables.time ?? new Date().toLocaleString('tr-TR'),
      message:
        variables.message ??
        'Bu, FMKAL Cloud sisteminizden gönderilen bir hatırlatma bildirimidir.',
    };

    const renderedSubject = this.interpolateText(base.subject, resolvedVars);
    const renderedHtml = this.interpolateHtml(base.htmlBody, resolvedVars);

    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth:
        smtp.username || password
          ? { user: smtp.username, pass: password }
          : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });

    try {
      await transporter.sendMail({
        from: smtp.fromName
          ? `"${smtp.fromName.replace(/"/g, '')}" <${smtp.fromEmail}>`
          : smtp.fromEmail,
        to: toEmail,
        subject: renderedSubject,
        html: renderedHtml,
      });
      return { sent: true };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`SMTP send failed for ${key} -> ${toEmail}: ${msg}`);
      if (options?.throwOnDisabled) {
        throw new BadRequestException({
          code: 'SMTP_SEND_FAILED',
          messageKey: 'common.errorGeneric',
          details: { reason: msg },
        });
      }
      return { sent: false, reason: msg };
    }
  }

  /**
   * Sends an HTML notification email to all active SUPER_ADMIN accounts when
   * a user submits a Subscription Plan Upgrade Request.
   */
  async sendPlanUpgradeRequestEmail(params: {
    requesterUsername: string;
    requesterDisplayName: string;
    requesterEmail: string;
    currentPlan: string;
    requestedPlan: string;
    monthlyPriceKrw: number;
    note: string | null;
  }): Promise<void> {
    const [smtp, sysConfig, superAdmins] = await Promise.all([
      this.prisma.smtpConfig.findUnique({ where: { id: 'default' } }),
      this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: { siteName: true },
      }),
      this.prisma.user.findMany({
        where: { role: 'SUPER_ADMIN', isActive: true },
        select: { email: true, displayName: true },
      }),
    ]);

    if (!smtp?.isEnabled || !smtp.host || !smtp.fromEmail || superAdmins.length === 0) {
      this.logger.debug(
        'Skipping plan upgrade request email because SMTP is disabled or no active SUPER_ADMIN email exists.',
      );
      return;
    }

    const password = smtp.passwordEnc
      ? this.crypto.decryptText(smtp.passwordEnc)
      : '';
    const siteName = sysConfig?.siteName ?? 'FMKAL Cloud';
    const priceStr = `₩${params.monthlyPriceKrw.toLocaleString('ko-KR')} / ay`;
    const timeStr = new Date().toLocaleString('tr-TR');

    const subject = `[${siteName}] Yeni Plan Yükseltme Talebi: @${params.requesterUsername} → ${params.requestedPlan}`;
    const html = `<!doctype html>
<html lang="tr">
<body style="margin:0;padding:24px;background:#0b1120;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <h2 style="margin:0 0 12px;color:#38bdf8;">${this.escapeHtml(siteName)} — Paket Yükseltme Talebi</h2>
    <p style="margin:0 0 16px;line-height:1.6;">Bir kullanıcı abonelik paketini yükseltmek için Süper Admin onayınızı bekliyor:</p>
    <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:16px;font-size:13px;line-height:1.8;">
      <div><strong>Kullanıcı:</strong> ${this.escapeHtml(params.requesterDisplayName)} (@${this.escapeHtml(params.requesterUsername)})</div>
      <div><strong>E-posta:</strong> ${this.escapeHtml(params.requesterEmail)}</div>
      <div><strong>Plan Değişikliği:</strong> ${this.escapeHtml(params.currentPlan)} &rarr; <strong style="color:#34d399;">${this.escapeHtml(params.requestedPlan)}</strong> (${this.escapeHtml(priceStr)})</div>
      <div><strong>Kullanıcı Notu:</strong> ${params.note ? this.escapeHtml(params.note) : '—'}</div>
      <div><strong>Talep Zamanı:</strong> ${this.escapeHtml(timeStr)}</div>
    </div>
    <p style="margin:18px 0 0;font-size:12px;color:#94a3b8;">Talebi onaylamak veya reddetmek için <strong>Süper Admin Paneli &rarr; Abonelikler &amp; Gelir</strong> sekmesini açabilirsiniz.</p>
  </div>
</body>
</html>`;

    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth:
        smtp.username || password
          ? { user: smtp.username, pass: password }
          : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });

    const from = smtp.fromName
      ? `"${smtp.fromName.replace(/"/g, '')}" <${smtp.fromEmail}>`
      : smtp.fromEmail;

    for (const admin of superAdmins) {
      if (!admin.email) continue;
      try {
        await transporter.sendMail({
          from,
          to: admin.email,
          subject: subject.replace(/[\r\n]/g, ' '),
          html,
        });
      } catch (err) {
        this.logger.warn(
          `Failed to send upgrade request email to ${admin.email}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  async sendPlanUpgradeDecisionEmail(params: {
    toEmail: string;
    displayName: string;
    username: string;
    requestedPlan: string;
    approved: boolean;
  }): Promise<void> {
    const [smtp, sysConfig] = await Promise.all([
      this.prisma.smtpConfig.findUnique({ where: { id: 'default' } }),
      this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: { siteName: true },
      }),
    ]);

    if (!smtp?.isEnabled || !smtp.host || !smtp.fromEmail || !params.toEmail) {
      return;
    }

    const password = smtp.passwordEnc
      ? this.crypto.decryptText(smtp.passwordEnc)
      : '';
    const siteName = sysConfig?.siteName ?? 'FMKAL Cloud';
    const statusTitle = params.approved
      ? `${params.requestedPlan} Paketiniz Onaylandı!`
      : `${params.requestedPlan} Paket Talebiniz Reddedildi`;
    const statusColor = params.approved ? '#34d399' : '#f87171';
    const bodyText = params.approved
      ? `Süper Admin talebinizi onayladı. <strong>${this.escapeHtml(params.requestedPlan)}</strong> paketinizin tüm özellikleri hesabınızda aktif edildi.`
      : `<strong>${this.escapeHtml(params.requestedPlan)}</strong> paketi için gönderdiğiniz yükseltme talebi şu an için onaylanmadı. Detaylar için sistem yöneticisi ile iletişime geçebilirsiniz.`;

    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth:
        smtp.username || password
          ? { user: smtp.username, pass: password }
          : undefined,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });

    try {
      await transporter.sendMail({
        from: smtp.fromName
          ? `"${smtp.fromName.replace(/"/g, '')}" <${smtp.fromEmail}>`
          : smtp.fromEmail,
        to: params.toEmail,
        subject: `[${siteName}] ${statusTitle}`.replace(/[\r\n]/g, ' '),
        html: `<!doctype html>
<html lang="tr">
<body style="margin:0;padding:24px;background:#0b1120;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:560px;margin:0 auto;background:#111827;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <h2 style="margin:0 0 12px;color:${statusColor};">${this.escapeHtml(statusTitle)}</h2>
    <p style="margin:0 0 14px;line-height:1.6;">Merhaba <strong>${this.escapeHtml(params.displayName)}</strong> (@${this.escapeHtml(params.username)}),</p>
    <p style="margin:0 0 16px;line-height:1.6;">${bodyText}</p>
  </div>
</body>
</html>`,
      });
    } catch (err) {
      this.logger.warn(
        `Failed to send upgrade decision email to ${params.toEmail}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private interpolateText(
    template: string,
    vars: Record<string, string>,
  ): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_m, k: string) =>
      (vars[k] ?? '').replace(/[\r\n]/g, ' '),
    );
  }

  private interpolateHtml(
    template: string,
    vars: Record<string, string>,
  ): string {
    return template.replace(/\{\{(\w+)\}\}/g, (_m, k: string) =>
      this.escapeHtml(vars[k] ?? ''),
    );
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
