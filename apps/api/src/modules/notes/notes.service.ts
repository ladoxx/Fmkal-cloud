import { Injectable, NotFoundException } from '@nestjs/common';
import type { NoteItemDto } from '@fmkal/shared';
import type { NoteItem, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type {
  CreateNoteDto,
  ListNotesQueryDto,
  UpdateNoteDto,
} from './notes.dto';

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;

@Injectable()
export class NotesService {
  constructor(private readonly prisma: PrismaService) {}

  async listNotes(
    user: AuthenticatedUser,
    query: ListNotesQueryDto,
  ): Promise<NoteItemDto[]> {
    const where: Prisma.NoteItemWhereInput = {
      ownerId: user.sub,
    };

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      where.OR = [
        { title: { contains: trimmedSearch, mode: 'insensitive' } },
        { content: { contains: trimmedSearch, mode: 'insensitive' } },
      ];
    }

    const notes = await this.prisma.noteItem.findMany({
      where,
      orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }],
    });

    return notes.map((note) => this.toDto(note));
  }

  async createNote(
    user: AuthenticatedUser,
    dto: CreateNoteDto,
  ): Promise<NoteItemDto> {
    const created = await this.prisma.noteItem.create({
      data: {
        ownerId: user.sub,
        title: dto.title.trim(),
        content: dto.content ?? '',
        folderName: dto.folderName?.trim() || null,
        tags: this.cleanTags(dto.tags ?? []),
        isPinned: dto.isPinned ?? false,
      },
    });

    return this.toDto(created);
  }

  async updateNote(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateNoteDto,
  ): Promise<NoteItemDto> {
    const existing = await this.prisma.noteItem.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'NOTE_NOT_FOUND',
        messageKey: 'errors.noteNotFound',
      });
    }

    const updated = await this.prisma.noteItem.update({
      where: { id: existing.id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.content !== undefined ? { content: dto.content } : {}),
        ...(dto.folderName !== undefined
          ? { folderName: dto.folderName?.trim() || null }
          : {}),
        ...(dto.tags !== undefined ? { tags: this.cleanTags(dto.tags) } : {}),
        ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
      },
    });

    return this.toDto(updated);
  }

  async deleteNote(
    user: AuthenticatedUser,
    id: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.prisma.noteItem.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'NOTE_NOT_FOUND',
        messageKey: 'errors.noteNotFound',
      });
    }

    await this.prisma.noteItem.delete({
      where: { id: existing.id },
    });

    return { deleted: true };
  }

  private toDto(note: NoteItem): NoteItemDto {
    return {
      id: note.id,
      title: note.title,
      content: note.content,
      folderName: note.folderName,
      tags: note.tags,
      isPinned: note.isPinned,
      createdAt: note.createdAt.toISOString(),
      updatedAt: note.updatedAt.toISOString(),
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
