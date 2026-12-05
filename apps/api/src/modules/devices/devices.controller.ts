import * as os from 'os';
import { randomUUID } from 'crypto';
import { diskStorage } from 'multer';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type {
  ApiResponse,
  CompleteDevicePairingResponse,
  CreatePairingCodeResponse,
  DeviceBrowseResponse,
  DeviceFileEntryDto,
  DevicePublicShareDto,
  E2EDownloadResponse,
  E2EUploadChunkResponse,
  E2EUploadInitResponse,
  P2PAnswerResponse,
  P2PDeviceStatusDto,
  P2PIceConfigResponse,
  PendingDeviceOperationDto,
  PublicDeviceShareInfoDto,
  ResolveUnifiedTargetResponse,
  StorageDeviceDto,
  SyncGroupDto,
  SyncRunResultDto,
  UnifiedFilesResponse,
  UnifiedUploadResponse,
} from '@fmkal/shared';
import { extractRequestMeta } from '../../common/request-ip.util';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DevicesService } from './devices.service';
import { SyncService } from './sync.service';
import {
  AddDeviceRootDto,
  AddSyncMemberDto,
  CompleteDevicePairingDto,
  CreateDeviceShareDto,
  CreateSyncGroupDto,
  DeviceMkdirDto,
  DeviceMoveDto,
  E2EDownloadDto,
  E2EUploadChunkDto,
  E2EUploadInitDto,
  P2PIceCandidateDto,
  P2POfferDto,
  PublicDeviceShareDownloadDto,
  ResolveUnifiedTargetDto,
  UpdateDeviceDto,
  UpdateDeviceRootDto,
} from './dto/devices.dto';

const MAX_DEVICE_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB

