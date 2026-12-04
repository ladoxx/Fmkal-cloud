import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import type { VideoWatchProgressRequest } from '@fmkal/shared';

export class ListVideosQueryDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @ValidateIf((_, value: unknown) => value !== 'root')
  @IsUUID()
  folderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      return value === 'true' || value === '1';
    }
    return false;
  })
  @IsBoolean()
  continueOnly?: boolean;
}

export class VideoWatchProgressDto implements VideoWatchProgressRequest {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  positionSec!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  durationSec!: number;

  @IsOptional()
  @IsBoolean()
  completed?: boolean;
}
