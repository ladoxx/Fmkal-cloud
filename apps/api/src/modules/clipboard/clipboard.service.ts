import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { ClipboardDropDto, ClipboardKind } from '@fmkal/shared';
import type { ClipboardDrop } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type { CreateClipboardDropDto } from './clipboard.dto';

const MAX_CLIPBOARD_HISTORY = 50;

@Injectable()
export class ClipboardService {
  constructor(private readonly prisma: PrismaService) {}

  async listDrops(user: AuthenticatedUser): Promise<ClipboardDropDto[]> {
    const drops = await this.prisma.clipboardDrop.findMany({
      where: { ownerId: user.sub },
      orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
      take: MAX_CLIPBOARD_HISTORY,
    });

    return drops.map((drop) => this.toDto(drop));
  }

  async createDrop(
    user: AuthenticatedUser,
    dto: CreateClipboardDropDto,
  ): Promise<ClipboardDropDto> {
    const trimmedContent = dto.content.trim();
    if (!trimmedContent) {
      throw new BadRequestException({
        code: 'EMPTY_CLIPBOARD_CONTENT',
        messageKey: 'errors.emptyContent',
      });
    }

    let kind: ClipboardKind = dto.kind ?? 'TEXT';
    if (!dto.kind && this.isSafeHttpUrl(trimmedContent)) {
      kind = 'LINK';
    }

    if (kind === 'LINK' && !this.isSafeHttpUrl(trimmedContent)) {
      throw new BadRequestException({
        code: 'UNSAFE_URL_PROTOCOL',
        messageKey: 'errors.invalidUrl',
      });
    }

    const created = await this.prisma.clipboardDrop.create({
      data: {
        ownerId: user.sub,
        content: trimmedContent,
        kind,
        deviceLabel: dto.deviceLabel?.trim() || null,
        isPinned: dto.isPinned ?? false,
      },
    });

    return this.toDto(created);
  }

  async deleteDrop(
    user: AuthenticatedUser,
    id: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.prisma.clipboardDrop.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'CLIPBOARD_DROP_NOT_FOUND',
        messageKey: 'errors.clipboardNotFound',
      });
    }

    await this.prisma.clipboardDrop.delete({
      where: { id: existing.id },
    });

    return { deleted: true };
  }

  private isSafeHttpUrl(raw: string): boolean {
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  private toDto(drop: ClipboardDrop): ClipboardDropDto {
    return {
      id: drop.id,
      content: drop.content,
      kind: drop.kind as ClipboardKind,
      deviceLabel: drop.deviceLabel,
      isPinned: drop.isPinned,
      createdAt: drop.createdAt.toISOString(),
    };
  }
}
