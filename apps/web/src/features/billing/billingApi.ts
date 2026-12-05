import type {
  AddFamilyMemberRequest,
  CreatePlanUpgradeRequest,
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

export async function createPlanUpgradeRequest(
  requestedPlan: SubscriptionPlan,
  note?: string,
): Promise<UserSubscriptionSummaryDto> {
  const payload: CreatePlanUpgradeRequest = {
    requestedPlan,
    ...(note?.trim() ? { note: note.trim() } : {}),
  };
  return apiRequest<UserSubscriptionSummaryDto>('/billing/upgrade-requests', {
    method: 'POST',
    body: payload,
  });
}

export async function cancelPlanUpgradeRequest(
  requestId: string,
): Promise<UserSubscriptionSummaryDto> {
  return apiRequest<UserSubscriptionSummaryDto>(
    `/billing/upgrade-requests/${encodeURIComponent(requestId)}`,
    { method: 'DELETE' },
  );
}

export async function getFamilyOverview(): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>('/billing/family', {
    method: 'GET',
  });
}

export async function sendFamilyInvite(
  identifier: string,
): Promise<FamilyPlanOverviewDto> {
  const payload: AddFamilyMemberRequest = { identifier };
  return apiRequest<FamilyPlanOverviewDto>('/billing/family/invites', {
    method: 'POST',
    body: payload,
  });
}

export async function acceptFamilyInvite(
  inviteId: string,
): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>(
    `/billing/family/invites/${encodeURIComponent(inviteId)}/accept`,
    { method: 'POST' },
  );
}

export async function declineFamilyInvite(
  inviteId: string,
): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>(
    `/billing/family/invites/${encodeURIComponent(inviteId)}/decline`,
    { method: 'POST' },
  );
}

export async function cancelFamilyInvite(
  inviteId: string,
): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>(
    `/billing/family/invites/${encodeURIComponent(inviteId)}`,
    { method: 'DELETE' },
  );
}

export async function leaveFamily(): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>('/billing/family/leave', {
    method: 'POST',
  });
}

export async function removeFamilyMember(
  memberId: string,
): Promise<FamilyPlanOverviewDto> {
  return apiRequest<FamilyPlanOverviewDto>(
    `/billing/family/members/${encodeURIComponent(memberId)}`,
    { method: 'DELETE' },
  );
}
