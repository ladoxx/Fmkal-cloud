import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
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
  MediaQueueStatsDto,
  PhotoAlbumDto,
  PhotoItemDto,
  PhotoMapPointDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  AlbumItemsDto,
  CreatePhotoAlbumDto,
  ListPhotosQueryDto,
  ThumbnailQueryDto,
  UpdatePhotoAlbumDto,
} from './dto/photos.dto';
import { PhotosService } from './photos.service';

@Controller('photos')
@UseGuards(JwtAuthGuard)
export class PhotosController {
  constructor(private readonly photosService: PhotosService) {}

  @Get()
  async listPhotos(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListPhotosQueryDto,
  ): Promise<ApiResponse<PhotoItemDto[]>> {
    const data = await this.photosService.listPhotos(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('scan')
  @HttpCode(HttpStatus.OK)
  async scanPhotos(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<{ queued: number }>> {
    const data = await this.photosService.scanPhotos(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('map')
  async getMapPoints(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<PhotoMapPointDto[]>> {
    const data = await this.photosService.getMapPoints(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('queue-stats')
  async getQueueStats(): Promise<ApiResponse<MediaQueueStatsDto>> {
    const data = await this.photosService.getQueueStats();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('albums')
  async listAlbums(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<PhotoAlbumDto[]>> {
    const data = await this.photosService.listAlbums(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('albums')
  @HttpCode(HttpStatus.CREATED)
  async createAlbum(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePhotoAlbumDto,
  ): Promise<ApiResponse<PhotoAlbumDto>> {
    const data = await this.photosService.createAlbum(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('albums/:id')
  async updateAlbum(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) albumId: string,
    @Body() dto: UpdatePhotoAlbumDto,
  ): Promise<ApiResponse<PhotoAlbumDto>> {
    const data = await this.photosService.updateAlbum(user, albumId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('albums/:id')
  async deleteAlbum(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) albumId: string,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.photosService.deleteAlbum(user, albumId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('albums/:id/items')
  @HttpCode(HttpStatus.OK)
  async addAlbumItems(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) albumId: string,
    @Body() dto: AlbumItemsDto,
  ): Promise<ApiResponse<PhotoAlbumDto>> {
    const data = await this.photosService.addAlbumItems(user, albumId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('albums/:id/items/:fileId')
  async removeAlbumItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) albumId: string,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
  ): Promise<ApiResponse<PhotoAlbumDto>> {
    const data = await this.photosService.removeAlbumItem(
      user,
      albumId,
      fileId,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('albums/:id/share')
  @HttpCode(HttpStatus.OK)
  async toggleAlbumShare(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) albumId: string,
  ): Promise<ApiResponse<PhotoAlbumDto>> {
    const data = await this.photosService.toggleAlbumShare(user, albumId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':fileId/thumbnail')
  async getThumbnail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Query() query: ThumbnailQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.photosService.getThumbnail(
      user,
      fileId,
      query.size ?? 'sm',
    );

    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('Content-Length', payload.sizeBytes);

    return new StreamableFile(payload.stream);
  }
}
