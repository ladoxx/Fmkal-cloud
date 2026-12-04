import type {
  CreateSmartFolderRuleRequest,
  PdfSignRequest,
  SmartRuleMatchField,
  SmartRuleMatchOperator,
  UpdateSmartFolderRuleRequest,
} from '@fmkal/shared';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export type DocumentTypeFilter = 'pdf' | 'office' | 'text';

export class ListDocumentsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  tag?: string;

  @IsOptional()
  @IsIn(['pdf', 'office', 'text'])
  type?: DocumentTypeFilter;
}

export class UpdateDocumentTagsDto {
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags!: string[];
}

export class PdfSignDto implements PdfSignRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(3_000_000)
  signatureDataUrl!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageNumber!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  xPercent!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  yPercent!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(100)
  widthPercent!: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  signerName?: string;
}

const MATCH_FIELDS: readonly SmartRuleMatchField[] = [
  'name',
  'extension',
  'mimeType',
];

const MATCH_OPERATORS: readonly SmartRuleMatchOperator[] = [
  'contains',
  'startsWith',
  'endsWith',
  'equals',
];

export class CreateSmartFolderRuleDto implements CreateSmartFolderRuleRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsIn(MATCH_FIELDS)
  matchField!: SmartRuleMatchField;

  @IsIn(MATCH_OPERATORS)
  matchOperator!: SmartRuleMatchOperator;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  matchValue!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  addTags?: string[];

  @IsOptional()
  @IsUUID()
  targetFolderId?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateSmartFolderRuleDto implements UpdateSmartFolderRuleRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsIn(MATCH_FIELDS)
  matchField?: SmartRuleMatchField;

  @IsOptional()
  @IsIn(MATCH_OPERATORS)
  matchOperator?: SmartRuleMatchOperator;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  matchValue?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  addTags?: string[];

  @IsOptional()
  @IsUUID()
  targetFolderId?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
