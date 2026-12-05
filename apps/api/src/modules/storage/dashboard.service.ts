import { Injectable, NotFoundException } from '@nestjs/common';
import {
  DeviceOpStatus,
  DeviceStatus,
  DeviceStorageMode,
  UserRole,
  type DashboardSummaryResponse,
  type DashboardWidgetConfig,
  type DashboardWidgetId,
  type DashboardWidgetSize,
  type FileItemDto,
  type FolderItemDto,
  type GlobalSearchResult,
  type LargestFolderEntry,
  type MonthlyGrowthEntry,
  type NotificationItemDto,
  type SecurityAuditItem,
  type StorageAnalyticsResponse,
  type StorageByTypeEntry,
  type StorageFileCategory,
  type UnifiedDeviceEntryDto,
  type UserStorageBreakdown,
} from '@fmkal/shared';
import type { AuditLog, FileItem, Folder, Prisma } from '@prisma/client';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import {
  VALID_DASHBOARD_WIDGET_IDS,
  VALID_DASHBOARD_WIDGET_SIZES,
  type DashboardWidgetConfigDto,
} from './dto/dashboard.dto';

const DEFAULT_DASHBOARD_LAYOUT: readonly DashboardWidgetConfig[] = [
  { id: 'storage-overview', visible: true, size: 'md', order: 0 },
  { id: 'storage-by-type', visible: true, size: 'md', order: 1 },
  { id: 'largest-folders', visible: true, size: 'md', order: 2 },
  { id: 'monthly-growth', visible: true, size: 'lg', order: 3 },
  { id: 'recent-files', visible: true, size: 'md', order: 4 },
  { id: 'favorites', visible: true, size: 'md', order: 5 },
  { id: 'activity-feed', visible: true, size: 'md', order: 6 },
  { id: 'backup-status', visible: true, size: 'sm', order: 7 },
  { id: 'quick-modules', visible: true, size: 'lg', order: 8 },
];

const ARCHIVE_MIME_TYPES = new Set<string>([
  'application/zip',
  'application/x-zip-compressed',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
  'application/x-7z-compressed',
  'application/vnd.rar',
  'application/x-rar-compressed',
  'application/x-bzip2',
]);

const ARCHIVE_EXTENSIONS = new Set<string>([
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
  '.rar',
  '.bz2',
  '.xz',
]);

const DOCUMENT_MIME_PREFIXES = [
  'text/',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/vnd.oasis.opendocument.',
  'application/rtf',
  'application/json',
  'application/xml',
];

const SECURITY_ACTION_PREFIXES = [
  'LOGIN',
  'LOGOUT',
  'PASSWORD',
  'TOTP',
  'SESSION',
  'SYSTEM_INITIALIZED',
  'AUTH_',
  'SECURITY_',
];

