import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type {
  ApiResponse,
  MusicPlaylistDto,
  MusicStreamTokenResponse,
  MusicTrackDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CreateMusicPlaylistDto,
  ListMusicTracksQueryDto,
  PlaylistItemsDto,
  UpdateMusicPlaylistDto,
} from './dto/music.dto';
import { MusicService } from './music.service';

@Controller('music')
export class MusicController {
  constructor(private readonly musicService: MusicService) {}

  @Get('tracks')
  @UseGuards(JwtAuthGuard)
  async listTracks(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListMusicTracksQueryDto,
  ): Promise<ApiResponse<MusicTrackDto[]>> {
    const data = await this.musicService.listTracks(user, query);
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
  ): Promise<ApiResponse<MusicTrackDto[]>> {
    const data = await this.musicService.getPlayHistory(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('scan')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async scanTracks(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<{ processed: number }>> {
    const data = await this.musicService.scanTracks(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('play/:token')
  async playByToken(
    @Param('token') token: string,
    @Headers('range') rangeHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.musicService.streamByToken(token, rangeHeader);

    if (payload.unsatisfiable) {
      res.setHeader('Content-Range', `bytes */${payload.fileSize}`);
      throw new HttpException(
        {
          code: 'RANGE_NOT_SATISFIABLE',
          messageKey: 'errors.invalidRange',
        },
        HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE,
      );
    }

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

  @Post('tracks/:fileId/stream-token')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async createStreamToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
  ): Promise<ApiResponse<MusicStreamTokenResponse>> {
    const data = await this.musicService.createStreamToken(user, fileId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('tracks/:fileId/cover')
  @UseGuards(JwtAuthGuard)
  async getCover(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.musicService.getCover(user, fileId);

    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('Content-Length', payload.sizeBytes);

    return new StreamableFile(payload.stream);
  }

  @Get('playlists')
  @UseGuards(JwtAuthGuard)
  async listPlaylists(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<MusicPlaylistDto[]>> {
    const data = await this.musicService.listPlaylists(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('playlists')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  async createPlaylist(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateMusicPlaylistDto,
  ): Promise<ApiResponse<MusicPlaylistDto>> {
    const data = await this.musicService.createPlaylist(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('playlists/:id')
  @UseGuards(JwtAuthGuard)
  async updatePlaylist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) playlistId: string,
    @Body() dto: UpdateMusicPlaylistDto,
  ): Promise<ApiResponse<MusicPlaylistDto>> {
    const data = await this.musicService.updatePlaylist(user, playlistId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('playlists/:id')
  @UseGuards(JwtAuthGuard)
  async deletePlaylist(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) playlistId: string,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.musicService.deletePlaylist(user, playlistId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('playlists/:id/items')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async addPlaylistItems(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) playlistId: string,
    @Body() dto: PlaylistItemsDto,
  ): Promise<ApiResponse<MusicPlaylistDto>> {
    const data = await this.musicService.addPlaylistItems(
      user,
      playlistId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('playlists/:id/items/:fileId')
  @UseGuards(JwtAuthGuard)
  async removePlaylistItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) playlistId: string,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
  ): Promise<ApiResponse<MusicPlaylistDto>> {
    const data = await this.musicService.removePlaylistItem(
      user,
      playlistId,
      fileId,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
