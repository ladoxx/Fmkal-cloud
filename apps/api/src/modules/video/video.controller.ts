import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type {
  ApiResponse,
  VideoFolderOptionDto,
  VideoItemDto,
  VideoStreamTokenResponse,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ListVideosQueryDto, VideoWatchProgressDto } from './dto/video.dto';
import {
  VideoService,
  type VideoWatchProgressSummary,
} from './video.service';

@Controller('video')
export class VideoController {
  constructor(private readonly videoService: VideoService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  async listVideos(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListVideosQueryDto,
  ): Promise<ApiResponse<VideoItemDto[]>> {
    const data = await this.videoService.listVideos(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('folders')
  @UseGuards(JwtAuthGuard)
  async listFolders(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<VideoFolderOptionDto[]>> {
    const data = await this.videoService.listVideoFolders(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('history')
  @UseGuards(JwtAuthGuard)
  async getHistory(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<VideoItemDto[]>> {
    const data = await this.videoService.getWatchHistory(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('scan')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async scanVideos(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<{ processed: number }>> {
    const data = await this.videoService.scanVideos(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Unauthenticated endpoint validated strictly via signed short-lived
   * JWT stream token (`purpose: 'video-stream'`). Supports HTTP Range requests
   * (206 Partial Content / 200 OK) for smooth seeking.
   */
  @Get('play/:token')
  async playByToken(
    @Param('token') token: string,
    @Headers('range') rangeHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.videoService.streamByToken(token, rangeHeader);

    res.status(payload.statusCode);
    res.setHeader('Content-Type', payload.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', payload.contentLength);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    if (payload.contentRange) {
      res.setHeader('Content-Range', payload.contentRange);
    }

    return new StreamableFile(payload.stream);
  }

  @Post(':fileId/stream-token')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async createStreamToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
  ): Promise<ApiResponse<VideoStreamTokenResponse>> {
    const data = await this.videoService.createStreamToken(user, fileId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':fileId/poster')
  @UseGuards(JwtAuthGuard)
  async getPoster(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.videoService.getPoster(user, fileId);

    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('Content-Length', payload.sizeBytes);

    return new StreamableFile(payload.stream);
  }

  @Get(':fileId/subtitles/:subFileId')
  @UseGuards(JwtAuthGuard)
  async getSubtitle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Param('subFileId', new ParseUUIDPipe()) subFileId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const vtt = await this.videoService.getSubtitleVtt(
      user,
      fileId,
      subFileId,
    );

    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    return vtt;
  }

  @Put(':fileId/progress')
  @UseGuards(JwtAuthGuard)
  async updateProgress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Body() dto: VideoWatchProgressDto,
  ): Promise<ApiResponse<VideoWatchProgressSummary>> {
    const data = await this.videoService.updateWatchProgress(user, fileId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
