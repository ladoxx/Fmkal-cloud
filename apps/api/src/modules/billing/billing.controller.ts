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
import { AddFamilyMemberDto, SelectSubscriptionPlanDto } from './dto/billing.dto';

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
  @Post('family/members')
  async addFamilyMember(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AddFamilyMemberDto,
  ): Promise<ApiResponse<FamilyPlanOverviewDto>> {
    const data = await this.billingService.addFamilyMember(user, dto.identifier);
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
