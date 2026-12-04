import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type {
  CreateFolderRequest,
  UpdateFileRequest,
  UpdateFolderRequest,
  ZipCreateRequest,
} from '@fmkal/shared';

export class ListFilesQueryDto {
  @IsOptional()
  @IsUUID()
  folderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  tag?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
      return value === 'true' || value === '1';
    }
    return false;
  })
  @IsBoolean()
  favoritesOnly?: boolean;
}

export class CreateFolderDto implements CreateFolderRequest {
  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name!: string;

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9A-Fa-f]{6}$/, {
    message: 'colorHex must be a valid 6-digit hex color (e.g. #22D3EE)',
  })
  colorHex?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  icon?: string | null;
}

export class UpdateFolderDto implements UpdateFolderRequest {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsUUID()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  @Matches(/^#[0-9A-Fa-f]{6}$/, {
    message: 'colorHex must be a valid 6-digit hex color (e.g. #22D3EE)',
  })
  colorHex?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  icon?: string | null;

  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean;
}

export class UpdateFileDto implements UpdateFileRequest {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;

  @IsOptional()
  @IsUUID()
  folderId?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  tags?: string[];

  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean;
}

export class CopyFileDto {
  @IsOptional()
  @IsUUID()
  targetFolderId?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;
}

export class ZipCreateDto implements ZipCreateRequest {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  folderIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('4', { each: true })
  fileIds?: string[];

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  archiveName?: string;

  @IsOptional()
  @IsUUID()
  targetFolderId?: string | null;
}

export class UploadFilesBodyDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @IsUUID()
  folderId?: string;

  @IsOptional()
  relativePaths?: string | string[];
}
