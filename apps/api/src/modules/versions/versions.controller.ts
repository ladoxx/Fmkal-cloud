import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type {
  ApiResponse,
  FileItemDto,
  FileVersionDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { VersionsService } from './versions.service';

@Controller('versions')
@UseGuards(JwtAuthGuard)
export class VersionsController {
  constructor(private readonly versionsService: VersionsService) {}

  @Get('file/:fileId')
  async listVersions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
  ): Promise<ApiResponse<FileVersionDto[]>> {
    const data = await this.versionsService.listVersions(user, fileId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':versionId/restore')
  @HttpCode(HttpStatus.OK)
  async restoreVersion(
    @CurrentUser() user: AuthenticatedUser,
    @Param('versionId', new ParseUUIDPipe()) versionId: string,
  ): Promise<ApiResponse<FileItemDto>> {
    const data = await this.versionsService.restoreVersion(user, versionId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
