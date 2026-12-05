import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  StoragePoolType,
  SubscriptionPlan,
  UserRole,
  type AdminCreateStoragePoolRequest,
  type AdminCreateUserRequest,
  type AdminUpdateUserRequest,
  type CreateGroupRequest,
  type ProvisionDemoRequest,
  type TestEmailTemplateRequest,
  type UpdateEmailTemplateRequest,
  type UpdateMasterApprovalPinRequest,
  type UpdateSmtpConfigRequest,
  type UpdateSystemSettingsRequest,
} from '@fmkal/shared';

export class AdminCreateUserDto implements AdminCreateUserRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(32)
  @Matches(/^[a-zA-Z0-9._-]+$/, {
    message: 'username must contain only letters, numbers, dots, underscores, or hyphens',
  })
  username!: string;

  @IsEmail()
  @MaxLength(255)
  email!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(80)
  displayName!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  @IsEnum(UserRole)
  role!: UserRole;

  @ValidateIf((o: AdminCreateUserDto) => o.quotaBytes !== null)
  @IsString()
  @Matches(/^\d+$/, { message: 'quotaBytes must be a non-negative integer string or null' })
  quotaBytes!: string | null;

  @IsOptional()
  @IsEnum(SubscriptionPlan)
  subscriptionPlan?: SubscriptionPlan;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  enabledModules?: string[];
}

export class AdminUpdateUserDto implements AdminUpdateUserRequest {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  displayName?: string;

  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @ValidateIf((o: AdminUpdateUserDto) => o.quotaBytes !== null && o.quotaBytes !== undefined)
  @IsString()
  @Matches(/^\d+$/, { message: 'quotaBytes must be a non-negative integer string or null' })
  quotaBytes?: string | null;

  @IsOptional()
  @IsEnum(SubscriptionPlan)
  subscriptionPlan?: SubscriptionPlan;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  enabledModules?: string[];
}

export class CreateGroupDto implements CreateGroupRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;
}

export class AddGroupMemberDto {
  @IsUUID()
  userId!: string;
}

export class AdminCreateStoragePoolDto implements AdminCreateStoragePoolRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(80)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(64)
  @Matches(/^[a-z0-9-]+$/, {
    message: 'slug must contain only lowercase letters, numbers, and hyphens',
  })
  slug!: string;

  @IsEnum(StoragePoolType)
  type!: StoragePoolType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  mountPath!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  markerFile?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isReadOnly?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  assignedModules?: string[];
}

export class AdminUpdateStoragePoolDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  mountPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  markerFile?: string;

  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;

  @IsOptional()
  @IsBoolean()
  isReadOnly?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  assignedModules?: string[];
}

export class UpdateSystemSettingsDto implements UpdateSystemSettingsRequest {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  siteName?: string;

  @IsOptional()
  @IsBoolean()
  maintenanceMode?: boolean;

  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(1440)
  demoResetIntervalMin?: number;

  @IsOptional()
  @IsBoolean()
  centralStorageEnabledForUsers?: boolean;

  @IsOptional()
  @IsBoolean()
  agentPairingEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  announcementActive?: boolean;

  @IsOptional()
  @IsIn(['info', 'warning', 'danger'])
  announcementLevel?: 'info' | 'warning' | 'danger';

  @IsOptional()
  @IsString()
  @MaxLength(300)
  announcementText?: string;
}

export class UpdateMasterApprovalPinDto
  implements UpdateMasterApprovalPinRequest
{
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  @MaxLength(128)
  newMasterPin!: string;
}

export class UpdateSmtpConfigDto implements UpdateSmtpConfigRequest {
  @IsString()
  @MaxLength(255)
  host!: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  port!: number;

  @IsBoolean()
  secure!: boolean;

  @IsString()
  @MaxLength(255)
  username!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  password?: string;

  @IsString()
  @MaxLength(255)
  fromEmail!: string;

  @IsString()
  @MaxLength(120)
  fromName!: string;

  @IsBoolean()
  isEnabled!: boolean;
}

export class ProvisionDemoDto implements ProvisionDemoRequest {
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(32)
  @Matches(/^[a-zA-Z0-9._-]+$/, {
    message: 'username must contain only letters, numbers, dots, underscores, or hyphens',
  })
  username?: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  password!: string;
}

export class UpdateEmailTemplateDto implements UpdateEmailTemplateRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50000)
  htmlBody!: string;
}

export class TestEmailTemplateDto implements TestEmailTemplateRequest {
  @IsEmail()
  @MaxLength(255)
  toEmail!: string;
}
