import { Controller, Get, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import type { ApiResponse, SystemHealthStatus } from '@fmkal/shared';
import { PrismaService } from '../../prisma/prisma.service';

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
        version: '0.1.0',
        initialized,
        database: dbOk ? 'connected' : 'disconnected',
        redis: redisOk ? 'connected' : 'disconnected',
        uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      },
      timestamp: new Date().toISOString(),
    };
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
