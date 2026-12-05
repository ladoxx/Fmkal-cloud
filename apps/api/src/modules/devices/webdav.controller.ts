import * as os from 'os';
import { randomUUID } from 'crypto';
import { diskStorage } from 'multer';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import type {
  ApiResponse,
  CreateExternalWebDavMountRequest,
  ExternalWebDavMountDto,
  WebDavEntryDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { WebDavConnectorService } from './webdav-connector.service';

const MAX_WEBDAV_UPLOAD_BYTES = 100 * 1024 * 1024;

class CreateWebDavMountDto implements CreateExternalWebDavMountRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  endpointUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  username?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  password?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  basePath?: string;

  @IsOptional()
  @IsBoolean()
  isTailscale?: boolean;
}

class WebDavMkdirDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  path!: string;
}

@Controller('devices/webdav')
@UseGuards(JwtAuthGuard)
export class WebDavController {
  constructor(private readonly webdavService: WebDavConnectorService) {}

  @Get()
  async listMounts(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<ExternalWebDavMountDto[]>> {
    const data = await this.webdavService.listMounts(user);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Post()
  async createMount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateWebDavMountDto,
  ): Promise<ApiResponse<ExternalWebDavMountDto>> {
    const data = await this.webdavService.createMount(user, dto);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Post(':id/test')
  @HttpCode(HttpStatus.OK)
  async testMount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiResponse<{ ok: boolean; verifiedAt: string }>> {
    const data = await this.webdavService.testMount(user, id);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Delete(':id')
  async deleteMount(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    const data = await this.webdavService.deleteMount(user, id);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Get(':id/list')
  async listEntries(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('path') path?: string,
  ): Promise<ApiResponse<WebDavEntryDto[]>> {
    const data = await this.webdavService.listEntries(user, id, path);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Post(':id/mkdir')
  async createFolder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: WebDavMkdirDto,
  ): Promise<ApiResponse<{ created: boolean }>> {
    const data = await this.webdavService.createFolder(user, id, dto.path);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Delete(':id/entry')
  async deleteEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('path') path: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    const data = await this.webdavService.deleteEntry(user, id, path);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Post(':id/upload')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: os.tmpdir(),
        filename: (_req, _file, cb) =>
          cb(null, `fmkal-webdav-upload-${randomUUID()}.tmp`),
      }),
      limits: { fileSize: MAX_WEBDAV_UPLOAD_BYTES },
    }),
  )
  async uploadFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('path') path: string | undefined,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ApiResponse<{ uploaded: boolean; relativePath: string }>> {
    const data = await this.webdavService.uploadFile(user, id, path, file);
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @Get(':id/download')
  async downloadFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query('path') path: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.webdavService.downloadFile(user, id, path);
    const safeName = payload.fileName.replace(/["\r\n]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(payload.fileName)}`,
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', payload.contentType);
    res.setHeader('Cache-Control', 'private, no-store');
    if (payload.contentLength) {
      res.setHeader('Content-Length', payload.contentLength);
    }
    return new StreamableFile(payload.stream);
  }
}
