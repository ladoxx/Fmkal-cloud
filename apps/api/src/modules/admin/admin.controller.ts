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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  UserRole,
  type AdminAuditLogItemDto,
  type AdminBillingOverviewDto,
  type AdminGroupDto,
  type AdminResetPasswordResponse,
  type AdminSessionItemDto,
  type AdminSystemSettingsDto,
  type AdminUserItemDto,
  type AdminV2OverviewDto,
  type ApiResponse,
  type EmailTemplateDto,
  type PublicLinkDto,
  type SmtpConfigDto,
  type StoragePoolInfo,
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
  AddGroupMemberDto,
  AdminCreateStoragePoolDto,
  AdminCreateUserDto,
  AdminUpdateStoragePoolDto,
  AdminUpdateUserDto,
  CreateGroupDto,
  TestEmailTemplateDto,
  UpdateEmailTemplateDto,
  UpdateMasterApprovalPinDto,
  UpdateSmtpConfigDto,
  UpdateSystemSettingsDto,
} from './dto/admin.dto';
import { AdminService, type AdminRequestMeta } from './admin.service';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  // --- USERS ---

  @Get('users')
  async listUsers(): Promise<ApiResponse<AdminUserItemDto[]>> {
    const data = await this.adminService.listUsers();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('users')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(SuperAdminApprovalGuard)
  async createUser(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: AdminCreateUserDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<AdminUserItemDto>> {
    const data = await this.adminService.createUser(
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

  @Patch('users/:id')
  @UseGuards(SuperAdminApprovalGuard)
  async updateUser(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Body() dto: AdminUpdateUserDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<AdminUserItemDto>> {
    const data = await this.adminService.updateUser(
      actor,
      userId,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('users/:id')
  @UseGuards(SuperAdminApprovalGuard)
  async deleteUser(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.adminService.deleteUser(
      actor,
      userId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- GROUPS ---

  @Get('groups')
  async listGroups(): Promise<ApiResponse<AdminGroupDto[]>> {
    const data = await this.adminService.listGroups();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('groups')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(SuperAdminApprovalGuard)
  async createGroup(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: CreateGroupDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<AdminGroupDto>> {
    const data = await this.adminService.createGroup(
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

  @Post('groups/:id/members')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(SuperAdminApprovalGuard)
  async addGroupMember(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) groupId: string,
    @Body() dto: AddGroupMemberDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ added: boolean; groupId: string; userId: string }>> {
    const data = await this.adminService.addGroupMember(
      actor,
      groupId,
      dto.userId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('groups/:id/members/:userId')
  @UseGuards(SuperAdminApprovalGuard)
  async removeGroupMember(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) groupId: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<
    ApiResponse<{ removed: boolean; groupId: string; userId: string }>
  > {
    const data = await this.adminService.removeGroupMember(
      actor,
      groupId,
      userId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('groups/:id')
  @UseGuards(SuperAdminApprovalGuard)
  async deleteGroup(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) groupId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.adminService.deleteGroup(
      actor,
      groupId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- STORAGE POOLS ---

  @Post('storage-pools')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(SuperAdminApprovalGuard)
  async createStoragePool(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: AdminCreateStoragePoolDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<StoragePoolInfo>> {
    const data = await this.adminService.createStoragePool(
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

  @Patch('storage-pools/:id')
  @UseGuards(SuperAdminApprovalGuard)
  async updateStoragePool(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) poolId: string,
    @Body() dto: AdminUpdateStoragePoolDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<StoragePoolInfo>> {
    const data = await this.adminService.updateStoragePool(
      actor,
      poolId,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- EMERGENCY SESSIONS & PUBLIC LINKS ---

  @Get('sessions')
  async listActiveSessions(): Promise<ApiResponse<AdminSessionItemDto[]>> {
    const data = await this.adminService.listActiveSessions();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('sessions/:id')
  @UseGuards(SuperAdminApprovalGuard)
  async revokeSession(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) sessionId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ revoked: boolean; id: string }>> {
    const data = await this.adminService.revokeSession(
      actor,
      sessionId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('public-links')
  async listAllPublicLinks(): Promise<ApiResponse<PublicLinkDto[]>> {
    const data = await this.adminService.listAllPublicLinks();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('public-links/:id')
  @UseGuards(SuperAdminApprovalGuard)
  async deletePublicLink(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) linkId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.adminService.deletePublicLink(
      actor,
      linkId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- V2 PERSONAL CLOUD OVERVIEW & EMERGENCY CONTROLS ---

  @Get('v2/overview')
  async getV2Overview(): Promise<ApiResponse<AdminV2OverviewDto>> {
    const data = await this.adminService.getV2Overview();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('v2/devices/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SuperAdminApprovalGuard)
  async revokeV2Device(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) deviceId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ revoked: boolean; id: string }>> {
    const data = await this.adminService.revokeV2Device(
      actor,
      deviceId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Delete('v2/shares/:shareId')
  @UseGuards(SuperAdminApprovalGuard)
  async deleteV2Share(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('shareId', new ParseUUIDPipe()) shareId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ deleted: boolean; id: string }>> {
    const data = await this.adminService.deleteV2Share(
      actor,
      shareId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- SUBSCRIPTIONS & BILLING (SUPER ADMIN ONLY) ---

  @Get('billing/overview')
  @Roles(UserRole.SUPER_ADMIN)
  async getBillingOverview(): Promise<ApiResponse<AdminBillingOverviewDto>> {
    const data = await this.adminService.getBillingOverview();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('billing/upgrade-requests/:id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async approveUpgradeRequest(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) requestId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ approved: boolean; id: string }>> {
    const data = await this.adminService.approveUpgradeRequest(
      actor,
      requestId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('billing/upgrade-requests/:id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async rejectUpgradeRequest(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) requestId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ rejected: boolean; id: string }>> {
    const data = await this.adminService.rejectUpgradeRequest(
      actor,
      requestId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- SUPER ADMIN USER SUPPORT & EMERGENCY SECURITY ---

  @Post('users/:id/reset-2fa')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async resetUser2fa(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ reset: boolean; userId: string }>> {
    const data = await this.adminService.resetUser2fa(
      actor,
      userId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('users/:id/reset-password')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async resetUserPassword(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<AdminResetPasswordResponse>> {
    const data = await this.adminService.resetUserPassword(
      actor,
      userId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async revokeUserSessions(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) userId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ revokedCount: number }>> {
    const data = await this.adminService.revokeUserSessions(
      actor,
      userId,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('sessions/revoke-all-others')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async revokeAllOtherSessions(
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ revokedCount: number }>> {
    const data = await this.adminService.revokeAllOtherSessions(
      actor,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  // --- AUDIT LOGS & SETTINGS ---

  @Get('audit-logs')
  async listAuditLogs(
    @Query('limit') limitRaw?: string,
  ): Promise<ApiResponse<AdminAuditLogItemDto[]>> {
    const parsedLimit = limitRaw ? Number(limitRaw) : 50;
    const data = await this.adminService.listAuditLogs(
      Number.isFinite(parsedLimit) ? parsedLimit : 50,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('settings')
  async getSystemSettings(): Promise<ApiResponse<AdminSystemSettingsDto>> {
    const data = await this.adminService.getSystemSettings();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Patch('settings')
  @UseGuards(SuperAdminApprovalGuard)
  async updateSystemSettings(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpdateSystemSettingsDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<AdminSystemSettingsDto>> {
    const data = await this.adminService.updateSystemSettings(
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

  // --- SUPER_ADMIN ONLY: SMTP & MASTER APPROVAL PIN ---

  @Get('smtp')
  @Roles(UserRole.SUPER_ADMIN)
  async getSmtpConfig(): Promise<ApiResponse<SmtpConfigDto>> {
    const data = await this.adminService.getSmtpConfig();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put('smtp')
  @Roles(UserRole.SUPER_ADMIN)
  @UseGuards(SuperAdminApprovalGuard)
  async updateSmtpConfig(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpdateSmtpConfigDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<SmtpConfigDto>> {
    const data = await this.adminService.updateSmtpConfig(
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

  @Get('email-templates')
  @Roles(UserRole.SUPER_ADMIN)
  async listEmailTemplates(): Promise<ApiResponse<EmailTemplateDto[]>> {
    const data = await this.adminService.listEmailTemplates();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put('email-templates/:key')
  @Roles(UserRole.SUPER_ADMIN)
  @UseGuards(SuperAdminApprovalGuard)
  async updateEmailTemplate(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('key') key: string,
    @Body() dto: UpdateEmailTemplateDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<EmailTemplateDto>> {
    const data = await this.adminService.updateEmailTemplate(
      actor,
      key,
      dto,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('email-templates/:key/reset')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  @UseGuards(SuperAdminApprovalGuard)
  async resetEmailTemplate(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('key') key: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<EmailTemplateDto>> {
    const data = await this.adminService.resetEmailTemplate(
      actor,
      key,
      this.extractMeta(req),
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('email-templates/:key/test')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.SUPER_ADMIN)
  async sendTestEmailTemplate(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('key') key: string,
    @Body() dto: TestEmailTemplateDto,
  ): Promise<ApiResponse<{ sent: boolean; toEmail: string }>> {
    const data = await this.adminService.sendTestEmailTemplate(actor, key, dto);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put('master-pin')
  @Roles(UserRole.SUPER_ADMIN)
  @UseGuards(SuperAdminApprovalGuard)
  async updateMasterApprovalPin(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpdateMasterApprovalPinDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<{ updated: boolean }>> {
    const data = await this.adminService.updateMasterApprovalPin(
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

  private extractMeta(req: AuthenticatedRequest): AdminRequestMeta {
    return {
      ...extractRequestMeta(req),
      approvedByMasterPin: req.approvedByMasterPin === true,
    };
  }
}
