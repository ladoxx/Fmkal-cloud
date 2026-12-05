import * as fs from 'node:fs';
import * as path from 'node:path';
import { Controller, Get, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import type {
  ApiResponse,
  SystemAnnouncementDto,
  SystemAnnouncementLevel,
  SystemHealthStatus,
} from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';

function resolveAppVersion(): string {
  const versionCandidates = [
    path.resolve(process.cwd(), 'VERSION'),
    path.resolve(process.cwd(), '../../VERSION'),
  ];
  for (const candidate of versionCandidates) {
    try {
      const content = fs.readFileSync(candidate, 'utf8').trim();
      if (content) return content;
    } catch {
      // try next
    }
  }
  const pkgCandidates = [
    path.resolve(process.cwd(), 'package.json'),
    path.resolve(process.cwd(), '../../package.json'),
  ];
  for (const candidate of pkgCandidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
        version?: string;
      };
      if (parsed.version?.trim()) return parsed.version.trim();
    } catch {
      // try next
    }
  }
  return '2.0.0.0';
}

const APP_VERSION = resolveAppVersion();

@Controller('health')
export class HealthController implements OnModuleDestroy {
  private readonly startedAt = Date.now();
  private readonly redisClient: Redis;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    const redisUrl = this.config.get<string>('REDIS_URL', 'redis://localhost:6379');
    this.redisClient = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    this.redisClient.on('error', () => {
      // Handled gracefully by checkRedis()
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.redisClient.disconnect();
  }

  @Get()
  async getHealth(): Promise<ApiResponse<SystemHealthStatus>> {
    const [dbOk, redisOk] = await Promise.all([
      this.prisma.isHealthy(),
      this.checkRedis(),
    ]);

    let initialized = false;
    let maintenance = false;

    if (dbOk) {
      try {
        const sysConfig = await this.prisma.systemConfig.findUnique({
          where: { id: 'default' },
        });
        initialized = sysConfig?.initialized ?? false;
        maintenance = sysConfig?.maintenanceMode ?? false;
      } catch {
        initialized = false;
      }
    }

    const status: SystemHealthStatus['status'] = maintenance
      ? 'maintenance'
      : dbOk && redisOk
        ? 'ok'
        : 'degraded';

    return {
      success: true,
      data: {
        status,
        service: 'fmkal-cloud-api',
        version: APP_VERSION,
        initialized,
        database: dbOk ? 'connected' : 'disconnected',
        redis: redisOk ? 'connected' : 'disconnected',
        uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      },
      timestamp: new Date().toISOString(),
    };
  }

  @Get('announcement')
  async getAnnouncement(): Promise<ApiResponse<SystemAnnouncementDto>> {
    try {
      const config = await this.prisma.systemConfig.findUnique({
        where: { id: 'default' },
        select: {
          announcementActive: true,
          announcementLevel: true,
          announcementText: true,
        },
      });
      return {
        success: true,
        data: {
          active: Boolean(
            config?.announcementActive && config?.announcementText?.trim(),
          ),
          level:
            (config?.announcementLevel as SystemAnnouncementLevel) ?? 'info',
          text: config?.announcementText?.trim() ?? '',
        },
        timestamp: new Date().toISOString(),
      };
    } catch {
      return {
        success: true,
        data: { active: false, level: 'info', text: '' },
        timestamp: new Date().toISOString(),
      };
    }
  }

  private async checkRedis(): Promise<boolean> {
    try {
      if (this.redisClient.status !== 'ready') {
        await this.redisClient.connect();
      }
      const pong = await this.redisClient.ping();
      return pong === 'PONG';
    } catch {
      return false;
    }
  }
}
