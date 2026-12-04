import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { ApiResponse, ClipboardDropDto } from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CreateClipboardDropDto } from './clipboard.dto';
import { ClipboardService } from './clipboard.service';

@Controller('clipboard')
@UseGuards(JwtAuthGuard)
export class ClipboardController {
  constructor(private readonly clipboardService: ClipboardService) {}

  @Get()
  async listDrops(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<ClipboardDropDto[]>> {
    const data = await this.clipboardService.listDrops(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post()
  async createDrop(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateClipboardDropDto,
  ): Promise<ApiResponse<ClipboardDropDto>> {
    const data = await this.clipboardService.createDrop(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':id')
  async deleteDrop(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiResponse<{ deleted: true }>> {
    const data = await this.clipboardService.deleteDrop(user, id);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
