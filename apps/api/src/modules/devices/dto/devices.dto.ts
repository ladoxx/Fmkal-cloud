import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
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
  DeviceStorageMode,
  SyncConflictPolicy,
  SyncDirection,
  type AddDeviceRootRequest,
  type AddSyncMemberRequest,
  type CompleteDevicePairingRequest,
  type CreateDeviceShareRequest,
  type CreateSyncGroupRequest,
  type DeviceMkdirRequest,
  type DeviceMoveRequest,
  type E2EDownloadRequest,
  type E2EUploadChunkRequest,
  type E2EUploadInitRequest,
  type P2PIceCandidateRequest,
  type P2POfferRequest,
  type PlacementPolicy,
  type ResolveUnifiedTargetRequest,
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

export class E2EDownloadDto implements E2EDownloadRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  path!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  @MaxLength(512)
  clientEphemeralPubKey!: string;
}

export class E2EUploadInitDto implements E2EUploadInitRequest {
  @IsString()
  @MaxLength(1024)
  path!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @IsInt()
  @Min(0)
  @Max(1024 * 1024 * 1024)
  totalBytes!: number;

  @IsString()
  @IsNotEmpty()
  @MinLength(32)
  @MaxLength(512)
  clientEphemeralPubKey!: string;
}

export class E2EUploadChunkDto implements E2EUploadChunkRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  uploadId!: string;

  @IsInt()
  @Min(0)
  @Max(1_000_000)
  seq!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  nonceB64!: string;

  @IsString()
  @MaxLength(2 * 1024 * 1024)
  ciphertextB64!: string;

  @IsBoolean()
  done!: boolean;
}

export class CreateSyncGroupDto implements CreateSyncGroupRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsEnum(SyncConflictPolicy)
  conflictPolicy?: SyncConflictPolicy;
}

export class AddSyncMemberDto implements AddSyncMemberRequest {
  @IsUUID()
  deviceId!: string;

  @IsUUID()
  rootId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  subfolderPath?: string;

  @IsOptional()
  @IsEnum(SyncDirection)
  direction?: SyncDirection;
}

export class CreateDeviceShareDto implements CreateDeviceShareRequest {
  @IsUUID()
  deviceId!: string;

  @IsUUID()
  rootId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  relativePath!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24 * 365)
  expiresInHours?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  maxDownloads?: number;
}

export class PublicDeviceShareDownloadDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

export class ResolveUnifiedTargetDto implements ResolveUnifiedTargetRequest {
  @IsIn(['AUTO', 'MANUAL'])
  policy!: PlacementPolicy;

  @IsOptional()
  @IsUUID()
  deviceId?: string;

  @IsOptional()
  @IsUUID()
  rootId?: string;

  @IsInt()
  @Min(0)
  fileSizeBytes!: number;
}
