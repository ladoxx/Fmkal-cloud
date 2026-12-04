import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  AclPermission,
  type AddContactRequest,
  type CreateCommentRequest,
  type CreatePublicLinkRequest,
  type CreateShareAclRequest,
  type UpdateShareAclRequest,
} from '@fmkal/shared';

export class AddContactDto implements AddContactRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  identifier!: string;
}

export class RespondContactDto {
  @IsIn(['accept', 'block'])
  action!: 'accept' | 'block';
}

export class CreateShareAclDto implements CreateShareAclRequest {
  @IsOptional()
  @IsUUID()
  folderId?: string;

  @IsOptional()
  @IsUUID()
  fileId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  targetIdentifier?: string;

  @IsOptional()
  @IsUUID()
  targetGroupId?: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsEnum(AclPermission, { each: true })
  permissions!: AclPermission[];
}

export class UpdateShareAclDto implements UpdateShareAclRequest {
  @IsArray()
  @ArrayNotEmpty()
  @IsEnum(AclPermission, { each: true })
  permissions!: AclPermission[];
}

export class CreatePublicLinkDto implements CreatePublicLinkRequest {
  @IsOptional()
  @IsUUID()
  folderId?: string;

  @IsOptional()
  @IsUUID()
  fileId?: string;

  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(128)
  password?: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @IsOptional()
  @IsBoolean()
  allowDownload?: boolean;

  @IsOptional()
  @IsBoolean()
  isFileDrop?: boolean;
}

export class PublicLinkDownloadDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

export class ListCommentsQueryDto {
  @IsOptional()
  @IsUUID()
  fileId?: string;

  @IsOptional()
  @IsUUID()
  folderId?: string;
}

export class CreateCommentDto implements CreateCommentRequest {
  @IsOptional()
  @IsUUID()
  fileId?: string;

  @IsOptional()
  @IsUUID()
  folderId?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  content!: string;
}
