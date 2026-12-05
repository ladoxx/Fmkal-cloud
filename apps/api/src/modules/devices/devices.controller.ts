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
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import type {
  ApiResponse,
  CompleteDevicePairingResponse,
  CreatePairingCodeResponse,
  DeviceFileEntryDto,
  StorageDeviceDto,
} from '@fmkal/shared';
import { extractRequestMeta } from '../../common/request-ip.util';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DevicesService } from './devices.service';
import {
  AddDeviceRootDto,
  CompleteDevicePairingDto,
  UpdateDeviceDto,
  UpdateDeviceRootDto,
} from './dto/devices.dto';

@Controller('devices')
export class DevicesController {
  constructor(private readonly devicesService: DevicesService) {}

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
}
