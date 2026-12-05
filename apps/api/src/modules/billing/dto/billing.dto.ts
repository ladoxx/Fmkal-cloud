import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import {
  SubscriptionPlan,
  type AddFamilyMemberRequest,
  type CreatePlanUpgradeRequest,
  type SelectSubscriptionPlanRequest,
} from '@fmkal/shared';

export class SelectSubscriptionPlanDto implements SelectSubscriptionPlanRequest {
  @IsEnum(SubscriptionPlan)
  plan!: SubscriptionPlan;
}

export class CreatePlanUpgradeRequestDto implements CreatePlanUpgradeRequest {
  @IsEnum(SubscriptionPlan)
  requestedPlan!: SubscriptionPlan;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class AddFamilyMemberDto implements AddFamilyMemberRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  identifier!: string;
}
