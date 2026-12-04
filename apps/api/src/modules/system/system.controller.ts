import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  UserRole,
  type ApiResponse,
  type BackupJobLogDto,
  type CleanupRunResponse,
  type RetentionPolicyDto,
  type SystemMetricsDto,
} from '@fmkal/shared';
import { extractRequestMeta } from '../../common/request-ip.util';
import {
  CurrentUser,
  type AuthenticatedRequest,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SuperAdminApprovalGuard } from '../auth/guards/super-admin-approval.guard';
import {
  BackupCleanupService,
  type SystemRequestMeta,
} from './backup-cleanup.service';
import { SendTestEmailDto, UpdateRetentionPolicyDto } from './dto/system.dto';
import { MailService } from './mail.service';
import { SystemMonitorService } from './system-monitor.service';

@Controller('system')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class SystemController {
  constructor(
    private readonly monitorService: SystemMonitorService,
    private readonly backupCleanupService: BackupCleanupService,
    private readonly mailService: MailService,
  ) {}

  @Get('metrics')
  async getMetrics(): Promise<ApiResponse<SystemMetricsDto>> {
    const data = await this.monitorService.getMetrics();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('backups')
  async listBackups(): Promise<ApiResponse<BackupJobLogDto[]>> {
    const data = await this.backupCleanupService.listBackups();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('backups/run')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SuperAdminApprovalGuard)
  async runManualBackup(
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<BackupJobLogDto>> {
    const data = await this.backupCleanupService.runBackup(
      'MANUAL',
      actor,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('retention')
  async getRetentionPolicy(): Promise<ApiResponse<RetentionPolicyDto>> {
    const data = await this.backupCleanupService.getRetentionPolicy();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put('retention')
  @UseGuards(SuperAdminApprovalGuard)
  async updateRetentionPolicy(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpdateRetentionPolicyDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<RetentionPolicyDto>> {
    const data = await this.backupCleanupService.updateRetentionPolicy(
      actor,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('cleanup/run')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SuperAdminApprovalGuard)
  async runCleanup(
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<CleanupRunResponse>> {
    const data = await this.backupCleanupService.runCleanup(
      actor,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('smtp/test')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async sendTestEmail(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: SendTestEmailDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ sent: boolean; toEmail: string }>> {
    const meta = this.extractMeta(req);
    const data = await this.mailService.sendTestEmail(dto.toEmail, actor.sub, {
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  private extractMeta(req: AuthenticatedRequest): SystemRequestMeta {
    return {
      ...extractRequestMeta(req),
      approvedByMasterPin: req.approvedByMasterPin === true,
    };
  }
}
