import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { CalendarEventDto, CalendarRecurrence } from '@fmkal/shared';
import type { CalendarEvent, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type {
  CreateCalendarEventDto,
  ListCalendarEventsQueryDto,
  UpdateCalendarEventDto,
} from './calendar.dto';

@Injectable()
export class CalendarService {
  constructor(private readonly prisma: PrismaService) {}

  async listEvents(
    user: AuthenticatedUser,
    query: ListCalendarEventsQueryDto,
  ): Promise<CalendarEventDto[]> {
    const where: Prisma.CalendarEventWhereInput = {
      ownerId: user.sub,
    };

    if (query.from) {
      const fromDate = this.parseDateOrThrow(query.from);
      where.endAt = { gte: fromDate };
    }

    if (query.to) {
      const toDate = this.parseDateOrThrow(query.to);
      where.startAt = { lte: toDate };
    }

    const events = await this.prisma.calendarEvent.findMany({
      where,
      orderBy: { startAt: 'asc' },
    });

    return events.map((event) => this.toDto(event));
  }

  async createEvent(
    user: AuthenticatedUser,
    dto: CreateCalendarEventDto,
  ): Promise<CalendarEventDto> {
    const startAt = this.parseDateOrThrow(dto.startAt);
    const endAt = this.parseDateOrThrow(dto.endAt);
    this.assertValidRange(startAt, endAt);

    const created = await this.prisma.calendarEvent.create({
      data: {
        ownerId: user.sub,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        startAt,
        endAt,
        allDay: dto.allDay ?? false,
        colorToken: dto.colorToken?.trim() || 'cyan',
        recurrence: dto.recurrence ?? 'NONE',
        reminderMin: dto.reminderMin ?? null,
      },
    });

    return this.toDto(created);
  }

  async updateEvent(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateCalendarEventDto,
  ): Promise<CalendarEventDto> {
    const existing = await this.prisma.calendarEvent.findFirst({
      where: { id, ownerId: user.sub },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'EVENT_NOT_FOUND',
        messageKey: 'errors.eventNotFound',
      });
    }

    const nextStart =
      dto.startAt !== undefined
        ? this.parseDateOrThrow(dto.startAt)
        : existing.startAt;
    const nextEnd =
      dto.endAt !== undefined
        ? this.parseDateOrThrow(dto.endAt)
        : existing.endAt;

    this.assertValidRange(nextStart, nextEnd);

    const updated = await this.prisma.calendarEvent.update({
      where: { id: existing.id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description?.trim() || null }
          : {}),
        ...(dto.startAt !== undefined ? { startAt: nextStart } : {}),
        ...(dto.endAt !== undefined ? { endAt: nextEnd } : {}),
        ...(dto.allDay !== undefined ? { allDay: dto.allDay } : {}),
        ...(dto.colorToken !== undefined
          ? { colorToken: dto.colorToken.trim() || 'cyan' }
          : {}),
        ...(dto.recurrence !== undefined ? { recurrence: dto.recurrence } : {}),
        ...(dto.reminderMin !== undefined
          ? { reminderMin: dto.reminderMin }
          : {}),
      },
    });

    return this.toDto(updated);
  }

  async deleteEvent(
    user: AuthenticatedUser,
    id: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.prisma.calendarEvent.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'EVENT_NOT_FOUND',
        messageKey: 'errors.eventNotFound',
      });
    }

    await this.prisma.calendarEvent.delete({
      where: { id: existing.id },
    });

    return { deleted: true };
  }

  private toDto(event: CalendarEvent): CalendarEventDto {
    return {
      id: event.id,
      title: event.title,
      description: event.description,
      startAt: event.startAt.toISOString(),
      endAt: event.endAt.toISOString(),
      allDay: event.allDay,
      colorToken: event.colorToken,
      recurrence: event.recurrence as CalendarRecurrence,
      reminderMin: event.reminderMin,
      createdAt: event.createdAt.toISOString(),
      updatedAt: event.updatedAt.toISOString(),
    };
  }

  private parseDateOrThrow(raw: string): Date {
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException({
        code: 'INVALID_DATE',
        messageKey: 'errors.invalidDate',
      });
    }
    return parsed;
  }

  private assertValidRange(startAt: Date, endAt: Date): void {
    if (endAt.getTime() < startAt.getTime()) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        messageKey: 'errors.invalidDateRange',
      });
    }
  }
}