@Controller('devices')
export class DevicesController {
  constructor(
    private readonly devicesService: DevicesService,
    private readonly syncService: SyncService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  async listDevices(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<StorageDeviceDto[]>> {
    const data = await this.devicesService.listDevices(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('pairing-code')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async createPairingCode(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ): Promise<ApiResponse<CreatePairingCodeResponse>> {
    const data = await this.devicesService.createPairingCode(
      user,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('pair')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async pairDevice(
    @Body() dto: CompleteDevicePairingDto,
    @Req() req: Request,
  ): Promise<ApiResponse<CompleteDevicePairingResponse>> {
    const data = await this.devicesService.pairDevice(
      dto,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('unified/files')
  @UseGuards(JwtAuthGuard)
  async listUnifiedFiles(
    @CurrentUser() user: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('deviceId') deviceId?: string,
    @Query('kind') kind?: string,
  ): Promise<ApiResponse<UnifiedFilesResponse>> {
    const normalizedKind =
      kind === 'files' || kind === 'folders' ? kind : 'all';
    const data = await this.devicesService.listUnifiedFiles(user, {
      search,
      deviceId,
      kind: normalizedKind,
    });
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('unified/upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: os.tmpdir(),
        filename: (_req, _file, cb) =>
          cb(null, `fmkal-dev-upload-${randomUUID()}.tmp`),
      }),
      limits: { fileSize: MAX_DEVICE_UPLOAD_BYTES },
    }),
  )
  async uploadUnifiedFile(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body()
    body?: {
      policy?: string;
      deviceId?: string;
      rootId?: string;
      path?: string;
    },
    @Query('policy') queryPolicy?: string,
    @Query('deviceId') queryDeviceId?: string,
    @Query('rootId') queryRootId?: string,
    @Query('path') queryPath?: string,
  ): Promise<ApiResponse<UnifiedUploadResponse>> {
    const data = await this.devicesService.uploadUnifiedFile(user, file, {
      policy: body?.policy ?? queryPolicy,
      deviceId: body?.deviceId ?? queryDeviceId,
      rootId: body?.rootId ?? queryRootId,
      path: body?.path ?? queryPath,
    });
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('unified/resolve-target')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async resolveUnifiedTarget(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ResolveUnifiedTargetDto,
  ): Promise<ApiResponse<ResolveUnifiedTargetResponse>> {
    const data = await this.devicesService.resolveUnifiedTarget(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('operations')
  @UseGuards(JwtAuthGuard)
  async listOperations(
    @CurrentUser() user: AuthenticatedUser,
    @Query('deviceId') deviceId?: string,
    @Query('status') status?: string,
  ): Promise<ApiResponse<PendingDeviceOperationDto[]>> {
    const data = await this.devicesService.listOperations(user, {
      deviceId,
      status,
    });
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('operations/:opId/cancel')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async cancelOperation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('opId', new ParseUUIDPipe()) opId: string,
  ): Promise<ApiResponse<PendingDeviceOperationDto>> {
    const data = await this.devicesService.cancelOperation(user, opId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('operations/:opId')
  @UseGuards(JwtAuthGuard)
  async deleteOperation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('opId', new ParseUUIDPipe()) opId: string,
  ): Promise<ApiResponse<{ deleted: boolean; opId: string }>> {
    const data = await this.devicesService.deleteOperation(user, opId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('p2p/ice-config')
  @UseGuards(JwtAuthGuard)
  getP2PIceConfig(
    @CurrentUser() user: AuthenticatedUser,
  ): ApiResponse<P2PIceConfigResponse> {
    const data = this.devicesService.getP2PIceConfig(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('sync-groups')
  @UseGuards(JwtAuthGuard)
  async listSyncGroups(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<SyncGroupDto[]>> {
    const data = await this.syncService.listSyncGroups(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('sync-groups')
  @UseGuards(JwtAuthGuard)
  async createSyncGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSyncGroupDto,
  ): Promise<ApiResponse<SyncGroupDto>> {
    const data = await this.syncService.createSyncGroup(user, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('sync-groups/:groupId')
  @UseGuards(JwtAuthGuard)
  async deleteSyncGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
  ): Promise<ApiResponse<{ deleted: boolean; groupId: string }>> {
    const data = await this.syncService.deleteSyncGroup(user, groupId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('sync-groups/:groupId/members')
  @UseGuards(JwtAuthGuard)
  async addSyncMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Body() dto: AddSyncMemberDto,
  ): Promise<ApiResponse<SyncGroupDto>> {
    const data = await this.syncService.addMember(user, groupId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('sync-groups/:groupId/members/:memberId')
  @UseGuards(JwtAuthGuard)
  async removeSyncMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
  ): Promise<ApiResponse<SyncGroupDto>> {
    const data = await this.syncService.removeMember(user, groupId, memberId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('sync-groups/:groupId/run')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async runSyncGroup(
    @CurrentUser() user: AuthenticatedUser,
    @Param('groupId', new ParseUUIDPipe()) groupId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<SyncRunResultDto>> {
    const data = await this.syncService.runSyncGroup(
      user,
      groupId,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('shares')
  @UseGuards(JwtAuthGuard)
  async listDeviceShares(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<DevicePublicShareDto[]>> {
    const data = await this.devicesService.listDeviceShares(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('shares')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  async createDeviceShare(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateDeviceShareDto,
    @Req() req: Request,
  ): Promise<ApiResponse<DevicePublicShareDto>> {
    const data = await this.devicesService.createDeviceShare(
      user,
      dto,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('shares/:shareId')
  @UseGuards(JwtAuthGuard)
  async deleteDeviceShare(
    @CurrentUser() user: AuthenticatedUser,
    @Param('shareId', new ParseUUIDPipe()) shareId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; shareId: string }>> {
    const data = await this.devicesService.deleteDeviceShare(
      user,
      shareId,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('public/:token')
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  async getPublicDeviceShareInfo(
    @Param('token') token: string,
  ): Promise<ApiResponse<PublicDeviceShareInfoDto>> {
    const data = await this.devicesService.getPublicDeviceShareInfo(token);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('public/:token/download')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  async downloadPublicDeviceShare(
    @Param('token') token: string,
    @Body() dto: PublicDeviceShareDownloadDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.devicesService.downloadPublicDeviceShare(
      token,
      dto,
    );

    res.setHeader('Content-Disposition', payload.contentDisposition);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, no-store');
    if (payload.totalBytes !== undefined) {
      res.setHeader('Content-Length', String(payload.totalBytes));
    }

    return new StreamableFile(payload.stream);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard)
  async updateDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Body() dto: UpdateDeviceDto,
  ): Promise<ApiResponse<StorageDeviceDto>> {
    const data = await this.devicesService.updateDevice(user, deviceId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/revoke')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async revokeDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<StorageDeviceDto>> {
    const data = await this.devicesService.revokeDevice(
      user,
      deviceId,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard)
  async deleteDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; deviceId: string }>> {
    const data = await this.devicesService.deleteDevice(
      user,
      deviceId,
      extractRequestMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':id/p2p/status')
  @UseGuards(JwtAuthGuard)
  async getDeviceP2PStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
  ): Promise<ApiResponse<P2PDeviceStatusDto>> {
    const data = await this.devicesService.getDeviceP2PStatus(user, deviceId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/p2p/offer')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 15 } })
  async negotiateP2POffer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Body() dto: P2POfferDto,
  ): Promise<ApiResponse<P2PAnswerResponse>> {
    const data = await this.devicesService.negotiateP2POffer(
      user,
      deviceId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/p2p/ice')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  async sendP2PIceCandidate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Body() dto: P2PIceCandidateDto,
  ): Promise<ApiResponse<{ forwarded: boolean }>> {
    const data = await this.devicesService.sendP2PIceCandidate(
      user,
      deviceId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/roots')
  @UseGuards(JwtAuthGuard)
  async addAllowedRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Body() dto: AddDeviceRootDto,
  ): Promise<ApiResponse<StorageDeviceDto>> {
    const data = await this.devicesService.addAllowedRoot(user, deviceId, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch(':id/roots/:rootId')
  @UseGuards(JwtAuthGuard)
  async updateAllowedRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Body() dto: UpdateDeviceRootDto,
  ): Promise<ApiResponse<StorageDeviceDto>> {
    const data = await this.devicesService.updateAllowedRoot(
      user,
      deviceId,
      rootId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':id/roots/:rootId')
  @UseGuards(JwtAuthGuard)
  async deleteAllowedRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
  ): Promise<ApiResponse<StorageDeviceDto>> {
    const data = await this.devicesService.deleteAllowedRoot(
      user,
      deviceId,
      rootId,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':id/roots/:rootId/entries')
  @UseGuards(JwtAuthGuard)
  async listRootEntries(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Query('prefix') prefix?: string,
  ): Promise<ApiResponse<DeviceFileEntryDto[]>> {
    const data = await this.devicesService.listRootEntries(
      user,
      deviceId,
      rootId,
      prefix,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':id/roots/:rootId/browse')
  @UseGuards(JwtAuthGuard)
  async browseRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Query('path') path?: string,
  ): Promise<ApiResponse<DeviceBrowseResponse>> {
    const data = await this.devicesService.browseRoot(
      user,
      deviceId,
      rootId,
      path,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/roots/:rootId/mkdir')
  @UseGuards(JwtAuthGuard)
  async mkdirInRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Body() dto: DeviceMkdirDto,
  ): Promise<
    ApiResponse<
      DeviceFileEntryDto & {
        queued?: boolean;
        operation?: PendingDeviceOperationDto;
      }
    >
  > {
    const data = await this.devicesService.mkdirInRoot(
      user,
      deviceId,
      rootId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/roots/:rootId/move')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async moveInRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Body() dto: DeviceMoveDto,
  ): Promise<
    ApiResponse<{
      moved: boolean;
      fromPath: string;
      toPath: string;
      queued?: boolean;
      operation?: PendingDeviceOperationDto;
    }>
  > {
    const data = await this.devicesService.moveInRoot(
      user,
      deviceId,
      rootId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete(':id/roots/:rootId/item')
  @UseGuards(JwtAuthGuard)
  async deleteFromRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Query('path') path?: string,
  ): Promise<
    ApiResponse<{
      deleted: boolean;
      path: string;
      queued?: boolean;
      operation?: PendingDeviceOperationDto;
    }>
  > {
    const data = await this.devicesService.deleteFromRoot(
      user,
      deviceId,
      rootId,
      path,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get(':id/roots/:rootId/stream')
  @UseGuards(JwtAuthGuard)
  async streamFromRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Query('path') path: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.devicesService.streamFromRoot(
      user,
      deviceId,
      rootId,
      path,
    );

    res.setHeader('Content-Type', payload.contentType);
    res.setHeader('Content-Disposition', payload.contentDisposition);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (payload.totalBytes !== undefined) {
      res.setHeader('Content-Length', String(payload.totalBytes));
    }

    return new StreamableFile(payload.stream);
  }

  @Get(':id/roots/:rootId/download')
  @UseGuards(JwtAuthGuard)
  async downloadFromRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Query('path') path: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const payload = await this.devicesService.downloadFromRoot(
      user,
      deviceId,
      rootId,
      path,
    );

    res.setHeader('Content-Disposition', payload.contentDisposition);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, no-store');
    if (payload.totalBytes !== undefined) {
      res.setHeader('Content-Length', String(payload.totalBytes));
    }

    return new StreamableFile(payload.stream);
  }

  @Post(':id/roots/:rootId/upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: diskStorage({
        destination: os.tmpdir(),
        filename: (_req, _file, cb) =>
          cb(null, `fmkal-dev-upload-${randomUUID()}.tmp`),
      }),
      limits: { fileSize: MAX_DEVICE_UPLOAD_BYTES },
    }),
  )
  async uploadToRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Query('path') path: string | undefined,
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<ApiResponse<DeviceFileEntryDto>> {
    const data = await this.devicesService.uploadToRoot(
      user,
      deviceId,
      rootId,
      path,
      file,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/roots/:rootId/e2e-download')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async e2eDownloadFromRoot(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Body() dto: E2EDownloadDto,
  ): Promise<ApiResponse<E2EDownloadResponse>> {
    const data = await this.devicesService.e2eDownloadFromRoot(
      user,
      deviceId,
      rootId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/roots/:rootId/e2e-upload-init')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async e2eUploadInit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Body() dto: E2EUploadInitDto,
  ): Promise<ApiResponse<E2EUploadInitResponse>> {
    const data = await this.devicesService.e2eUploadInit(
      user,
      deviceId,
      rootId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post(':id/roots/:rootId/e2e-upload-chunk')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async e2eUploadChunk(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Param('rootId', new ParseUUIDPipe()) rootId: string,
    @Body() dto: E2EUploadChunkDto,
  ): Promise<ApiResponse<E2EUploadChunkResponse>> {
    const data = await this.devicesService.e2eUploadChunk(
      user,
      deviceId,
      rootId,
      dto,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
