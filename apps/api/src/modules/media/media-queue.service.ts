import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MediaQueueStatsDto } from '@fmkal/shared';
import type { PhotoMetadata } from '@prisma/client';
import { Queue, Worker, type Job } from 'bullmq';
import exifr from 'exifr';
import * as fsp from 'fs/promises';
import Redis from 'ioredis';
import * as path from 'path';
import sharp from 'sharp';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageEngineService } from '../storage/storage-engine.service';

const MEDIA_QUEUE_NAME = 'fmkal-media-jobs';
const PHOTO_JOB_NAME = 'process-photo';
const SHARP_MAX_INPUT_PIXELS = 40_000_000;
const THUMB_SM_WIDTH = 320;
const THUMB_SM_QUALITY = 75;
const THUMB_MD_WIDTH = 1024;
const THUMB_MD_QUALITY = 82;
const DEFAULT_MARKER_FILE = '.fmkal-pool-marker';

interface MediaPhotoJobPayload {
  fileId: string;
}

interface ParsedExifData {
  latitude?: unknown;
  longitude?: unknown;
  Make?: unknown;
  Model?: unknown;
  LensModel?: unknown;
  ISO?: unknown;
  FNumber?: unknown;
  ExposureTime?: unknown;
  DateTimeOriginal?: unknown;
}

interface ExtractedExifFields {
  takenAt: Date | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lens: string | null;
  iso: number | null;
  aperture: string | null;
  shutterSpeed: string | null;
  latitude: number | null;
  longitude: number | null;
}

