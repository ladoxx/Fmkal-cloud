import type {
  AdminAuditLogItemDto,
  AdminBillingOverviewDto,
  AdminCreateStoragePoolRequest,
  AdminCreateUserRequest,
  AdminGroupDto,
  AdminResetPasswordResponse,
  AdminSessionItemDto,
  AdminSystemSettingsDto,
  AdminUpdateUserRequest,
  AdminUserItemDto,
  AdminV2OverviewDto,
  CreateGroupRequest,
  DemoStatusDto,
  EmailTemplateDto,
  EmailTemplateKey,
  ProvisionDemoRequest,
  PublicLinkDto,
  SmtpConfigDto,
  StoragePoolInfo,
  SystemAnnouncementDto,
  SystemHealthStatus,
  TestEmailTemplateRequest,
  UpdateEmailTemplateRequest,
  UpdateMasterApprovalPinRequest,
  UpdateSmtpConfigRequest,
  UpdateSystemSettingsRequest,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

function approvalHeaders(
  masterApprovalPin?: string,
): Record<string, string> | undefined {
  const trimmed = masterApprovalPin?.trim();
  if (!trimmed) {
    return undefined;
  }
  return { 'x-master-approval-pin': trimmed };
}

export async function listAdminUsers(): Promise<AdminUserItemDto[]> {
  return apiRequest<AdminUserItemDto[]>('/admin/users', { method: 'GET' });
}

export async function createAdminUser(
  payload: AdminCreateUserRequest,
  masterApprovalPin?: string,
): Promise<AdminUserItemDto> {
  return apiRequest<AdminUserItemDto>('/admin/users', {
    method: 'POST',
    body: payload,
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function updateAdminUser(
  id: string,
  payload: AdminUpdateUserRequest,
  masterApprovalPin?: string,
): Promise<AdminUserItemDto> {
  return apiRequest<AdminUserItemDto>(
    `/admin/users/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function deleteAdminUser(
  id: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(`/admin/users/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function listAdminGroups(): Promise<AdminGroupDto[]> {
  return apiRequest<AdminGroupDto[]>('/admin/groups', { method: 'GET' });
}

export async function createAdminGroup(
  payload: CreateGroupRequest,
  masterApprovalPin?: string,
): Promise<AdminGroupDto> {
  return apiRequest<AdminGroupDto>('/admin/groups', {
    method: 'POST',
    body: payload,
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function addGroupMember(
  groupId: string,
  userId: string,
  masterApprovalPin?: string,
): Promise<AdminGroupDto> {
  return apiRequest<AdminGroupDto>(
    `/admin/groups/${encodeURIComponent(groupId)}/members`,
    {
      method: 'POST',
      body: { userId },
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function removeGroupMember(
  groupId: string,
  userId: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(
    `/admin/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
    {
      method: 'DELETE',
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function deleteAdminGroup(
  groupId: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(`/admin/groups/${encodeURIComponent(groupId)}`, {
    method: 'DELETE',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function listStoragePools(): Promise<StoragePoolInfo[]> {
  return apiRequest<StoragePoolInfo[]>('/storage/pools', { method: 'GET' });
}

export async function createStoragePool(
  payload: AdminCreateStoragePoolRequest,
  masterApprovalPin?: string,
): Promise<StoragePoolInfo> {
  return apiRequest<StoragePoolInfo>('/admin/storage-pools', {
    method: 'POST',
    body: payload,
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function listAdminSessions(): Promise<AdminSessionItemDto[]> {
  return apiRequest<AdminSessionItemDto[]>('/admin/sessions', {
    method: 'GET',
  });
}

export async function revokeAdminSession(
  id: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(`/admin/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function listAdminPublicLinks(): Promise<PublicLinkDto[]> {
  return apiRequest<PublicLinkDto[]>('/admin/public-links', { method: 'GET' });
}

export async function revokeAdminPublicLink(
  id: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(`/admin/public-links/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function listAdminAuditLogs(): Promise<AdminAuditLogItemDto[]> {
  return apiRequest<AdminAuditLogItemDto[]>('/admin/audit-logs', {
    method: 'GET',
  });
}

export async function getAdminSettings(): Promise<AdminSystemSettingsDto> {
  return apiRequest<AdminSystemSettingsDto>('/admin/settings', {
    method: 'GET',
  });
}

export async function updateAdminSettings(
  payload: UpdateSystemSettingsRequest,
  masterApprovalPin?: string,
): Promise<AdminSystemSettingsDto> {
  return apiRequest<AdminSystemSettingsDto>('/admin/settings', {
    method: 'PATCH',
    body: payload,
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function updateMasterApprovalPin(
  payload: UpdateMasterApprovalPinRequest,
): Promise<void> {
  await apiRequest<unknown>('/admin/master-pin', {
    method: 'PUT',
    body: payload,
  });
}

export async function getSmtpConfig(): Promise<SmtpConfigDto> {
  return apiRequest<SmtpConfigDto>('/admin/smtp', { method: 'GET' });
}

export async function updateSmtpConfig(
  payload: UpdateSmtpConfigRequest,
): Promise<SmtpConfigDto> {
  return apiRequest<SmtpConfigDto>('/admin/smtp', {
    method: 'PUT',
    body: payload,
  });
}

export async function getEmailTemplates(): Promise<EmailTemplateDto[]> {
  return apiRequest<EmailTemplateDto[]>('/admin/email-templates', {
    method: 'GET',
  });
}

export async function updateEmailTemplate(
  key: EmailTemplateKey,
  payload: UpdateEmailTemplateRequest,
  masterApprovalPin?: string,
): Promise<EmailTemplateDto> {
  return apiRequest<EmailTemplateDto>(
    `/admin/email-templates/${encodeURIComponent(key)}`,
    {
      method: 'PUT',
      body: payload,
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function resetEmailTemplate(
  key: EmailTemplateKey,
  masterApprovalPin?: string,
): Promise<EmailTemplateDto> {
  return apiRequest<EmailTemplateDto>(
    `/admin/email-templates/${encodeURIComponent(key)}/reset`,
    {
      method: 'POST',
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function testEmailTemplate(
  key: EmailTemplateKey,
  payload: TestEmailTemplateRequest,
): Promise<{ sent: boolean; toEmail: string }> {
  return apiRequest<{ sent: boolean; toEmail: string }>(
    `/admin/email-templates/${encodeURIComponent(key)}/test`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export async function getDemoStatus(): Promise<DemoStatusDto> {
  return apiRequest<DemoStatusDto>('/admin/demo/status', { method: 'GET' });
}

export async function provisionDemo(
  payload: ProvisionDemoRequest,
  masterApprovalPin?: string,
): Promise<DemoStatusDto> {
  return apiRequest<DemoStatusDto>('/admin/demo/provision', {
    method: 'POST',
    body: payload,
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function resetDemoNow(
  masterApprovalPin?: string,
): Promise<DemoStatusDto> {
  return apiRequest<DemoStatusDto>('/admin/demo/reset', {
    method: 'POST',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function getAdminV2Overview(): Promise<AdminV2OverviewDto> {
  return apiRequest<AdminV2OverviewDto>('/admin/v2/overview', {
    method: 'GET',
  });
}

export async function revokeAdminV2Device(
  id: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(
    `/admin/v2/devices/${encodeURIComponent(id)}/revoke`,
    {
      method: 'POST',
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function deleteAdminV2Share(
  shareId: string,
  masterApprovalPin?: string,
): Promise<void> {
  await apiRequest<unknown>(
    `/admin/v2/shares/${encodeURIComponent(shareId)}`,
    {
      method: 'DELETE',
      headers: approvalHeaders(masterApprovalPin),
    },
  );
}

export async function getSystemHealth(): Promise<SystemHealthStatus> {
  return apiRequest<SystemHealthStatus>('/health', {
    method: 'GET',
    skipAuthRefresh: true,
  });
}

export async function getAdminBillingOverview(): Promise<AdminBillingOverviewDto> {
  return apiRequest<AdminBillingOverviewDto>('/admin/billing/overview', {
    method: 'GET',
  });
}

export async function approveAdminUpgradeRequest(
  requestId: string,
): Promise<{ approved: boolean; id: string }> {
  return apiRequest<{ approved: boolean; id: string }>(
    `/admin/billing/upgrade-requests/${encodeURIComponent(requestId)}/approve`,
    { method: 'POST' },
  );
}

export async function rejectAdminUpgradeRequest(
  requestId: string,
): Promise<{ rejected: boolean; id: string }> {
  return apiRequest<{ rejected: boolean; id: string }>(
    `/admin/billing/upgrade-requests/${encodeURIComponent(requestId)}/reject`,
    { method: 'POST' },
  );
}

export async function resetAdminUser2fa(
  userId: string,
): Promise<{ reset: boolean; userId: string }> {
  return apiRequest<{ reset: boolean; userId: string }>(
    `/admin/users/${encodeURIComponent(userId)}/reset-2fa`,
    { method: 'POST' },
  );
}

export async function resetAdminUserPassword(
  userId: string,
): Promise<AdminResetPasswordResponse> {
  return apiRequest<AdminResetPasswordResponse>(
    `/admin/users/${encodeURIComponent(userId)}/reset-password`,
    { method: 'POST' },
  );
}

export async function revokeAdminUserSessions(
  userId: string,
): Promise<{ revokedCount: number }> {
  return apiRequest<{ revokedCount: number }>(
    `/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
    { method: 'POST' },
  );
}

export async function revokeAllOtherAdminSessions(): Promise<{
  revokedCount: number;
}> {
  return apiRequest<{ revokedCount: number }>(
    '/admin/sessions/revoke-all-others',
    { method: 'POST' },
  );
}

export async function getSystemAnnouncement(): Promise<SystemAnnouncementDto> {
  return apiRequest<SystemAnnouncementDto>('/health/announcement', {
    method: 'GET',
    skipAuthRefresh: true,
  });
}
