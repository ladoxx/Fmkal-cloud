import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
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
  EbookItemDto,
  OpenLibrarySearchResponse,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  EbookProgressDto,
  ImportOpenLibraryBookDto,
  ListEbooksQueryDto,
  SearchOpenLibraryQueryDto,
  UpdateEbookCategoryDto,
} from './dto/ebooks.dto';
import { EbooksService } from './ebooks.service';

@Controller('ebooks')
export class EbooksController {
  constructor(private readonly ebooksService: EbooksService) {}

  @Get('open-library/cover/:gutenbergId')
  async getOpenLibraryCover(
    @Param('gutenbergId', ParseIntPipe) gutenbergId: number,
    @Query('title') title: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.ebooksService.getOpenLibraryCover(
      gutenbergId,
      title,
    );
    res.setHeader('Content-Type', payload.contentType);
    if (payload.isFallback) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Security-Policy', 'sandbox');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=86400');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(payload.buffer);
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  async listEbooks(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListEbooksQueryDto,
  ): Promise<ApiResponse<EbookItemDto[]>> {
    const data = await this.ebooksService.listEbooks(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('open-library')
  @UseGuards(JwtAuthGuard)
  async searchOpenLibrary(
    @Query() query: SearchOpenLibraryQueryDto,
  ): Promise<ApiResponse<OpenLibrarySearchResponse>> {
    const data = await this.ebooksService.searchOpenLibrary(query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('open-library/import')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  async importFromOpenLibrary(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ImportOpenLibraryBookDto,
  ): Promise<ApiResponse<EbookItemDto>> {
    const data = await this.ebooksService.importFromOpenLibrary(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put(':fileId/category')
  @UseGuards(JwtAuthGuard)
  async updateCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Body() dto: UpdateEbookCategoryDto,
  ): Promise<ApiResponse<EbookItemDto>> {
    const data = await this.ebooksService.updateCategory(user, fileId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put(':fileId/progress')
  @UseGuards(JwtAuthGuard)
  async updateProgress(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Body() dto: EbookProgressDto,
  ): Promise<ApiResponse<EbookItemDto>> {
    const data = await this.ebooksService.updateProgress(user, fileId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':fileId/content')
  @UseGuards(JwtAuthGuard)
  async getContent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId', new ParseUUIDPipe()) fileId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.ebooksService.getContentStream(user, fileId);

    res.setHeader('Content-Type', payload.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Length', payload.sizeBytes);

    return new StreamableFile(payload.stream);
  }
}
