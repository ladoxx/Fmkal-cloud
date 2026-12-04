import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import type {
  EbookCategory,
  EbookProgressRequest,
  ImportOpenLibraryBookRequest,
  UpdateEbookCategoryRequest,
} from '@fmkal/shared';

export const EBOOK_CATEGORIES: readonly EbookCategory[] = [
  'ebook',
  'manga',
  'webtoon',
  'comic',
  'article',
];

export class ListEbooksQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(12)
  language?: string;
}

export class EbookProgressDto implements EbookProgressRequest {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  currentPage!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  totalPages!: number;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  @MaxLength(500)
  cfiLocation?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  percentComplete?: number;
}

export class UpdateEbookCategoryDto implements UpdateEbookCategoryRequest {
  @IsIn(EBOOK_CATEGORIES)
  category!: EbookCategory;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  @MaxLength(12)
  language?: string | null;
}

export class SearchOpenLibraryQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(160)
  q?: string;

  @IsOptional()
  @IsString()
  @MaxLength(12)
  lang?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  topic?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  page?: number;
}

export class ImportOpenLibraryBookDto implements ImportOpenLibraryBookRequest {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  gutenbergId!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  epubUrl!: string;

  @IsIn(EBOOK_CATEGORIES)
  category!: EbookCategory;

  @IsOptional()
  @ValidateIf((_, value: unknown) => value !== null)
  @IsString()
  @MaxLength(12)
  language?: string | null;
}
