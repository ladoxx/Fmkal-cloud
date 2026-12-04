import type { Request } from 'express';

export interface RequestClientMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Extracts the client IP relying strictly on Express's validated `req.ip`
 * (which respects `app.set('trust proxy', 1)`), preventing client-side
 * `X-Forwarded-For` header spoofing in audit logs and security checks.
 */
export function extractClientIp(req: Request): string | null {
  const raw = req.ip ?? req.socket?.remoteAddress ?? null;
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 64) : null;
}

export function extractRequestMeta(req: Request): RequestClientMeta {
  const uaHeader = req.headers['user-agent'];
  const userAgent =
    typeof uaHeader === 'string' && uaHeader.trim().length > 0
      ? uaHeader.trim().slice(0, 500)
      : null;

  return {
    ipAddress: extractClientIp(req),
    userAgent,
  };
}
