import {
  Body,
  Controller,
  Get,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import type {
  ApiResponse,
  DashboardSummaryResponse,
  DashboardWidgetConfig,
  GlobalSearchResult,
  NotificationItemDto,
  SecurityAuditItem,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { DashboardService } from './dashboard.service';
import {
  ActivityQueryDto,
  GlobalSearchQueryDto,
  UpdateDashboardLayoutDto,
} from './dto/dashboard.dto';

@Controller()
@UseGuards(JwtAuthGuard)
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('dashboard/summary')
  async getSummary(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<DashboardSummaryResponse>> {
    const data = await this.dashboardService.getSummary(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Put('dashboard/layout')
  async updateLayout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateDashboardLayoutDto,
  ): Promise<ApiResponse<DashboardWidgetConfig[]>> {
    const data = await this.dashboardService.updateLayout(user, dto.layout);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('search')
  async globalSearch(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: GlobalSearchQueryDto,
  ): Promise<ApiResponse<GlobalSearchResult>> {
    const data = await this.dashboardService.globalSearch(user, query.q);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('activity')
  async listActivity(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ActivityQueryDto,
  ): Promise<ApiResponse<SecurityAuditItem[]>> {
    const data = await this.dashboardService.listActivity(
      user,
      query.action,
      query.limit,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('notifications')
  async listNotifications(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<NotificationItemDto[]>> {
    const data = await this.dashboardService.listNotifications(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
