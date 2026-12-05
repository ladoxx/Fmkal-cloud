import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import type {
  ApiResponse,
  FamilyPlanOverviewDto,
  SubscriptionPlanSpec,
  UserSubscriptionSummaryDto,
} from '@fmkal/shared';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BillingService } from './billing.service';
import {
  AddFamilyMemberDto,
  CreatePlanUpgradeRequestDto,
  SelectSubscriptionPlanDto,
} from './dto/billing.dto';

@Controller('billing')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Get('plans')
  listPlans(): ApiResponse<SubscriptionPlanSpec[]> {
    return {
      success: true,
      data: this.billingService.listPlans(),
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async getMySubscription(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<UserSubscriptionSummaryDto>> {
    const data = await this.billingService.getMySubscription(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('select-plan')
  async selectPlan(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SelectSubscriptionPlanDto,
  ): Promise<ApiResponse<UserSubscriptionSummaryDto>> {
    const data = await this.billingService.selectPlan(user, dto.plan);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('upgrade-requests')
  async createUpgradeRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePlanUpgradeRequestDto,
  ): Promise<ApiResponse<UserSubscriptionSummaryDto>> {
    const data = await this.billingService.createUpgradeRequest(
      user,
      dto.requestedPlan,
      dto.note,
    );
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Delete('upgrade-requests/:id')
  async cancelUpgradeRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiResponse<UserSubscriptionSummaryDto>> {
    const data = await this.billingService.cancelUpgradeRequest(user, id);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('family')
  async getFamilyOverview(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.getFamilyOverview(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('family/invites')
  async sendFamilyInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AddFamilyMemberDto,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.sendFamilyInvite(user, dto.identifier);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('family/invites/:inviteId/accept')
  async acceptFamilyInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('inviteId', new ParseUUIDPipe()) inviteId: string,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.acceptFamilyInvite(user, inviteId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('family/invites/:inviteId/decline')
  async declineFamilyInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('inviteId', new ParseUUIDPipe()) inviteId: string,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.declineFamilyInvite(user, inviteId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Delete('family/invites/:inviteId')
  async cancelFamilyInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('inviteId', new ParseUUIDPipe()) inviteId: string,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.cancelFamilyInvite(user, inviteId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('family/leave')
  async leaveFamily(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.leaveFamily(user);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @UseGuards(JwtAuthGuard)
  @Delete('family/members/:memberId')
  async removeFamilyMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('memberId', new ParseUUIDPipe()) memberId: string,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.removeFamilyMember(user, memberId);
    return {
      success: true,
      data,
      timestamp: new Date().toISOString(),
    };
  }
}
