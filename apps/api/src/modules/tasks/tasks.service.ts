import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TaskItemDto, TaskPriority, TaskStatus } from '@fmkal/shared';
import type { Prisma, TaskItem } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator';
import type {
  CreateTaskDto,
  ListTasksQueryDto,
  UpdateTaskDto,
} from './tasks.dto';

const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 40;

@Injectable()
export class TasksService {
  constructor(private readonly prisma: PrismaService) {}

  async listTasks(
    user: AuthenticatedUser,
    query: ListTasksQueryDto,
  ): Promise<TaskItemDto[]> {
    const where: Prisma.TaskItemWhereInput = {
      ownerId: user.sub,
    };

    if (query.status) {
      where.status = query.status;
    }

    if (query.priority) {
      where.priority = query.priority;
    }

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      where.OR = [
        { title: { contains: trimmedSearch, mode: 'insensitive' } },
        { description: { contains: trimmedSearch, mode: 'insensitive' } },
      ];
    }

    const tasks = await this.prisma.taskItem.findMany({
      where,
      orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
    });

    return tasks.map((task) => this.toDto(task));
  }

  async createTask(
    user: AuthenticatedUser,
    dto: CreateTaskDto,
  ): Promise<TaskItemDto> {
    const status: TaskStatus = dto.status ?? 'TODO';
    const dueAt = dto.dueAt ? this.parseDateOrThrow(dto.dueAt) : null;

    const lastInColumn = await this.prisma.taskItem.findFirst({
      where: { ownerId: user.sub, status },
      orderBy: { position: 'desc' },
      select: { position: true },
    });
    const nextPosition = lastInColumn ? lastInColumn.position + 1 : 0;

    const created = await this.prisma.taskItem.create({
      data: {
        ownerId: user.sub,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        status,
        priority: dto.priority ?? 'MEDIUM',
        dueAt,
        position: nextPosition,
        tags: this.cleanTags(dto.tags ?? []),
      },
    });

    return this.toDto(created);
  }

  async updateTask(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateTaskDto,
  ): Promise<TaskItemDto> {
    const existing = await this.prisma.taskItem.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'TASK_NOT_FOUND',
        messageKey: 'errors.taskNotFound',
      });
    }

    let dueAtUpdate: Date | null | undefined = undefined;
    if (dto.dueAt !== undefined) {
      dueAtUpdate = dto.dueAt === null ? null : this.parseDateOrThrow(dto.dueAt);
    }

    const updated = await this.prisma.taskItem.update({
      where: { id: existing.id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description?.trim() || null }
          : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dueAtUpdate !== undefined ? { dueAt: dueAtUpdate } : {}),
        ...(dto.position !== undefined ? { position: dto.position } : {}),
        ...(dto.tags !== undefined ? { tags: this.cleanTags(dto.tags) } : {}),
      },
    });

    return this.toDto(updated);
  }

  async deleteTask(
    user: AuthenticatedUser,
    id: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.prisma.taskItem.findFirst({
      where: { id, ownerId: user.sub },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException({
        code: 'TASK_NOT_FOUND',
        messageKey: 'errors.taskNotFound',
      });
    }

    await this.prisma.taskItem.delete({
      where: { id: existing.id },
    });

    return { deleted: true };
  }

  private toDto(task: TaskItem): TaskItemDto {
    return {
      id: task.id,
      title: task.title,
      description: task.description,
      status: task.status as TaskStatus,
      priority: task.priority as TaskPriority,
      dueAt: task.dueAt ? task.dueAt.toISOString() : null,
      position: task.position,
      tags: task.tags,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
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
