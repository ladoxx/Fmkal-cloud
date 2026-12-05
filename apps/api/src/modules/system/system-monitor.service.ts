import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeviceOpStatus,
  DeviceStatus,
  type GpuMetricsDto,
  type SystemMetricsDto,
} from '@fmkal/shared';
import { execFile } from 'child_process';
import Redis from 'ioredis';
import * as net from 'net';
import * as os from 'os';
import { promisify } from 'util';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageEngineService } from '../storage/storage-engine.service';

const execFileAsync = promisify(execFile);

@Injectable()
export class SystemMonitorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    private readonly storageEngine: StorageEngineService,
  ) {}

  async getMetrics(): Promise<SystemMetricsDto> {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = Math.max(0, totalMem - freeMem);
    const memoryUsagePercent =
      totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;

    const rawLoad = os.loadavg();
    const cpuLoadAvg: [number, number, number] = [
      Math.round((rawLoad[0] ?? 0) * 100) / 100,
      Math.round((rawLoad[1] ?? 0) * 100) / 100,
      Math.round((rawLoad[2] ?? 0) * 100) / 100,
    ];

    const [
      gpu,
      dbOk,
      redisOk,
      clamavOk,
      onlyofficeOk,
      storagePools,
      connectedAgents,
      totalDevices,
      pendingOps,
      activeSyncGroups,
      activeDeviceShares,
    ] = await Promise.all([
      this.probeGpu(),
      this.prisma.isHealthy(),
      this.probeRedis(),
      this.probeClamAv(),
      this.probeOnlyOffice(),
      this.storageEngine.listPoolsWithStats(),
      this.prisma.storageDevice.count({
        where: { status: DeviceStatus.ONLINE, revokedAt: null },
      }),
      this.prisma.storageDevice.count({
        where: { status: { not: DeviceStatus.REVOKED }, revokedAt: null },
      }),
      this.prisma.pendingDeviceOperation.count({
        where: { status: DeviceOpStatus.PENDING },
      }),
      this.prisma.syncGroup.count({
        where: { isActive: true },
      }),
      this.prisma.devicePublicShare.count({
        where: { isActive: true },
      }),
    ]);

    return {
      hostname: os.hostname(),
      platform: `${os.platform()} ${os.release()}`,
      uptimeSeconds: Math.floor(os.uptime()),
      cpuCores: os.cpus().length,
      cpuLoadAvg,
      memoryTotalBytes: totalMem.toString(),
      memoryUsedBytes: usedMem.toString(),
      memoryUsagePercent,
      gpu,
      services: {
        database: dbOk,
        redis: redisOk,
        clamav: clamavOk,
        onlyoffice: onlyofficeOk,
      },
      storagePools,
      v2Gateway: {
        connectedAgents,
        totalDevices,
        pendingOps,
        activeSyncGroups,
        activeDeviceShares,
      },
      timestamp: new Date().toISOString(),
    };
  }

  private async probeGpu(): Promise<GpuMetricsDto> {
    const unavailable: GpuMetricsDto = {
      available: false,
      name: null,
      vramTotalMb: null,
      vramUsedMb: null,
      utilizationPercent: null,
    };

    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        [
          '--query-gpu=name,memory.total,memory.used,utilization.gpu',
          '--format=csv,noheader,nounits',
        ],
        {
          timeout: 3000,
          windowsHide: true,
        },
      );

      const firstLine = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);

      if (!firstLine) {
        return unavailable;
      }

      const parts = firstLine.split(',').map((p) => p.trim());
      if (parts.length < 4) {
        return unavailable;
      }

      const vramTotal = Number(parts[1]);
      const vramUsed = Number(parts[2]);
      const util = Number(parts[3]);

      return {
        available: true,
        name: parts[0] || null,
        vramTotalMb: Number.isFinite(vramTotal) ? vramTotal : null,
        vramUsedMb: Number.isFinite(vramUsed) ? vramUsed : null,
        utilizationPercent: Number.isFinite(util) ? util : null,
      };
    } catch {
      return unavailable;
    }
  }

  private async probeRedis(): Promise<boolean> {
    const redisUrl = this.configService.get<string>(
      'REDIS_URL',
      'redis://localhost:6379',
    );
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1500,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on('error', () => undefined);

    try {
      await client.connect();
      const pong = await client.ping();
      return pong === 'PONG';
    } catch {
      return false;
    } finally {
      client.disconnect();
    }
  }

  private async probeClamAv(): Promise<boolean> {
    const host = this.configService.get<string>('CLAMAV_HOST')?.trim();
    if (!host) {
      return false;
    }
    const port = Number(this.configService.get<string>('CLAMAV_PORT', '3310'));
    return this.tcpProbe(host, Number.isFinite(port) ? port : 3310, 1500);
  }

  private async probeOnlyOffice(): Promise<boolean> {
    const enabled =
      this.configService.get<string>('ONLYOFFICE_ENABLED', 'false') === 'true';
    if (!enabled) {
      return false;
    }

    const baseUrl = this.configService.get<string>('ONLYOFFICE_URL')?.trim();
    if (!baseUrl) {
      return false;
    }

    try {
      const normalized = baseUrl.replace(/\/+$/, '');
      const res = await fetch(`${normalized}/healthcheck`, {
        method: 'GET',
        signal: AbortSignal.timeout(2000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private tcpProbe(
    host: string,
    port: number,
    timeoutMs: number,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = net.createConnection({ host, port });
      let settled = false;

      const finish = (ok: boolean): void => {
        if (!settled) {
          settled = true;
          socket.destroy();
          resolve(ok);
        }
      };

      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false));
      socket.once('error', () => finish(false));
    });
  }
}
