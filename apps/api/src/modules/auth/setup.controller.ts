import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { extractRequestMeta } from '../../common/request-ip.util';
import type {
  ApiResponse,
  AuthUserProfile,
  SetupStatusResponse,
} from '@fmkal/shared';
import { SetupCompleteDto, SetupVerifyTokenDto } from './dto/auth.dto';
import { SetupService } from './setup.service';

@Controller('setup')
export class SetupController {
  constructor(private readonly setupService: SetupService) {}

  @Get('status')
  async getStatus(): Promise<ApiResponse<SetupStatusResponse>> {
    const data = await this.setupService.getStatus();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('verify-token')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async verifyToken(
    @Body() dto: SetupVerifyTokenDto,
  ): Promise<ApiResponse<{ valid: boolean }>> {
    const data = await this.setupService.verifyToken(dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('complete')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async completeSetup(
    @Body() dto: SetupCompleteDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ user: AuthUserProfile }>> {
    const data = await this.setupService.completeSetup(
      dto,
      extractRequestMeta(req),
    );

    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
