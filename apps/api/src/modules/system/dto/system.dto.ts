import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type {
  SendTestEmailRequest,
  UpdateRetentionPolicyRequest,
} from '@fmkal/shared';

export class UpdateRetentionPolicyDto implements UpdateRetentionPolicyRequest {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  trashRetentionDays?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  maxFileVersions?: number;

  @IsOptional()
  @IsBoolean()
  backupEnabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  backupIntervalHours?: number;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  backupTargetSubdir?: string;
}

export class SendTestEmailDto implements SendTestEmailRequest {
  @IsEmail()
  @MaxLength(255)
  toEmail!: string;
}
