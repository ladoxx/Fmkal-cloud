import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import type {
  CreatePasswordEntryRequest,
  UpdatePasswordEntryRequest,
  VaultSetupRequest,
  VaultUnlockRequest,
} from '@fmkal/shared';

export class VaultSetupDto implements VaultSetupRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  pin!: string;
}

export class VaultUnlockDto implements VaultUnlockRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  @MaxLength(128)
  pin!: string;
}

export class CreatePasswordEntryDto implements CreatePasswordEntryRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title!: string;

  @IsOptional()
  @ValidateIf((_: CreatePasswordEntryDto, value: unknown) => value !== null && value !== '')
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1024)
  url?: string | null;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  username!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  password!: string;

  @IsOptional()
  @ValidateIf((_: CreatePasswordEntryDto, value: unknown) => value !== null)
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;
}

export class UpdatePasswordEntryDto implements UpdatePasswordEntryRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title?: string;

  @IsOptional()
  @ValidateIf((_: UpdatePasswordEntryDto, value: unknown) => value !== null && value !== '')
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(1024)
  url?: string | null;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  username?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  password?: string;

  @IsOptional()
  @ValidateIf((_: UpdatePasswordEntryDto, value: unknown) => value !== null)
  @IsString()
  @MaxLength(4000)
  notes?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  category?: string;
}
