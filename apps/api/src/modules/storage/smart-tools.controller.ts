import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import type {
  ApiResponse,
  DuplicateScanResponse,
  LocalScanResponse,
  OcrIndexStatusResponse,
  OcrSearchResultDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SmartToolsService } from './smart-tools.service';

export class OcrSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

@Controller('storage')
@UseGuards(JwtAuthGuard)
export class SmartToolsController {
  constructor(private readonly smartToolsService: SmartToolsService) {}

  @Get('duplicates')
  async findDuplicates(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<DuplicateScanResponse>> {
    const data = await this.smartToolsService.findDuplicates(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('local-scan')
  @HttpCode(HttpStatus.OK)
  async runLocalScan(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<LocalScanResponse>> {
    const data = await this.smartToolsService.runLocalScan(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ocr/status')
  async getOcrStatus(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<OcrIndexStatusResponse>> {
    const data = await this.smartToolsService.getOcrStatus(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('ocr/index')
  @HttpCode(HttpStatus.OK)
  async runOcrIndexing(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<{ indexed: number }>> {
    const data = await this.smartToolsService.runOcrIndexing(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ocr/search')
  async searchOcr(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: OcrSearchQueryDto,
  ): Promise<ApiResponse<OcrSearchResultDto[]>> {
    const data = await this.smartToolsService.searchOcr(user, query.q);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
