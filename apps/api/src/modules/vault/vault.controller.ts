import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Res,
  StreamableFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { diskStorage } from 'multer';
import * as os from 'os';
import type {
  ApiResponse,
  PasswordEntryDto,
  VaultFileItemDto,
  VaultStatusResponse,
  VaultUnlockResponse,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CreatePasswordEntryDto,
  UpdatePasswordEntryDto,
  VaultSetupDto,
  VaultUnlockDto,
} from './dto/vault.dto';
import { VaultService, type VaultRequestMeta } from './vault.service';

const MAX_VAULT_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB per file

@Controller('vault')
@UseGuards(JwtAuthGuard)
export class VaultController {
  constructor(private readonly vaultService: VaultService) {}

  // --- STATUS, SETUP & UNLOCK ---

  @Get('status')
  async getStatus(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<VaultStatusResponse>> {
    const data = await this.vaultService.getStatus(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('setup')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async setupVault(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VaultSetupDto,
    @Req() req: Request,
  ): Promise<ApiResponse<VaultStatusResponse>> {
    const data = await this.vaultService.setupVault(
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

  @Post('unlock')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  async unlockVault(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VaultUnlockDto,
    @Req() req: Request,
  ): Promise<ApiResponse<VaultUnlockResponse>> {
    const data = await this.vaultService.unlockVault(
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

  @Post('lock')
  @HttpCode(HttpStatus.OK)
  async lockVault(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @Req() req: Request,
  ): Promise<ApiResponse<{ locked: boolean }>> {
    const data = await this.vaultService.lockVault(
      user,
      vaultToken,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- PRIVATE VAULT FILES ---

  @Get('files')
  async listVaultFiles(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
  ): Promise<ApiResponse<VaultFileItemDto[]>> {
    const data = await this.vaultService.listVaultFiles(user, vaultToken);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('files/upload')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(
    FilesInterceptor('files', 10, {
      storage: diskStorage({
        destination: os.tmpdir(),
        filename: (_req, _file, cb) => cb(null, `fmkal-vault-${randomUUID()}.tmp`),
      }),
      limits: {
        fileSize: MAX_VAULT_UPLOAD_BYTES,
        files: 10,
      },
    }),
  )
  async uploadVaultFiles(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @UploadedFiles() files: Express.Multer.File[],
    @Req() req: Request,
  ): Promise<ApiResponse<VaultFileItemDto[]>> {
    const data = await this.vaultService.uploadVaultFiles(
      user,
      vaultToken,
      files,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('files/:id/download')
  async downloadVaultFile(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) fileId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const decrypted = await this.vaultService.downloadVaultFile(
      user,
      vaultToken,
      fileId,
      this.extractMeta(req),
    );

    const asciiFallback = decrypted.fileName
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/"/g, '');
    const encodedUtf8 = encodeURIComponent(decrypted.fileName);

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader(
      'Content-Type',
      decrypted.mimeType || 'application/octet-stream',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
    );

    return new StreamableFile(decrypted.buffer);
  }

  @Delete('files/:id')
  async deleteVaultFile(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) fileId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.vaultService.deleteVaultFile(
      user,
      vaultToken,
      fileId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- PASSWORD VAULT ---

  @Get('passwords')
  async listPasswords(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
  ): Promise<ApiResponse<PasswordEntryDto[]>> {
    const data = await this.vaultService.listPasswords(user, vaultToken);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('passwords')
  @HttpCode(HttpStatus.CREATED)
  async createPassword(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @Body() dto: CreatePasswordEntryDto,
    @Req() req: Request,
  ): Promise<ApiResponse<PasswordEntryDto>> {
    const data = await this.vaultService.createPassword(
      user,
      vaultToken,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('passwords/:id')
  async updatePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) entryId: string,
    @Body() dto: UpdatePasswordEntryDto,
    @Req() req: Request,
  ): Promise<ApiResponse<PasswordEntryDto>> {
    const data = await this.vaultService.updatePassword(
      user,
      vaultToken,
      entryId,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('passwords/:id')
  async deletePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-vault-token') vaultToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) entryId: string,
    @Req() req: Request,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.vaultService.deletePassword(
      user,
      vaultToken,
      entryId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  private extractMeta(req: Request): VaultRequestMeta {
    // Rely on Express's validated req.ip (respects app.set('trust proxy', 1)) to prevent X-Forwarded-For spoofing
    const ipAddress = req.ip ?? null;
    const userAgent = req.headers['user-agent'] ?? null;
    return { ipAddress, userAgent };
  }
}
