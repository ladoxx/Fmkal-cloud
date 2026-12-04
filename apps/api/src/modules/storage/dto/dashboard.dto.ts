import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type {
  DashboardWidgetConfig,
  DashboardWidgetId,
  DashboardWidgetSize,
} from '@fmkal/shared';

export const VALID_DASHBOARD_WIDGET_IDS: readonly DashboardWidgetId[] = [
  'storage-overview',
  'storage-by-type',
  'largest-folders',
  'monthly-growth',
  'recent-files',
  'favorites',
  'activity-feed',
  'backup-status',
  'quick-modules',
] as const;

export const VALID_DASHBOARD_WIDGET_SIZES: readonly DashboardWidgetSize[] = [
  'sm',
  'md',
  'lg',
] as const;

export class DashboardWidgetConfigDto implements DashboardWidgetConfig {
  @IsIn(VALID_DASHBOARD_WIDGET_IDS)
  id!: DashboardWidgetId;

  @IsBoolean()
  visible!: boolean;

  @IsIn(VALID_DASHBOARD_WIDGET_SIZES)
  size!: DashboardWidgetSize;

  @IsInt()
  @Min(0)
  @Max(50)
  order!: number;
}

export class UpdateDashboardLayoutDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => DashboardWidgetConfigDto)
  layout!: DashboardWidgetConfigDto[];
}

export class GlobalSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class ActivityQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  action?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
