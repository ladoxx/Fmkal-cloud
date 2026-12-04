import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { BookmarkItemDto } from '@fmkal/shared';
import type { BookmarkItem, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type {
  CreateBookmarkDto,
  ListBookmarksQueryDto,
  UpdateBookmarkDto,
} from './bookmarks.dto';

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;

@Injectable()
export class BookmarksService {
  constructor(private readonly prisma: PrismaService) {}

  async listBookmarks(
    user: AuthenticatedUser,
    query: ListBookmarksQueryDto,
  ): Promise<BookmarkItemDto[]> {
    const where: Prisma.BookmarkItemWhereInput = {
      ownerId: user.sub,
    };

    const trimmedFolder = query.folderName?.trim();
    if (trimmedFolder) {
      where.folderName = trimmedFolder;
    }

    const trimmedTag = query.tag?.trim();
    if (trimmedTag) {
      where.tags = { has: trimmedTag };
    }

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      where.OR = [
        { title: { contains: trimmedSearch, mode: 'insensitive' } },
        { url: { contains: trimmedSearch, mode: 'insensitive' } },
        { description: { contains: trimmedSearch, mode: 'insensitive' } },
      ];
    }

    const bookmarks = await this.prisma.bookmarkItem.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return bookmarks.map((item) => this.toDto(item));
  }

  async createBookmark(
    user: AuthenticatedUser,
    dto: CreateBookmarkDto,
  ): Promise<BookmarkItemDto> {
    const safeUrl = this.validateSafeHttpUrl(dto.url);

    const created = await this.prisma.bookmarkItem.create({
      data: {
        ownerId: user.sub,
        title: dto.title.trim(),
        url: safeUrl,
        folderName: dto.folderName?.trim() || null,
        tags: this.cleanTags(dto.tags ?? []),
        description: dto.description?.trim() || null,
      },
    });

    return this.toDto(created);
  }

  async updateBookmark(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateBookmarkDto,
  ): Promise<BookmarkItemDto> {
    const existing = await this.prisma.bookmarkItem.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'BOOKMARK_NOT_FOUND',
        messageKey: 'errors.bookmarkNotFound',
      });
    }

    const validatedUrl =
      dto.url !== undefined ? this.validateSafeHttpUrl(dto.url) : undefined;

    const updated = await this.prisma.bookmarkItem.update({
      where: { id: existing.id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(validatedUrl !== undefined ? { url: validatedUrl } : {}),
        ...(dto.folderName !== undefined
          ? { folderName: dto.folderName?.trim() || null }
          : {}),
        ...(dto.tags !== undefined ? { tags: this.cleanTags(dto.tags) } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description?.trim() || null }
          : {}),
      },
    });

    return this.toDto(updated);
  }

  async deleteBookmark(
    user: AuthenticatedUser,
    id: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.prisma.bookmarkItem.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'BOOKMARK_NOT_FOUND',
        messageKey: 'errors.bookmarkNotFound',
      });
    }

    await this.prisma.bookmarkItem.delete({
      where: { id: existing.id },
    });

    return { deleted: true };
  }

  /**
   * Strict URL protocol guard: only http:// and https:// are allowed.
   * Rejects javascript:, data:, vbscript:, file:, etc. with 400.
   */
  private validateSafeHttpUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new BadRequestException({
        code: 'INVALID_BOOKMARK_URL',
        messageKey: 'errors.invalidUrl',
      });
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException({
        code: 'INVALID_BOOKMARK_URL',
        messageKey: 'errors.invalidUrl',
      });
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException({
        code: 'UNSAFE_URL_PROTOCOL',
        messageKey: 'errors.invalidUrl',
      });
    }

    return parsed.toString();
  }

  private toDto(item: BookmarkItem): BookmarkItemDto {
    return {
      id: item.id,
      title: item.title,
      url: item.url,
      folderName: item.folderName,
      tags: item.tags,
      description: item.description,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  }

  private cleanTags(tags: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];

    for (const raw of tags) {
      const cleaned = raw.trim().slice(0, MAX_TAG_LENGTH);
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(cleaned);
      if (result.length >= MAX_TAGS) break;
    }

    return result;
  }
}
