import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import type { ApiResponse, BookmarkItemDto } from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CreateBookmarkDto,
  ListBookmarksQueryDto,
  UpdateBookmarkDto,
} from './bookmarks.dto';
import { BookmarksService } from './bookmarks.service';

@Controller('bookmarks')
@UseGuards(JwtAuthGuard)
export class BookmarksController {
  constructor(private readonly bookmarksService: BookmarksService) {}

  @Get()
  async listBookmarks(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListBookmarksQueryDto,
  ): Promise<ApiResponse<BookmarkItemDto[]>> {
    const data = await this.bookmarksService.listBookmarks(user, query);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post()
  async createBookmark(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateBookmarkDto,
  ): Promise<ApiResponse<BookmarkItemDto>> {
    const data = await this.bookmarksService.createBookmark(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch(':id')
  async updateBookmark(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateBookmarkDto,
  ): Promise<ApiResponse<BookmarkItemDto>> {
    const data = await this.bookmarksService.updateBookmark(user, id, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':id')
  async deleteBookmark(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiResponse<{ deleted: true }>> {
    const data = await this.bookmarksService.deleteBookmark(user, id);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
