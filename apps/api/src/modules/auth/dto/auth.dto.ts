import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type {
  ForgotPasswordRequest,
  LoginRequest,
  ResetPasswordRequest,
  SetupCompleteRequest,
  SetupVerifyTokenRequest,
  Verify2faRequest,
} from '@fmkal/shared';

export class SetupVerifyTokenDto implements SetupVerifyTokenRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(16)
  @MaxLength(128)
  setupToken!: string;
}

export class SetupCompleteDto implements SetupCompleteRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(16)
  @MaxLength(128)
  setupToken!: string;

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

  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  @MaxLength(128)
  masterApprovalPin!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(80)
  storagePoolName!: string;

  @IsOptional()
  @IsIn(['LOCAL_FOLDER', 'EXTERNAL_SSD'])
  storagePoolType?: 'LOCAL_FOLDER' | 'EXTERNAL_SSD';

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  storageMountPath!: string;
}

export class LoginDto implements LoginRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  identifier!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}

export class Verify2faDto implements Verify2faRequest {
  @IsString()
  @IsNotEmpty()
  challengeToken!: string;

  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit numeric TOTP code' })
  code!: string;
}

export class Resend2faDto {
  @IsString()
  @IsNotEmpty()
  challengeToken!: string;
}

export class ForgotPasswordDto implements ForgotPasswordRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  identifier!: string;
}

export class ResetPasswordDto implements ResetPasswordRequest {
  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  token!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}
