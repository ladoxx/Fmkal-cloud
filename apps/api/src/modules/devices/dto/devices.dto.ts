import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import {
  DeviceStorageMode,
  type AddDeviceRootRequest,
  type CompleteDevicePairingRequest,
  type DeviceMkdirRequest,
  type DeviceMoveRequest,
  type P2PIceCandidateRequest,
  type P2POfferRequest,
  type UpdateDeviceRequest,
  type UpdateDeviceRootRequest,
} from '@fmkal/shared';

export class CompleteDevicePairingDto implements CompleteDevicePairingRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  pairingCode!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  os!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  arch!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  agentVersion?: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  @MaxLength(512)
  publicKey!: string;
}

export class UpdateDeviceDto implements UpdateDeviceRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsEnum(DeviceStorageMode)
  storageMode?: DeviceStorageMode;
}

export class AddDeviceRootDto implements AddDeviceRootRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  localPath!: string;

  @IsOptional()
  @IsBoolean()
  isReadOnly?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(/^\d+$/, {
    message: 'quotaBytes must be a non-negative integer string',
  })
  quotaBytes?: string | null;
}

export class UpdateDeviceRootDto implements UpdateDeviceRootRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  label?: string;

  @IsOptional()
  @IsBoolean()
  isReadOnly?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(/^\d+$/, {
    message: 'quotaBytes must be a non-negative integer string',
  })
  quotaBytes?: string | null;
}

export class DeviceMkdirDto implements DeviceMkdirRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  path!: string;
}

export class DeviceMoveDto implements DeviceMoveRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  fromPath!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  toPath!: string;
}

export class P2POfferDto implements P2POfferRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(65536)
  sdp!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  iceCandidates?: string[];

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  clientEphemeralPubKey?: string;
}

export class P2PIceCandidateDto implements P2PIceCandidateRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  sessionId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  candidate!: string;
}
