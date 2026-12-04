import type {
  CalendarRecurrence,
  CreateCalendarEventRequest,
  UpdateCalendarEventRequest,
} from '@fmkal/shared';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

const RECURRENCES: readonly CalendarRecurrence[] = [
  'NONE',
  'DAILY',
  'WEEKLY',
  'MONTHLY',
];

export class ListCalendarEventsQueryDto {
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class CreateCalendarEventDto implements CreateCalendarEventRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string | null;

  @IsISO8601()
  startAt!: string;

  @IsISO8601()
  endAt!: string;

  @IsOptional()
  @IsBoolean()
  allDay?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  colorToken?: string;

  @IsOptional()
  @IsIn(RECURRENCES)
  recurrence?: CalendarRecurrence;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_080)
  reminderMin?: number | null;
}

export class UpdateCalendarEventDto implements UpdateCalendarEventRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string | null;

  @IsOptional()
  @IsISO8601()
  startAt?: string;

  @IsOptional()
  @IsISO8601()
  endAt?: string;

  @IsOptional()
  @IsBoolean()
  allDay?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  colorToken?: string;

  @IsOptional()
  @IsIn(RECURRENCES)
  recurrence?: CalendarRecurrence;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_080)
  reminderMin?: number | null;
}
