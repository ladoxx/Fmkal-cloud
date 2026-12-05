import type {
  AddFamilyMemberRequest,
  FamilyPlanOverviewDto,
  SelectSubscriptionPlanRequest,
  SubscriptionPlan,
  SubscriptionPlanSpec,
  UserSubscriptionSummaryDto,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

export async function listBillingPlans(): Promise<SubscriptionPlanSpec[]> {
  return apiRequest<SubscriptionPlanSpec[]>('/billing/plans', {
    method: 'GET',
    skipAuthRefresh: true,
  });
}

export async function getMySubscription(): Promise<UserSubscriptionSummaryDto> {
  return apiRequest<UserSubscriptionSummaryDto>('/billing/me', {
    method: 'GET',
  });
}

export async function selectSubscriptionPlan(
  plan: SubscriptionPlan,
): Promise<UserSubscriptionSummaryDto> {
  const payload: SelectSubscriptionPlanRequest = { plan };
  return apiRequest<UserSubscriptionSummaryDto>('/billing/select-plan', {
    method: 'POST',
    body: payload,
  });
}

export async function getFamilyOverview(): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>('/billing/family', {
    method: 'GET',
  });
}

export async function addFamilyMember(
  identifier: string,
): Promise<FamilyPlanOverviewDto> {
  const payload: AddFamilyMemberRequest = { identifier };
  return apiRequest<FamilyPlanOverviewDto>('/billing/family/members', {
    method: 'POST',
    body: payload,
  });
}

export async function removeFamilyMember(
  memberId: string,
): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>(
    `/billing/family/members/${encodeURIComponent(memberId)}`,
    {
      method: 'DELETE',
    },
  );
}
