import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  Res,
  StreamableFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { extractRequestMeta } from '../../common/request-ip.util';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import { diskStorage } from 'multer';
import * as os from 'os';
import type {
  ApiResponse,
  FileItemDto,
  PublicLinkInfoResponse,
} from '@fmkal/shared';
import { PublicLinkDownloadDto } from './dto/sharing.dto';
import { PublicFileDropGuard } from './public-file-drop.guard';
import { SharingService, type SharingRequestMeta } from './sharing.service';

const MAX_FILE_DROP_BYTES = 100 * 1024 * 1024; // 100 MB per dropped file

@Controller('public')
export class PublicLinkController {
  constructor(private readonly sharingService: SharingService) {}

  @Get(':token')
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  async getPublicLinkInfo(
    @Param('token') token: string,
  ): Promise<ApiResponse<PublicLinkInfoResponse>> {
    const data = await this.sharingService.getPublicLinkInfo(token);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':token/download')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  async downloadPublicFile(
    @Param('token') token: string,
    @Body() dto: PublicLinkDownloadDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const prepared = await this.sharingService.preparePublicDownload(
      token,
      dto.password,
      this.extractMeta(req),
    );

    const asciiFallback = prepared.fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
    const encodedUtf8 = encodeURIComponent(prepared.fileName);

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', prepared.mimeType || 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
    );

    const stream = fs.createReadStream(prepared.absPath);
    return new StreamableFile(stream);
  }

  @Post(':token/drop')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { ttl: 60_000, limit: 8 } })
  @UseGuards(PublicFileDropGuard)
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: os.tmpdir(),
        filename: (_req, _file, cb) => {
          cb(null, `fmkal-drop-${randomUUID()}`);
        },
      }),
      limits: {
        fileSize: MAX_FILE_DROP_BYTES,
        files: 10,
      },
    }),
  )
  async dropFiles(
    @Param('token') token: string,
    @Headers('x-link-password') linkPassword: string | undefined,
    @UploadedFiles() files: Express.Multer.File[],
    @Req() req: Request,
  ): Promise<ApiResponse<FileItemDto[]>> {
    try {
      const data = await this.sharingService.handlePublicFileDrop(
        token,
        linkPassword,
        files,
        this.extractMeta(req),
      );

      return {
        success: true,
        data,
        timestamp: new Date().toISOString(),
      };
    } finally {
      if (Array.isArray(files)) {
        await Promise.all(
          files
            .filter((f) => typeof f?.path === 'string' && f.path.length > 0)
            .map((f) => fsp.rm(f.path, { force: true }).catch(() => undefined)),
        );
      }
    }
  }

  private extractMeta(req: Request): SharingRequestMeta {
    return extractRequestMeta(req);
  }
}
