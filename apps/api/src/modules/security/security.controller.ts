import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { extractRequestMeta } from '../../common/request-ip.util';
import type {
  ApiResponse,
  ChangePasswordRequest,
  SecurityAuditItem,
  SessionInfo,
  TotpSetupResponse,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SecurityService } from './security.service';

export class ChangePasswordDto implements ChangePasswordRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(8)
  @MaxLength(128)
  newPassword!: string;
}

export class TotpCodeDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit numeric TOTP code' })
  code!: string;
}

export class DisableTotpDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'code must be a 6-digit numeric 2FA code' })
  code!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  password?: string;
}

@Controller('security')
@UseGuards(JwtAuthGuard)
export class SecurityController {
  constructor(private readonly securityService: SecurityService) {}

  @Get('sessions')
  async listSessions(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<SessionInfo[]>> {
    const data = await this.securityService.listSessions(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('sessions/:id')
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) sessionId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ revoked: boolean; sessionId: string }>> {
    const data = await this.securityService.revokeSession(
      user,
      sessionId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('login-history')
  async getLoginHistory(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<SecurityAuditItem[]>> {
    const data = await this.securityService.getLoginHistory(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ changed: boolean }>> {
    const data = await this.securityService.changePassword(
      user,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('2fa/setup')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async setupTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ): Promise<ApiResponse<TotpSetupResponse>> {
    const data = await this.securityService.setupTotp(
      user,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('2fa/send-disable-code')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async sendDisable2faCode(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ): Promise<ApiResponse<{ emailSent: boolean; maskedEmail: string }>> {
    const data = await this.securityService.sendDisable2faCode(
      user,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('2fa/enable')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async enableTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TotpCodeDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ totpEnabled: boolean }>> {
    const data = await this.securityService.enableTotp(
      user,
      dto.code,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('2fa/disable')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 6 } })
  async disableTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DisableTotpDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ totpEnabled: boolean }>> {
    const data = await this.securityService.disableTotp(
      user,
      dto.code,
      dto.password,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  private extractMeta(req: Request): {
    ipAddress: string | null;
    userAgent: string | null;
  } {
    return extractRequestMeta(req);
  }
}
