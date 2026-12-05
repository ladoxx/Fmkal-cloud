import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { extractRequestMeta } from '../../common/request-ip.util';
import type {
  ApiResponse,
  AuthUserProfile,
  LoginResponse,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from './decorators/current-user.decorator';
import {
  ForgotPasswordDto,
  LoginDto,
  Resend2faDto,
  ResetPasswordDto,
  Verify2faDto,
} from './dto/auth.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import {
  AuthService,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
} from './auth.service';

@Controller('auth')
export class AuthController {
  private readonly isProduction: boolean;

  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
  ) {
    this.isProduction =
      this.configService.get<string>('NODE_ENV', 'development') === 'production';
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 8 } })
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<LoginResponse>> {
    const result = await this.authService.login(dto, this.extractMeta(req));

    if (result.refreshToken && result.refreshTtlMs) {
      this.setRefreshCookie(res, result.refreshToken, result.refreshTtlMs);
    }

    return {
      success: true,
      data: result.response,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('verify-2fa')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 8 } })
  async verify2fa(
    @Body() dto: Verify2faDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<LoginResponse>> {
    const result = await this.authService.verify2fa(dto, this.extractMeta(req));

    if (result.refreshToken && result.refreshTtlMs) {
      this.setRefreshCookie(res, result.refreshToken, result.refreshTtlMs);
    }

    return {
      success: true,
      data: result.response,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('resend-2fa')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 3 } })
  async resend2fa(
    @Body() dto: Resend2faDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ sent: boolean }>> {
    const data = await this.authService.resend2faCode(
      dto.challengeToken,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<{ accessToken: string; user: AuthUserProfile }>> {
    const rawRefreshToken = this.readRefreshCookie(req);

    try {
      const result = await this.authService.refresh(
        rawRefreshToken,
        this.extractMeta(req),
      );

      this.setRefreshCookie(res, result.refreshToken, result.refreshTtlMs);

      return {
        success: true,
        data: {
          accessToken: result.accessToken,
          user: result.user,
        },
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      this.clearRefreshCookie(res);
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<{ loggedOut: boolean }>> {
    const rawRefreshToken = this.readRefreshCookie(req);
    await this.authService.logout(rawRefreshToken, this.extractMeta(req));
    this.clearRefreshCookie(res);

    return {
      success: true,
      data: { loggedOut: true },
      timestamp: new Date().toISOString(),
    };
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ requested: boolean }>> {
    const data = await this.authService.forgotPassword(
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Req() req: Request,
  ): Promise<ApiResponse<{ reset: boolean }>> {
    const data = await this.authService.resetPassword(
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  async getMe(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<AuthUserProfile>> {
    const profile = await this.authService.getMe(user.sub);
    return {
      success: true,
      data: profile,
      timestamp: new Date().toISOString(),
    };
  }

  private setRefreshCookie(
    res: Response,
    token: string,
    maxAgeMs: number,
  ): void {
    res.cookie(REFRESH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
      secure: this.isProduction,
      maxAge: maxAgeMs,
    });
  }

  private clearRefreshCookie(res: Response): void {
    res.clearCookie(REFRESH_COOKIE_NAME, {
      httpOnly: true,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
      secure: this.isProduction,
    });
  }

  private readRefreshCookie(req: Request): string | undefined {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const value = cookies?.[REFRESH_COOKIE_NAME];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }

  private extractMeta(req: Request): {
    ipAddress: string | null;
    userAgent: string | null;
  } {
    return extractRequestMeta(req);
  }
}
