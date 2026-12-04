import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import type {
  AlbumItemsRequest,
  CreatePhotoAlbumRequest,
  UpdatePhotoAlbumRequest,
} from '@fmkal/shared';

export type ThumbnailSize = 'sm' | 'md';

export class ListPhotosQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value,
  )
  @IsUUID()
  albumId?: string;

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

export class ThumbnailQueryDto {
  @IsOptional()
  @IsIn(['sm', 'md'])
  size?: ThumbnailSize;
}

export class CreatePhotoAlbumDto implements CreatePhotoAlbumRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdatePhotoAlbumDto implements UpdatePhotoAlbumRequest {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsUUID()
  coverFileId?: string | null;
}

export class AlbumItemsDto implements AlbumItemsRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID(undefined, { each: true })
  fileIds!: string[];
}
