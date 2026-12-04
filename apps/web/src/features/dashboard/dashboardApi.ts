import type {
  DashboardSummaryResponse,
  DashboardWidgetConfig,
  GlobalSearchResult,
  NotificationItemDto,
  SecurityAuditItem,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

interface SaveLayoutResponseObject {
  readonly layout: DashboardWidgetConfig[];
}

export async function getDashboardSummary(): Promise<DashboardSummaryResponse> {
  return apiRequest<DashboardSummaryResponse>('/dashboard/summary', {
    method: 'GET',
  });
}

export async function saveDashboardLayout(
  layout: readonly DashboardWidgetConfig[],
): Promise<DashboardWidgetConfig[]> {
  const result = await apiRequest<
    DashboardWidgetConfig[] | SaveLayoutResponseObject
  >('/dashboard/layout', {
    method: 'PUT',
    body: { layout },
  });

  if (Array.isArray(result)) {
    return result;
  }
  return result.layout;
}

export async function globalSearch(
  query: string,
  signal?: AbortSignal,
): Promise<GlobalSearchResult> {
  const trimmed = query.trim();
  const searchParams = new URLSearchParams();
  if (trimmed.length > 0) {
    searchParams.set('q', trimmed);
  }
  const qs = searchParams.toString();
  const path = qs.length > 0 ? `/search?${qs}` : '/search';

  return apiRequest<GlobalSearchResult>(path, {
    method: 'GET',
    signal,
  });
}

export async function getActivityFeed(
  action?: string,
): Promise<SecurityAuditItem[]> {
  const trimmed = action?.trim();
  const path =
    trimmed && trimmed.length > 0
      ? `/activity?action=${encodeURIComponent(trimmed)}`
      : '/activity';

  return apiRequest<SecurityAuditItem[]>(path, {
    method: 'GET',
  });
}

export async function getNotifications(): Promise<NotificationItemDto[]> {
  return apiRequest<NotificationItemDto[]>('/notifications', {
    method: 'GET',
  });
}