@Injectable()
export class MediaQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaQueueService.name);

  private queue: Queue<MediaPhotoJobPayload> | null = null;
  private worker: Worker<MediaPhotoJobPayload> | null = null;
  private queueConnection: Redis | null = null;
  private workerConnection: Redis | null = null;
  private redisAvailable = false;
  private isShuttingDown = false;

  // In-process fallback state when Redis is unavailable
  private readonly fallbackPendingIds = new Set<string>();
  private readonly fallbackQueue: string[] = [];
  private fallbackProcessing = false;
  private fallbackActiveCount = 0;
  private fallbackCompletedCount = 0;
  private fallbackFailedCount = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageEngine: StorageEngineService,
    private readonly configService: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    const redisUrl =
      this.configService.get<string>('REDIS_URL')?.trim() ||
      'redis://localhost:6379';

    const reachable = await this.probeRedis(redisUrl);
    if (!reachable) {
      this.redisAvailable = false;
      this.logger.warn(
        `Redis is unreachable (${this.sanitizeRedisUrlForLog(redisUrl)}); MediaQueueService running in in-process fallback mode.`,
      );
      return;
    }

    try {
      this.queueConnection = new Redis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: true,
        retryStrategy: (times: number) => {
          if (this.isShuttingDown || times > 5) {
            return null;
          }
          return Math.min(times * 500, 3000);
        },
      });

      this.workerConnection = new Redis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: true,
        retryStrategy: (times: number) => {
          if (this.isShuttingDown || times > 5) {
            return null;
          }
          return Math.min(times * 500, 3000);
        },
      });

      this.attachConnectionListeners(this.queueConnection, 'queue');
      this.attachConnectionListeners(this.workerConnection, 'worker');

      this.queue = new Queue<MediaPhotoJobPayload>(MEDIA_QUEUE_NAME, {
        connection: this.queueConnection,
        defaultJobOptions: {
          attempts: 3,
          backoff: {
            type: 'exponential',
            delay: 2000,
          },
          removeOnComplete: 500,
          removeOnFail: 200,
        },
      });

      this.queue.on('error', (err: Error) => {
        this.redisAvailable = false;
        this.logger.warn(`BullMQ queue error: ${err.message}`);
      });

      this.worker = new Worker<MediaPhotoJobPayload>(
        MEDIA_QUEUE_NAME,
        async (job: Job<MediaPhotoJobPayload>) => {
          if (job.name === PHOTO_JOB_NAME && job.data?.fileId) {
            await this.processPhoto(job.data.fileId);
          }
        },
        {
          connection: this.workerConnection,
          concurrency: 2,
        },
      );

      this.worker.on('error', (err: Error) => {
        this.redisAvailable = false;
        this.logger.warn(`BullMQ worker error: ${err.message}`);
      });

      this.worker.on('failed', (job, err: Error) => {
        this.logger.warn(
          `Media job failed (id=${job?.id ?? 'unknown'}, fileId=${job?.data?.fileId ?? 'unknown'}): ${err.message}`,
        );
      });

      this.redisAvailable = true;
      this.logger.log(
        `BullMQ media queue "${MEDIA_QUEUE_NAME}" initialized with Redis.`,
      );
    } catch (error) {
      this.redisAvailable = false;
      this.logger.warn(
        `Failed to initialize BullMQ; falling back to in-process execution: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
      await this.closeBullResources();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    await this.closeBullResources();
  }

  async enqueuePhotoProcessing(fileId: string): Promise<void> {
    if (this.redisAvailable && this.queue) {
      try {
        await this.queue.add(
          PHOTO_JOB_NAME,
          { fileId },
          {
            jobId: `photo-${fileId}`,
          },
        );
        return;
      } catch (error) {
        this.redisAvailable = false;
        this.logger.warn(
          `BullMQ enqueue failed for file ${fileId}; using in-process fallback: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }

    this.enqueueFallback(fileId);
  }

  async getQueueStats(): Promise<MediaQueueStatsDto> {
    if (this.redisAvailable && this.queue) {
      try {
        const counts = await this.queue.getJobCounts(
          'waiting',
          'active',
          'completed',
          'failed',
          'delayed',
        );
        return {
          waiting: (counts.waiting ?? 0) + (counts.delayed ?? 0),
          active: counts.active ?? 0,
          completed: counts.completed ?? 0,
          failed: counts.failed ?? 0,
          redisAvailable: true,
        };
      } catch (error) {
        this.redisAvailable = false;
        this.logger.warn(
          `Failed to read BullMQ stats; reporting fallback stats: ${
            error instanceof Error ? error.message : 'unknown error'
          }`,
        );
      }
    }

    return {
      waiting: this.fallbackQueue.length,
      active: this.fallbackActiveCount,
      completed: this.fallbackCompletedCount,
      failed: this.fallbackFailedCount,
      redisAvailable: false,
    };
  }

  /**
   * Processes a photo file: verifies Mount Guard + Safe Path + Symlink safety,
   * generates WebP thumbnails (sm 320px q75, md 1024px q82), extracts EXIF/GPS
   * and dimensions, and upserts PhotoMetadata.
   */
  async processPhoto(fileId: string): Promise<PhotoMetadata | null> {
    const file = await this.prisma.fileItem.findFirst({
      where: {
        id: fileId,
        isTrashed: false,
        isVaultItem: false,
        mimeType: { startsWith: 'image/' },
      },
      include: {
        storagePool: true,
        owner: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    if (!file || !file.storagePool || !file.owner) {
      return null;
    }

    const poolRoot = path.resolve(file.storagePool.mountPath);
    const markerFile = file.storagePool.markerFile || DEFAULT_MARKER_FILE;

    await this.storageEngine.assertMountReady(poolRoot, markerFile);

    const sourcePath = this.storageEngine.getUserItemPath(
      poolRoot,
      file.owner.username,
      file.relativePath,
    );
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, sourcePath);

    const buffer = await fsp.readFile(sourcePath);

    const sharpMeta = await sharp(buffer, {
      limitInputPixels: SHARP_MAX_INPUT_PIXELS,
    }).metadata();

    const safeOwnerId = this.storageEngine.sanitizeSegment(file.ownerId);
    const safeFileId = this.storageEngine.sanitizeSegment(file.id);

    const thumbDir = this.storageEngine.resolveSafePath(
      poolRoot,
      '.thumbs',
      safeOwnerId,
      safeFileId,
    );
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, thumbDir);
    await fsp.mkdir(thumbDir, { recursive: true });

    const thumbSmAbs = this.storageEngine.resolveSafePath(
      poolRoot,
      '.thumbs',
      safeOwnerId,
      safeFileId,
      'sm.webp',
    );
    const thumbMdAbs = this.storageEngine.resolveSafePath(
      poolRoot,
      '.thumbs',
      safeOwnerId,
      safeFileId,
      'md.webp',
    );

    await this.storageEngine.assertNoSymlinkEscape(poolRoot, thumbSmAbs);
    await this.storageEngine.assertNoSymlinkEscape(poolRoot, thumbMdAbs);

    await Promise.all([
      sharp(buffer, { limitInputPixels: SHARP_MAX_INPUT_PIXELS })
        .rotate()
        .resize({ width: THUMB_SM_WIDTH, withoutEnlargement: true })
        .webp({ quality: THUMB_SM_QUALITY })
        .toFile(thumbSmAbs),
      sharp(buffer, { limitInputPixels: SHARP_MAX_INPUT_PIXELS })
        .rotate()
        .resize({ width: THUMB_MD_WIDTH, withoutEnlargement: true })
        .webp({ quality: THUMB_MD_QUALITY })
        .toFile(thumbMdAbs),
    ]);

    const thumbSmRel = `.thumbs/${safeOwnerId}/${safeFileId}/sm.webp`;
    const thumbMdRel = `.thumbs/${safeOwnerId}/${safeFileId}/md.webp`;

    const exif = await this.extractExif(buffer);

    const width =
      typeof sharpMeta.width === 'number' && Number.isFinite(sharpMeta.width)
        ? sharpMeta.width
        : null;
    const height =
      typeof sharpMeta.height === 'number' && Number.isFinite(sharpMeta.height)
        ? sharpMeta.height
        : null;

    const now = new Date();
    return this.prisma.photoMetadata.upsert({
      where: { fileId: file.id },
      create: {
        fileId: file.id,
        width,
        height,
        takenAt: exif.takenAt,
        cameraMake: exif.cameraMake,
        cameraModel: exif.cameraModel,
        lens: exif.lens,
        iso: exif.iso,
        aperture: exif.aperture,
        shutterSpeed: exif.shutterSpeed,
        latitude: exif.latitude,
        longitude: exif.longitude,
        thumbSmPath: thumbSmRel,
        thumbMdPath: thumbMdRel,
        processedAt: now,
      },
      update: {
        width,
        height,
        takenAt: exif.takenAt,
        cameraMake: exif.cameraMake,
        cameraModel: exif.cameraModel,
        lens: exif.lens,
        iso: exif.iso,
        aperture: exif.aperture,
        shutterSpeed: exif.shutterSpeed,
        latitude: exif.latitude,
        longitude: exif.longitude,
        thumbSmPath: thumbSmRel,
        thumbMdPath: thumbMdRel,
        processedAt: now,
      },
    });
  }

  private async extractExif(buffer: Buffer): Promise<ExtractedExifFields> {
    const empty: ExtractedExifFields = {
      takenAt: null,
      cameraMake: null,
      cameraModel: null,
      lens: null,
      iso: null,
      aperture: null,
      shutterSpeed: null,
      latitude: null,
      longitude: null,
    };

    try {
      const raw = (await exifr.parse(buffer, {
        gps: true,
      })) as ParsedExifData | undefined | null;

      if (!raw || typeof raw !== 'object') {
        return empty;
      }

      const rawLat =
        typeof raw.latitude === 'number' &&
        Number.isFinite(raw.latitude) &&
        raw.latitude >= -90 &&
        raw.latitude <= 90
          ? raw.latitude
          : null;
      const rawLng =
        typeof raw.longitude === 'number' &&
        Number.isFinite(raw.longitude) &&
        raw.longitude >= -180 &&
        raw.longitude <= 180
          ? raw.longitude
          : null;

      const hasValidGps = rawLat !== null && rawLng !== null;

      return {
        takenAt: this.parseExifDate(raw.DateTimeOriginal),
        cameraMake: this.parseCleanString(raw.Make),
        cameraModel: this.parseCleanString(raw.Model),
        lens: this.parseCleanString(raw.LensModel),
        iso: this.parsePositiveInt(raw.ISO),
        aperture: this.formatAperture(raw.FNumber),
        shutterSpeed: this.formatShutterSpeed(raw.ExposureTime),
        latitude: hasValidGps ? rawLat : null,
        longitude: hasValidGps ? rawLng : null,
      };
    } catch {
      return empty;
    }
  }

  private parseExifDate(value: unknown): Date | null {
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      return value;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    return null;
  }

  private parseCleanString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const cleaned = value.replace(/\0/g, '').trim();
    return cleaned.length > 0 ? cleaned.slice(0, 200) : null;
  }

  private parsePositiveInt(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return Math.round(value);
    }
    if (Array.isArray(value) && value.length > 0) {
      return this.parsePositiveInt(value[0]);
    }
    return null;
  }

  private formatAperture(value: unknown): string | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }
    const rounded = Number(value.toFixed(1));
    return `f/${rounded}`;
  }

  private formatShutterSpeed(value: unknown): string | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      return null;
    }
    if (value < 1) {
      const denominator = Math.max(1, Math.round(1 / value));
      return `1/${denominator}s`;
    }
    return `${Number(value.toFixed(2))}s`;
  }

  private enqueueFallback(fileId: string): void {
    if (this.isShuttingDown || this.fallbackPendingIds.has(fileId)) {
      return;
    }
    this.fallbackPendingIds.add(fileId);
    this.fallbackQueue.push(fileId);
    if (!this.fallbackProcessing) {
      setImmediate(() => {
        void this.drainFallbackQueue();
      });
    }
  }

  private async drainFallbackQueue(): Promise<void> {
    if (this.fallbackProcessing) {
      return;
    }
    this.fallbackProcessing = true;

    try {
      while (!this.isShuttingDown && this.fallbackQueue.length > 0) {
        const nextFileId = this.fallbackQueue.shift();
        if (!nextFileId) {
          continue;
        }

        this.fallbackActiveCount += 1;
        try {
          await this.processPhoto(nextFileId);
          this.fallbackCompletedCount += 1;
        } catch (error) {
          this.fallbackFailedCount += 1;
          this.logger.warn(
            `In-process photo processing failed for file ${nextFileId}: ${
              error instanceof Error ? error.message : 'unknown error'
            }`,
          );
        } finally {
          this.fallbackActiveCount = Math.max(0, this.fallbackActiveCount - 1);
          this.fallbackPendingIds.delete(nextFileId);
        }
      }
    } finally {
      this.fallbackProcessing = false;
    }
  }

  private async probeRedis(redisUrl: string): Promise<boolean> {
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 1000,
      enableOfflineQueue: false,
      retryStrategy: () => null,
    });
    client.on('error', () => {
      // Handled gracefully by probeRedis
    });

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

  private attachConnectionListeners(
    client: Redis,
    role: 'queue' | 'worker',
  ): void {
    client.on('ready', () => {
      if (!this.isShuttingDown) {
        this.redisAvailable = true;
      }
    });
    client.on('error', (err: Error) => {
      this.redisAvailable = false;
      if (!this.isShuttingDown) {
        this.logger.warn(`Redis ${role} connection error: ${err.message}`);
      }
    });
    client.on('close', () => {
      this.redisAvailable = false;
    });
  }

  private async closeBullResources(): Promise<void> {
    const worker = this.worker;
    const queue = this.queue;
    const workerConn = this.workerConnection;
    const queueConn = this.queueConnection;

    this.worker = null;
    this.queue = null;
    this.workerConnection = null;
    this.queueConnection = null;
    this.redisAvailable = false;

    try {
      if (worker) {
        await worker.close();
      }
    } catch (error) {
      this.logger.warn(
        `Error closing BullMQ worker: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }

    try {
      if (queue) {
        await queue.close();
      }
    } catch (error) {
      this.logger.warn(
        `Error closing BullMQ queue: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }

    try {
      workerConn?.disconnect();
    } catch {
      // ignore disconnect errors during shutdown
    }

    try {
      queueConn?.disconnect();
    } catch {
      // ignore disconnect errors during shutdown
    }
  }

  private sanitizeRedisUrlForLog(rawUrl: string): string {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.password) {
        parsed.password = '***';
      }
      return parsed.toString();
    } catch {
      return 'redis://<invalid-url>';
    }
  }
}
