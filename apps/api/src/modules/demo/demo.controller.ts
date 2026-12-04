import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { UserRole, type ApiResponse, type DemoStatusDto } from '@fmkal/shared';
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
import type { AdminRequestMeta } from '../admin/admin.service';
import { ProvisionDemoDto } from '../admin/dto/admin.dto';
import { DemoService } from './demo.service';

@Controller('admin/demo')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
export class DemoController {
  constructor(private readonly demoService: DemoService) {}

  @Get('status')
  async getStatus(): Promise<ApiResponse<DemoStatusDto>> {
    const data = await this.demoService.getStatus();
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Post('provision')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SuperAdminApprovalGuard)
  async provisionDemo(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: ProvisionDemoDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<DemoStatusDto>> {
    const data = await this.demoService.provisionDemo(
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

  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SuperAdminApprovalGuard)
  async resetDemo(
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<ApiResponse<DemoStatusDto>> {
    const data = await this.demoService.resetDemo(actor, this.extractMeta(req));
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
