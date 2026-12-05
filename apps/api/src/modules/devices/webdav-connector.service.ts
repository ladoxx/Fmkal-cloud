import * as dns from 'dns/promises';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as net from 'net';
import { Readable } from 'stream';
import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  UserRole,
  type CreateExternalWebDavMountRequest,
  type ExternalWebDavMountDto,
  type WebDavEntryDto,
} from '@fmkal/shared';
import type { ExternalWebDavMount } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import { BillingService } from '../billing/billing.service';
import { CryptoService } from '../security/crypto.service';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'postgres',
  'redis',
  'api',
  'web',
  'clamav',
  'onlyoffice',
  'proxy',
  'metadata.google.internal',
]);

function isTailscaleCgnatIp(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return false;
  }
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function isBlockedIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (net.isIPv4(lower)) {
    if (isTailscaleCgnatIp(lower)) {
      return false; // Allow Tailscale 100.64.0.0/10
    }
    const [a, b] = lower.split('.').map((n) => Number.parseInt(n, 10));
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // Docker / RFC1918
    if (a === 192 && b === 168) return true; // Local LAN
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (net.isIPv6(lower)) {
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (lower.startsWith('fe80') || lower.startsWith('::ffff:127.')) return true;
    if (lower.startsWith('::ffff:169.254.') || lower.startsWith('::ffff:10.')) {
      return true;
    }
    if (lower.startsWith('::ffff:172.') || lower.startsWith('::ffff:192.168.')) {
      return true;
    }
    return false;
  }
  return true;
}

