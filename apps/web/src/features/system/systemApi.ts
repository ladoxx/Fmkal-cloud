import type {
  BackupJobLogDto,
  CleanupRunResponse,
  RetentionPolicyDto,
  SendTestEmailRequest,
  SystemMetricsDto,
  UpdateRetentionPolicyRequest,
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

export async function getSystemMetrics(): Promise<SystemMetricsDto> {
  return apiRequest<SystemMetricsDto>('/system/metrics', { method: 'GET' });
}

export async function listBackups(): Promise<BackupJobLogDto[]> {
  return apiRequest<BackupJobLogDto[]>('/system/backups', { method: 'GET' });
}

export async function runBackupNow(
  masterApprovalPin?: string,
): Promise<BackupJobLogDto> {
  return apiRequest<BackupJobLogDto>('/system/backups/run', {
    method: 'POST',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function getRetentionPolicy(): Promise<RetentionPolicyDto> {
  return apiRequest<RetentionPolicyDto>('/system/retention', { method: 'GET' });
}

export async function updateRetentionPolicy(
  payload: UpdateRetentionPolicyRequest,
  masterApprovalPin?: string,
): Promise<RetentionPolicyDto> {
  return apiRequest<RetentionPolicyDto>('/system/retention', {
    method: 'PUT',
    body: payload,
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function runCleanupNow(
  masterApprovalPin?: string,
): Promise<CleanupRunResponse> {
  return apiRequest<CleanupRunResponse>('/system/cleanup/run', {
    method: 'POST',
    headers: approvalHeaders(masterApprovalPin),
  });
}

export async function sendTestEmail(toEmail: string): Promise<{ sent: boolean }> {
  const payload: SendTestEmailRequest = { toEmail: toEmail.trim() };
  return apiRequest<{ sent: boolean }>('/system/smtp/test', {
    method: 'POST',
    body: payload,
  });
}
