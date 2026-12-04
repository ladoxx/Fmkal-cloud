import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsUUID } from 'class-validator';
import type { ApiResponse, TrashListingResponse } from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { TrashService, type TrashItemType } from './trash.service';

export class RestoreTrashItemDto {
  @IsIn(['file', 'folder'])
  type!: TrashItemType;

  @IsUUID()
  id!: string;
}

@Controller('trash')
@UseGuards(JwtAuthGuard)
export class TrashController {
  constructor(private readonly trashService: TrashService) {}

  @Get()
  async listTrash(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<TrashListingResponse>> {
    const data = await this.trashService.listTrash(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('restore')
  @HttpCode(HttpStatus.OK)
  async restoreItem(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RestoreTrashItemDto,
  ): Promise<ApiResponse<{ restored: boolean; type: TrashItemType; id: string }>> {
    const data = await this.trashService.restoreItem(user, dto.type, dto.id);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':type/:id')
  async permanentlyDeleteItem(
    @CurrentUser() user: AuthenticatedUser,
    @Param('type') type: string,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<
    ApiResponse<{
      deleted: boolean;
      type: TrashItemType;
      id: string;
      reclaimedBytes: string;
    }>
  > {
    if (type !== 'file' && type !== 'folder') {
      throw new BadRequestException({
        code: 'INVALID_TRASH_TYPE',
        messageKey: 'errors.invalidTrashType',
      });
    }
    const data = await this.trashService.permanentlyDeleteItem(user, type, id);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete()
  async emptyTrash(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<
    ApiResponse<{
      emptied: boolean;
      deletedFolders: number;
      deletedFiles: number;
      reclaimedBytes: string;
    }>
  > {
    const data = await this.trashService.emptyTrash(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