@Injectable()
export class WebDavConnectorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly billingService: BillingService,
  ) {}

  private assertNotDemo(user: AuthenticatedUser): void {
    if (user.role === UserRole.DEMO) {
      throw new ForbiddenException({
        code: 'DEMO_RESTRICTED',
        messageKey: 'demo.errors.actionForbidden',
      });
    }
  }

  private async validateEndpointUrl(rawUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new BadRequestException({
        code: 'INVALID_WEBDAV_URL',
        messageKey: 'errors.invalidInput',
      });
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local')) {
      throw new BadRequestException({
        code: 'WEBDAV_HOST_BLOCKED',
        messageKey: 'errors.invalidInput',
      });
    }

    const isHttp = parsed.protocol === 'http:';
    const isHttps = parsed.protocol === 'https:';
    if (!isHttps && !isHttp) {
      throw new BadRequestException({
        code: 'WEBDAV_PROTOCOL_INVALID',
        messageKey: 'errors.invalidInput',
      });
    }

    // Only allow plain http:// for Tailscale 100.64.0.0/10 CGNAT IPs; everything else requires https://
    if (isHttp && !isTailscaleCgnatIp(hostname)) {
      throw new BadRequestException({
        code: 'WEBDAV_HTTPS_REQUIRED',
        messageKey: 'errors.invalidInput',
      });
    }

    if (net.isIP(hostname)) {
      if (isBlockedIp(hostname)) {
        throw new BadRequestException({
          code: 'WEBDAV_HOST_BLOCKED',
          messageKey: 'errors.invalidInput',
        });
      }
    } else {
      try {
        const records = await dns.lookup(hostname, { all: true });
        if (records.length === 0 || records.some((r) => isBlockedIp(r.address))) {
          throw new BadRequestException({
            code: 'WEBDAV_HOST_BLOCKED',
            messageKey: 'errors.invalidInput',
          });
        }
      } catch (err) {
        if (err instanceof BadRequestException) throw err;
        throw new BadRequestException({
          code: 'WEBDAV_HOST_UNRESOLVABLE',
          messageKey: 'errors.invalidInput',
        });
      }
    }

    return parsed;
  }

  private normalizeRelPath(rawPath?: string): string {
    const cleaned = (rawPath ?? '').replace(/\\/g, '/').trim();
    const parts = cleaned
      .split('/')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== '.');
    if (parts.some((p) => p === '..' || p.includes('\0'))) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }
    return parts.join('/');
  }

  private buildTargetUrl(
    mount: ExternalWebDavMount,
    relPath: string,
    asDir = false,
  ): string {
    const base = mount.endpointUrl.replace(/\/+$/, '');
    const mountBase = this.normalizeRelPath(mount.basePath);
    const combined = [mountBase, relPath].filter(Boolean).join('/');
    const encoded = combined
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const url = encoded ? `${base}/${encoded}` : `${base}/`;
    return asDir && !url.endsWith('/') ? `${url}/` : url;
  }

  private buildAuthHeaders(mount: ExternalWebDavMount): Record<string, string> {
    const headers: Record<string, string> = {};
    if (mount.username) {
      const password = mount.passwordEnc
        ? this.crypto.decryptText(mount.passwordEnc)
        : '';
      const token = Buffer.from(`${mount.username}:${password}`, 'utf8').toString(
        'base64',
      );
      headers.Authorization = `Basic ${token}`;
    }
    return headers;
  }

  private toDto(mount: ExternalWebDavMount): ExternalWebDavMountDto {
    return {
      id: mount.id,
      name: mount.name,
      endpointUrl: mount.endpointUrl,
      username: mount.username,
      basePath: mount.basePath,
      isTailscale: mount.isTailscale,
      isActive: mount.isActive,
      lastVerifiedAt: mount.lastVerifiedAt
        ? mount.lastVerifiedAt.toISOString()
        : null,
      createdAt: mount.createdAt.toISOString(),
    };
  }

  private async getOwnedMountOrThrow(
    userId: string,
    mountId: string,
  ): Promise<ExternalWebDavMount> {
    const mount = await this.prisma.externalWebDavMount.findFirst({
      where: { id: mountId, ownerId: userId, isActive: true },
    });
    if (!mount) {
      throw new NotFoundException({
        code: 'WEBDAV_MOUNT_NOT_FOUND',
        messageKey: 'errors.notFound',
      });
    }
    return mount;
  }

  async listMounts(user: AuthenticatedUser): Promise<ExternalWebDavMountDto[]> {
    const mounts = await this.prisma.externalWebDavMount.findMany({
      where: { ownerId: user.sub, isActive: true },
      orderBy: { createdAt: 'desc' },
    });
    return mounts.map((m) => this.toDto(m));
  }

  async createMount(
    user: AuthenticatedUser,
    dto: CreateExternalWebDavMountRequest,
  ): Promise<ExternalWebDavMountDto> {
    this.assertNotDemo(user);
    await this.billingService.assertCanAddDevice(user.sub);

    const name = dto.name.trim();
    if (name.length < 2 || name.length > 80) {
      throw new BadRequestException({
        code: 'INVALID_NAME',
        messageKey: 'errors.invalidInput',
      });
    }

    const parsedUrl = await this.validateEndpointUrl(dto.endpointUrl);
    const cleanBasePath = `/${this.normalizeRelPath(dto.basePath)}`;
    const username = dto.username?.trim() ?? '';
    const passwordEnc = dto.password
      ? this.crypto.encryptText(dto.password)
      : '';
    const isTailscale =
      dto.isTailscale ??
      (parsedUrl.hostname.endsWith('.ts.net') ||
        isTailscaleCgnatIp(parsedUrl.hostname));

    // Verify live WebDAV connectivity (PROPFIND Depth: 0) before saving
    const probeMount = {
      endpointUrl: parsedUrl.toString().replace(/\/+$/, ''),
      basePath: cleanBasePath,
      username,
      passwordEnc,
    } as ExternalWebDavMount;

    await this.probeWebDav(probeMount);

    const created = await this.prisma.externalWebDavMount.create({
      data: {
        ownerId: user.sub,
        name,
        endpointUrl: probeMount.endpointUrl,
        username,
        passwordEnc,
        basePath: cleanBasePath,
        isTailscale,
        isActive: true,
        lastVerifiedAt: new Date(),
      },
    });

    return this.toDto(created);
  }

  async deleteMount(
    user: AuthenticatedUser,
    mountId: string,
  ): Promise<{ deleted: boolean }> {
    const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
    await this.prisma.externalWebDavMount.delete({ where: { id: mount.id } });
    return { deleted: true };
  }

  async testMount(
    user: AuthenticatedUser,
    mountId: string,
  ): Promise<{ ok: boolean; verifiedAt: string }> {
    const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
    await this.validateEndpointUrl(mount.endpointUrl);
    await this.probeWebDav(mount);
    const now = new Date();
    await this.prisma.externalWebDavMount.update({
      where: { id: mount.id },
      data: { lastVerifiedAt: now },
    });
    return { ok: true, verifiedAt: now.toISOString() };
  }

  private async probeWebDav(mount: ExternalWebDavMount): Promise<void> {
    const url = this.buildTargetUrl(mount, '', true);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'PROPFIND',
        headers: {
          ...this.buildAuthHeaders(mount),
          Depth: '0',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new BadGatewayException({
        code: 'WEBDAV_UNREACHABLE',
        messageKey: 'devices.webdav.errors.unreachable',
      });
    }

    if (res.status === 401 || res.status === 403) {
      throw new BadRequestException({
        code: 'WEBDAV_AUTH_FAILED',
        messageKey: 'devices.webdav.errors.authFailed',
      });
    }

    if (res.status < 200 || res.status >= 300) {
      throw new BadGatewayException({
        code: 'WEBDAV_ERROR',
        messageKey: 'devices.webdav.errors.unreachable',
      });
    }
  }

  async listEntries(
    user: AuthenticatedUser,
    mountId: string,
    rawPath?: string,
  ): Promise<WebDavEntryDto[]> {
    const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
    await this.validateEndpointUrl(mount.endpointUrl);
    const relPath = this.normalizeRelPath(rawPath);
    const url = this.buildTargetUrl(mount, relPath, true);

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'PROPFIND',
        headers: {
          ...this.buildAuthHeaders(mount),
          Depth: '1',
          'Content-Type': 'application/xml; charset=utf-8',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new BadGatewayException({
        code: 'WEBDAV_UNREACHABLE',
        messageKey: 'devices.webdav.errors.unreachable',
      });
    }

    if (!res.ok && res.status !== 207) {
      throw new BadGatewayException({
        code: 'WEBDAV_LIST_FAILED',
        messageKey: 'devices.webdav.errors.unreachable',
      });
    }

    const xml = await res.text();
    return this.parsePropfindXml(xml, mount, relPath);
  }

  private parsePropfindXml(
    xml: string,
    mount: ExternalWebDavMount,
    currentRelPath: string,
  ): WebDavEntryDto[] {
    const entries: WebDavEntryDto[] = [];
    const responseBlocks = xml.match(
      /<(?:[a-zA-Z0-9_-]+:)?response\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?response>/gi,
    );
    if (!responseBlocks) return entries;

    const endpointPathname = new URL(mount.endpointUrl).pathname.replace(
      /\/+$/,
      '',
    );
    const mountBaseNorm = this.normalizeRelPath(mount.basePath);
    const basePrefix = [endpointPathname, mountBaseNorm]
      .filter(Boolean)
      .join('/')
      .replace(/^\/+/, '');

    for (const block of responseBlocks) {
      const hrefMatch = block.match(
        /<(?:[a-zA-Z0-9_-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?href>/i,
      );
      if (!hrefMatch) continue;

      let hrefRaw = hrefMatch[1].trim();
      try {
        if (hrefRaw.startsWith('http://') || hrefRaw.startsWith('https://')) {
          hrefRaw = new URL(hrefRaw).pathname;
        }
        hrefRaw = decodeURIComponent(hrefRaw);
      } catch {
        continue;
      }

      const cleanedHref = hrefRaw.replace(/^\/+/, '').replace(/\/+$/, '');
      let relFromMount = cleanedHref;
      if (basePrefix && cleanedHref.startsWith(basePrefix)) {
        relFromMount = cleanedHref.slice(basePrefix.length).replace(/^\/+/, '');
      }

      // Skip the directory itself
      if (relFromMount === currentRelPath) {
        continue;
      }

      const name = relFromMount.split('/').filter(Boolean).pop() ?? '';
      if (!name) continue;

      const isDir = /<(?:[a-zA-Z0-9_-]+:)?collection\b/i.test(block);
      const sizeMatch = block.match(
        /<(?:[a-zA-Z0-9_-]+:)?getcontentlength\b[^>]*>(\d+)<\/(?:[a-zA-Z0-9_-]+:)?getcontentlength>/i,
      );
      const modMatch = block.match(
        /<(?:[a-zA-Z0-9_-]+:)?getlastmodified\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getlastmodified>/i,
      );
      const typeMatch = block.match(
        /<(?:[a-zA-Z0-9_-]+:)?getcontenttype\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?getcontenttype>/i,
      );

      entries.push({
        name,
        relativePath: relFromMount,
        isDir,
        sizeBytes: sizeMatch ? Number.parseInt(sizeMatch[1], 10) : 0,
        lastModified: modMatch ? modMatch[1].trim() : null,
        contentType: typeMatch ? typeMatch[1].trim() : null,
      });
    }

    return entries.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  async createFolder(
    user: AuthenticatedUser,
    mountId: string,
    rawPath: string,
  ): Promise<{ created: boolean }> {
    this.assertNotDemo(user);
    const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
    await this.validateEndpointUrl(mount.endpointUrl);
    const relPath = this.normalizeRelPath(rawPath);
    if (!relPath) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }
    const url = this.buildTargetUrl(mount, relPath, true);
    const res = await fetch(url, {
      method: 'MKCOL',
      headers: this.buildAuthHeaders(mount),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      throw new BadGatewayException({
        code: 'WEBDAV_MKDIR_FAILED',
        messageKey: 'errors.serviceUnavailable',
      });
    }
    return { created: true };
  }

  async deleteEntry(
    user: AuthenticatedUser,
    mountId: string,
    rawPath: string,
  ): Promise<{ deleted: boolean }> {
    this.assertNotDemo(user);
    const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
    await this.validateEndpointUrl(mount.endpointUrl);
    const relPath = this.normalizeRelPath(rawPath);
    if (!relPath) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }
    const url = this.buildTargetUrl(mount, relPath, false);
    const res = await fetch(url, {
      method: 'DELETE',
      headers: this.buildAuthHeaders(mount),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new BadGatewayException({
        code: 'WEBDAV_DELETE_FAILED',
        messageKey: 'errors.serviceUnavailable',
      });
    }
    return { deleted: true };
  }

  async uploadFile(
    user: AuthenticatedUser,
    mountId: string,
    rawDirPath: string | undefined,
    file: Express.Multer.File | undefined,
  ): Promise<{ uploaded: boolean; relativePath: string }> {
    this.assertNotDemo(user);
    if (!file || (!file.path && !Buffer.isBuffer(file.buffer))) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        messageKey: 'errors.invalidInput',
      });
    }

    try {
      const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
      await this.validateEndpointUrl(mount.endpointUrl);
      const dir = this.normalizeRelPath(rawDirPath);
      const safeName = (file.originalname || 'upload.bin')
        .replace(/[/\\:\0]/g, '_')
        .trim();
      const targetRel = dir ? `${dir}/${safeName}` : safeName;
      const url = this.buildTargetUrl(mount, targetRel, false);

      const body = file.path
        ? (Readable.toWeb(fs.createReadStream(file.path)) as unknown as NonNullable<
            RequestInit['body']
          >)
        : (file.buffer as unknown as NonNullable<RequestInit['body']>);

      const fetchInit: RequestInit & { duplex?: 'half' } = {
        method: 'PUT',
        headers: {
          ...this.buildAuthHeaders(mount),
          'Content-Type': file.mimetype || 'application/octet-stream',
        },
        body,
        duplex: 'half',
        redirect: 'error',
      };
      const res = await fetch(url, fetchInit);

      if (!res.ok) {
        throw new BadGatewayException({
          code: 'WEBDAV_UPLOAD_FAILED',
          messageKey: 'errors.serviceUnavailable',
        });
      }
      return { uploaded: true, relativePath: targetRel };
    } finally {
      if (file.path) {
        await fsp.unlink(file.path).catch(() => undefined);
      }
    }
  }

  async downloadFile(
    user: AuthenticatedUser,
    mountId: string,
    rawPath: string,
  ): Promise<{
    stream: Readable;
    fileName: string;
    contentType: string;
    contentLength: string | null;
  }> {
    const mount = await this.getOwnedMountOrThrow(user.sub, mountId);
    await this.validateEndpointUrl(mount.endpointUrl);
    const relPath = this.normalizeRelPath(rawPath);
    if (!relPath) {
      throw new BadRequestException({
        code: 'INVALID_PATH',
        messageKey: 'errors.invalidInput',
      });
    }

    const url = this.buildTargetUrl(mount, relPath, false);
    const res = await fetch(url, {
      method: 'GET',
      headers: this.buildAuthHeaders(mount),
      redirect: 'error',
    });

    if (!res.ok || !res.body) {
      throw new BadGatewayException({
        code: 'WEBDAV_DOWNLOAD_FAILED',
        messageKey: 'errors.serviceUnavailable',
      });
    }

    const fileName = relPath.split('/').pop() ?? 'download';
    const stream = Readable.fromWeb(
      res.body as unknown as import('stream/web').ReadableStream,
    );

    return {
      stream,
      fileName,
      contentType:
        res.headers.get('content-type') || 'application/octet-stream',
      contentLength: res.headers.get('content-length'),
    };
  }
}
