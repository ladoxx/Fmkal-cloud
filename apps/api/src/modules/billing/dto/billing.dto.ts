import { IsEnum, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import {
  SubscriptionPlan,
  type AddFamilyMemberRequest,
  type SelectSubscriptionPlanRequest,
} from '@fmkal/shared';

export class SelectSubscriptionPlanDto implements SelectSubscriptionPlanRequest {
  @IsEnum(SubscriptionPlan)
  plan!: SubscriptionPlan;
}

export class AddFamilyMemberDto implements AddFamilyMemberRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  identifier!: string;
}