const STORAGE_CATEGORIES: readonly StorageFileCategory[] = [
  'photos',
  'videos',
  'music',
  'documents',
  'archives',
  'other',
];

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(
    user: AuthenticatedUser,
  ): Promise<DashboardSummaryResponse> {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.sub },
      select: {
        id: true,
        usedBytes: true,
        quotaBytes: true,
        dashboardLayout: true,
      },
    });

    if (!dbUser) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        messageKey: 'errors.userNotFound',
      });
    }

    const [
      allFiles,
      allFolders,
      recentFiles,
      favoriteFolders,
      favoriteFiles,
      recentAudits,
      byUser,
      userDevices,
      pendingOpsCount,
    ] = await Promise.all([
      this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
        },
        select: {
          id: true,
          folderId: true,
          name: true,
          relativePath: true,
          mimeType: true,
          sizeBytes: true,
          createdAt: true,
        },
      }),
      this.prisma.folder.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
        },
        select: {
          id: true,
          name: true,
          relativePath: true,
          colorHex: true,
        },
      }),
      this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
        },
        orderBy: { updatedAt: 'desc' },
        take: 8,
      }),
      this.prisma.folder.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
          isFavorite: true,
        },
        orderBy: { updatedAt: 'desc' },
        take: 20,
      }),
      this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
          isFavorite: true,
        },
        orderBy: { updatedAt: 'desc' },
        take: 20,
      }),
      this.prisma.auditLog.findMany({
        where: { actorId: user.sub },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      this.isAdminRole(user.role)
        ? this.getUserStorageBreakdown()
        : Promise.resolve<UserStorageBreakdown[] | undefined>(undefined),
      this.prisma.storageDevice.findMany({
        where: {
          ownerId: user.sub,
          status: { not: DeviceStatus.REVOKED },
          revokedAt: null,
        },
        select: {
          status: true,
          totalBytes: true,
          freeBytes: true,
        },
      }),
      this.prisma.pendingDeviceOperation.count({
        where: {
          ownerId: user.sub,
          status: DeviceOpStatus.PENDING,
        },
      }),
    ]);

    const byType = this.computeByType(allFiles);
    const largestFolders = this.computeLargestFolders(allFolders, allFiles);
    const monthlyGrowth = this.computeMonthlyGrowth(allFiles);

    const v2TotalBytes = userDevices.reduce(
      (sum, d) => sum + (d.totalBytes ?? 0n),
      0n,
    );
    const v2FreeBytes = userDevices.reduce(
      (sum, d) => sum + (d.freeBytes ?? 0n),
      0n,
    );
    const v2OnlineDevices = userDevices.filter(
      (d) => d.status === DeviceStatus.ONLINE,
    ).length;

    const analytics: StorageAnalyticsResponse = {
      usedBytes: dbUser.usedBytes.toString(),
      quotaBytes: dbUser.quotaBytes !== null ? dbUser.quotaBytes.toString() : null,
      totalFiles: allFiles.length,
      totalFolders: allFolders.length,
      byType,
      largestFolders,
      monthlyGrowth,
      ...(byUser !== undefined ? { byUser } : {}),
    };

    return {
      analytics,
      recentFiles: recentFiles.map((f) => this.toFileDto(f)),
      favoriteFolders: favoriteFolders.map((f) => this.toFolderDto(f)),
      favoriteFiles: favoriteFiles.map((f) => this.toFileDto(f)),
      recentActivities: recentAudits.map((a) => this.toAuditDto(a)),
      layout: this.parseStoredLayout(dbUser.dashboardLayout),
      v2Pool: {
        totalDevices: userDevices.length,
        onlineDevices: v2OnlineDevices,
        totalBytes: v2TotalBytes.toString(),
        freeBytes: v2FreeBytes.toString(),
        pendingOpsCount,
      },
    };
  }

  async updateLayout(
    user: AuthenticatedUser,
    layout: DashboardWidgetConfigDto[],
  ): Promise<DashboardWidgetConfig[]> {
    const deduped = new Map<DashboardWidgetId, DashboardWidgetConfig>();
    for (const item of layout) {
      deduped.set(item.id, {
        id: item.id,
        visible: item.visible,
        size: item.size,
        order: item.order,
      });
    }

    const normalized = Array.from(deduped.values()).sort(
      (a, b) => a.order - b.order,
    );

    const jsonPayload: Prisma.InputJsonValue = normalized.map((item) => ({
      id: item.id,
      visible: item.visible,
      size: item.size,
      order: item.order,
    }));

    await this.prisma.user.update({
      where: { id: user.sub },
      data: {
        dashboardLayout: jsonPayload,
      },
    });

    return normalized;
  }

  async globalSearch(
    user: AuthenticatedUser,
    rawQuery?: string,
  ): Promise<GlobalSearchResult> {
    const query = rawQuery?.trim() ?? '';
    if (query.length < 2) {
      return {
        query,
        folders: [],
        files: [],
        deviceFiles: [],
        totalCount: 0,
      };
    }

    const [folders, files, rawDeviceEntries] = await Promise.all([
      this.prisma.folder.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
          name: {
            contains: query,
            mode: 'insensitive',
          },
        },
        orderBy: { updatedAt: 'desc' },
        take: 20,
      }),
      this.prisma.fileItem.findMany({
        where: {
          ownerId: user.sub,
          isTrashed: false,
          isVaultItem: false,
          OR: [
            {
              name: {
                contains: query,
                mode: 'insensitive',
              },
            },
            {
              tags: {
                has: query,
              },
            },
          ],
        },
        orderBy: { updatedAt: 'desc' },
        take: 20,
      }),
      this.prisma.deviceFileEntry.findMany({
        where: {
          device: {
            ownerId: user.sub,
            status: { not: DeviceStatus.REVOKED },
            revokedAt: null,
          },
          root: {
            isActive: true,
          },
          name: {
            contains: query,
            mode: 'insensitive',
          },
        },
        include: {
          device: {
            select: {
              id: true,
              name: true,
              status: true,
              storageMode: true,
            },
          },
          root: {
            select: {
              id: true,
              label: true,
              isReadOnly: true,
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
        take: 12,
      }),
    ]);

    const deviceFiles: UnifiedDeviceEntryDto[] = rawDeviceEntries.map(
      (entry) => ({
        entryId: entry.id,
        deviceId: entry.device.id,
        deviceName: entry.device.name,
        deviceStatus: entry.device.status as DeviceStatus,
        storageMode: entry.device.storageMode as DeviceStorageMode,
        rootId: entry.root.id,
        rootLabel: entry.root.label,
        isReadOnly: entry.root.isReadOnly,
        relativePath: entry.relativePath,
        name: entry.name,
        isDir: entry.isDir,
        sizeBytes: entry.sizeBytes.toString(),
        mtimeMs: entry.mtimeMs.toString(),
        sha256: entry.sha256,
      }),
    );

    return {
      query,
      folders: folders.map((f) => this.toFolderDto(f)),
      files: files.map((f) => this.toFileDto(f)),
      deviceFiles,
      totalCount: folders.length + files.length + deviceFiles.length,
    };
  }

  async listActivity(
    user: AuthenticatedUser,
    action?: string,
    limit?: number,
  ): Promise<SecurityAuditItem[]> {
    const safeLimit = Math.min(Math.max(limit ?? 50, 1), 100);
    const trimmedAction = action?.trim() || undefined;
    const isDemo = user.role === UserRole.DEMO;

    const logs = await this.prisma.auditLog.findMany({
      where: {
        actorId: user.sub,
        ...(trimmedAction ? { action: trimmedAction } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
    });

    return logs.map((log) => {
      const dto = this.toAuditDto(log);
      if (!isDemo) {
        return dto;
      }
      return {
        ...dto,
        ipAddress: null,
        userAgent: null,
      };
    });
  }

  async listNotifications(
    user: AuthenticatedUser,
  ): Promise<NotificationItemDto[]> {
    const isDemo = user.role === UserRole.DEMO;
    const [dbUser, recentLogs] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: user.sub },
        select: { usedBytes: true, quotaBytes: true },
      }),
      this.prisma.auditLog.findMany({
        where: { actorId: user.sub },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);

    const notifications: NotificationItemDto[] = [];

    if (dbUser && dbUser.quotaBytes !== null && dbUser.quotaBytes > 0n) {
      const percent = Number((dbUser.usedBytes * 100n) / dbUser.quotaBytes);
      if (percent >= 80) {
        notifications.push({
          id: 'storage-quota-warning',
          type: 'storage',
          titleKey: 'notifications.quotaWarning',
          action: 'QUOTA_WARNING',
          details: {
            percent,
            usedBytes: dbUser.usedBytes.toString(),
            quotaBytes: dbUser.quotaBytes.toString(),
          },
          createdAt: new Date().toISOString(),
        });
      }
    }

    for (const log of recentLogs) {
      const isSecurity = this.isSecurityAction(log.action);
      notifications.push({
        id: log.id,
        type: isSecurity ? 'security' : 'activity',
        titleKey: isSecurity
          ? 'notifications.securityEvent'
          : 'notifications.activityEvent',
        action: log.action,
        details: {
          ...(!isDemo && log.ipAddress ? { ipAddress: log.ipAddress } : {}),
          ...(log.targetType ? { targetType: log.targetType } : {}),
        },
        createdAt: log.createdAt.toISOString(),
      });
    }

    return notifications;
  }

  private async getUserStorageBreakdown(): Promise<UserStorageBreakdown[]> {
    const users = await this.prisma.user.findMany({
      select: {
        id: true,
        username: true,
        displayName: true,
        usedBytes: true,
        quotaBytes: true,
      },
      orderBy: { usedBytes: 'desc' },
    });

    return users.map((u) => ({
      userId: u.id,
      username: u.username,
      displayName: u.displayName,
      usedBytes: u.usedBytes.toString(),
      quotaBytes: u.quotaBytes !== null ? u.quotaBytes.toString() : null,
    }));
  }

  private computeByType(
    files: ReadonlyArray<{ name: string; mimeType: string; sizeBytes: bigint }>,
  ): StorageByTypeEntry[] {
    const buckets = new Map<
      StorageFileCategory,
      { bytes: bigint; count: number }
    >();
    for (const cat of STORAGE_CATEGORIES) {
      buckets.set(cat, { bytes: 0n, count: 0 });
    }

    for (const file of files) {
      const category = this.classifyCategory(file.mimeType, file.name);
      const bucket = buckets.get(category);
      if (bucket) {
        bucket.bytes += file.sizeBytes;
        bucket.count += 1;
      }
    }

    return STORAGE_CATEGORIES.map((category) => {
      const bucket = buckets.get(category) ?? { bytes: 0n, count: 0 };
      return {
        category,
        bytes: bucket.bytes.toString(),
        count: bucket.count,
      };
    });
  }

  private computeLargestFolders(
    folders: ReadonlyArray<{
      id: string;
      name: string;
      relativePath: string;
      colorHex: string | null;
    }>,
    files: ReadonlyArray<{
      folderId: string | null;
      relativePath: string;
      sizeBytes: bigint;
    }>,
  ): LargestFolderEntry[] {
    const totals = folders.map((folder) => {
      const prefix = `${folder.relativePath}/`;
      let bytes = 0n;
      let fileCount = 0;

      for (const file of files) {
        if (
          file.folderId === folder.id ||
          file.relativePath.startsWith(prefix)
        ) {
          bytes += file.sizeBytes;
          fileCount += 1;
        }
      }

      return {
        id: folder.id,
        name: folder.name,
        relativePath: folder.relativePath,
        colorHex: folder.colorHex,
        bytes,
        fileCount,
      };
    });

    totals.sort((a, b) => {
      if (a.bytes === b.bytes) return b.fileCount - a.fileCount;
      return a.bytes > b.bytes ? -1 : 1;
    });

    return totals.slice(0, 6).map((entry) => ({
      id: entry.id,
      name: entry.name,
      relativePath: entry.relativePath,
      colorHex: entry.colorHex,
      bytes: entry.bytes.toString(),
      fileCount: entry.fileCount,
    }));
  }

  private computeMonthlyGrowth(
    files: ReadonlyArray<{ sizeBytes: bigint; createdAt: Date }>,
  ): MonthlyGrowthEntry[] {
    const now = new Date();
    const months: string[] = [];
    const bucketMap = new Map<string, { bytes: bigint; count: number }>();

    for (let offset = 5; offset >= 0; offset -= 1) {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1),
      );
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      months.push(key);
      bucketMap.set(key, { bytes: 0n, count: 0 });
    }

    for (const file of files) {
      const key = `${file.createdAt.getUTCFullYear()}-${String(file.createdAt.getUTCMonth() + 1).padStart(2, '0')}`;
      const bucket = bucketMap.get(key);
      if (bucket) {
        bucket.bytes += file.sizeBytes;
        bucket.count += 1;
      }
    }

    return months.map((month) => {
      const bucket = bucketMap.get(month) ?? { bytes: 0n, count: 0 };
      return {
        month,
        bytesAdded: bucket.bytes.toString(),
        filesAdded: bucket.count,
      };
    });
  }

  private classifyCategory(
    mimeType: string,
    fileName: string,
  ): StorageFileCategory {
    const mime = mimeType.toLowerCase().split(';')[0].trim();
    const ext = path.extname(fileName).toLowerCase();

    if (mime.startsWith('image/')) {
      return 'photos';
    }
    if (mime.startsWith('video/')) {
      return 'videos';
    }
    if (mime.startsWith('audio/')) {
      return 'music';
    }
    if (ARCHIVE_MIME_TYPES.has(mime) || ARCHIVE_EXTENSIONS.has(ext)) {
      return 'archives';
    }
    if (DOCUMENT_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
      return 'documents';
    }
    return 'other';
  }

  private parseStoredLayout(raw: Prisma.JsonValue | null): DashboardWidgetConfig[] {
    if (!Array.isArray(raw) || raw.length === 0) {
      return DEFAULT_DASHBOARD_LAYOUT.map((w) => ({ ...w }));
    }

    const validIdSet = new Set<string>(VALID_DASHBOARD_WIDGET_IDS);
    const validSizeSet = new Set<string>(VALID_DASHBOARD_WIDGET_SIZES);
    const parsed: DashboardWidgetConfig[] = [];

    for (const entry of raw) {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        continue;
      }
      const record = entry as Record<string, unknown>;
      const id = record.id;
      const visible = record.visible;
      const size = record.size;
      const order = record.order;

      if (
        typeof id === 'string' &&
        validIdSet.has(id) &&
        typeof visible === 'boolean' &&
        typeof size === 'string' &&
        validSizeSet.has(size) &&
        typeof order === 'number' &&
        Number.isInteger(order)
      ) {
        parsed.push({
          id: id as DashboardWidgetId,
          visible,
          size: size as DashboardWidgetSize,
          order,
        });
      }
    }

    if (parsed.length === 0) {
      return DEFAULT_DASHBOARD_LAYOUT.map((w) => ({ ...w }));
    }

    return parsed.sort((a, b) => a.order - b.order);
  }

  private isAdminRole(role: UserRole): boolean {
    return role === UserRole.SUPER_ADMIN || role === UserRole.ADMIN;
  }

  private isSecurityAction(action: string): boolean {
    const upper = action.toUpperCase();
    return SECURITY_ACTION_PREFIXES.some((prefix) => upper.startsWith(prefix));
  }

  private toFolderDto(folder: Folder): FolderItemDto {
    return {
      id: folder.id,
      parentId: folder.parentId,
      name: folder.name,
      relativePath: folder.relativePath,
      colorHex: folder.colorHex,
      icon: folder.icon,
      isFavorite: folder.isFavorite,
      isTrashed: folder.isTrashed,
      trashedAt: folder.trashedAt ? folder.trashedAt.toISOString() : null,
      createdAt: folder.createdAt.toISOString(),
      updatedAt: folder.updatedAt.toISOString(),
    };
  }

  private toFileDto(file: FileItem): FileItemDto {
    return {
      id: file.id,
      folderId: file.folderId,
      name: file.name,
      relativePath: file.relativePath,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes.toString(),
      sha256Hash: file.sha256Hash,
      tags: file.tags,
      isFavorite: file.isFavorite,
      isTrashed: file.isTrashed,
      trashedAt: file.trashedAt ? file.trashedAt.toISOString() : null,
      createdAt: file.createdAt.toISOString(),
      updatedAt: file.updatedAt.toISOString(),
    };
  }

  private toAuditDto(log: AuditLog): SecurityAuditItem {
    return {
      id: log.id,
      action: log.action,
      ipAddress: log.ipAddress,
      userAgent: log.userAgent,
      approvedByMasterPin: log.approvedByMasterPin,
      createdAt: log.createdAt.toISOString(),
    };
  }
}
