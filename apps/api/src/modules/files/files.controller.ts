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
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import * as fsp from 'fs/promises';
import { diskStorage } from 'multer';
import * as os from 'os';
import type {
  ApiResponse,
  DirectoryListingResponse,
  FileItemDto,
  FolderItemDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CopyFileDto,
  CreateFolderDto,
  ListFilesQueryDto,
  UpdateFileDto,
  UpdateFolderDto,
  UploadFilesBodyDto,
  ZipCreateDto,
} from './dto/files.dto';
import { FilesService } from './files.service';

const MAX_SINGLE_UPLOAD_BYTES = 512 * 1024 * 1024; // 512 MB

@Controller('files')
@UseGuards(JwtAuthGuard)
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  @Get()
  async listDirectory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListFilesQueryDto,
  ): Promise<ApiResponse<DirectoryListingResponse>> {
    const data = await this.filesService.listDirectory(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('folders')
  async createFolder(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateFolderDto,
  ): Promise<ApiResponse<FolderItemDto>> {
    const data = await this.filesService.createFolder(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('folders/:id')
  async updateFolder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) folderId: string,
    @Body() dto: UpdateFolderDto,
  ): Promise<ApiResponse<FolderItemDto>> {
    const data = await this.filesService.updateFolder(user, folderId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('folders/:id')
  async trashFolder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) folderId: string,
  ): Promise<ApiResponse<{ trashed: boolean; id: string }>> {
    const data = await this.filesService.trashFolder(user, folderId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('upload')
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  @UseInterceptors(
    FilesInterceptor('files', 50, {
      storage: diskStorage({
        destination: os.tmpdir(),
        filename: (_req, _file, cb) => {
          cb(null, `fmkal-upload-${randomUUID()}`);
        },
      }),
      limits: {
        fileSize: MAX_SINGLE_UPLOAD_BYTES,
        files: 50,
      },
    }),
  )
  async uploadFiles(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFiles() files: Express.Multer.File[],
    @Body() body: UploadFilesBodyDto,
  ): Promise<ApiResponse<FileItemDto[]>> {
    try {
      const data = await this.filesService.uploadFiles(
        user,
        files,
        body.folderId ?? null,
        body.relativePaths,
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

  @Post('zip')
  @HttpCode(HttpStatus.CREATED)
  async createZip(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ZipCreateDto,
  ): Promise<ApiResponse<FileItemDto>> {
    const data = await this.filesService.createZip(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':id/download')
  async downloadFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) fileId: string,
    @Query('inline') inlineParam: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const inline = inlineParam === '1' || inlineParam === 'true';
    const payload = await this.filesService.getDownloadPayload(
      user,
      fileId,
      inline,
    );

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', payload.mimeType);
    res.setHeader('Content-Disposition', payload.contentDisposition);
    res.setHeader('Content-Length', payload.sizeBytes);
    res.setHeader('Cache-Control', 'private, no-store');

    return new StreamableFile(payload.stream);
  }

  @Patch(':id')
  async updateFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) fileId: string,
    @Body() dto: UpdateFileDto,
  ): Promise<ApiResponse<FileItemDto>> {
    const data = await this.filesService.updateFile(user, fileId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/copy')
  @HttpCode(HttpStatus.CREATED)
  async copyFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) fileId: string,
    @Body() dto: CopyFileDto,
  ): Promise<ApiResponse<FileItemDto>> {
    const data = await this.filesService.copyFile(user, fileId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/unzip')
  @HttpCode(HttpStatus.CREATED)
  async unzipFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) fileId: string,
  ): Promise<
    ApiResponse<{ extractedFolder: FolderItemDto; extractedCount: number }>
  > {
    const data = await this.filesService.unzipFile(user, fileId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':id')
  async trashFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) fileId: string,
  ): Promise<ApiResponse<{ trashed: boolean; id: string }>> {
    const data = await this.filesService.trashFile(user, fileId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
