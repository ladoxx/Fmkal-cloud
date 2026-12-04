import type {
  CreateSmartFolderRuleRequest,
  DocumentItemDto,
  OfficeEditorConfigResponse,
  PdfSignRequest,
  RunSmartRulesResponse,
  SmartFolderRuleDto,
  UpdateSmartFolderRuleRequest,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

export type DocumentFilterType = 'all' | 'pdf' | 'office' | 'text';

export interface ListDocumentsParams {
  readonly search?: string;
  readonly tag?: string;
  readonly type?: DocumentFilterType;
}

export async function listDocuments(
  params: ListDocumentsParams = {},
): Promise<DocumentItemDto[]> {
  const query = new URLSearchParams();
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    query.set('search', trimmedSearch);
  }
  const trimmedTag = params.tag?.trim();
  if (trimmedTag) {
    query.set('tag', trimmedTag);
  }
  if (params.type && params.type !== 'all') {
    query.set('type', params.type);
  }
  const qs = query.toString();
  const path = qs.length > 0 ? `/documents?${qs}` : '/documents';
  return apiRequest<DocumentItemDto[]>(path, { method: 'GET' });
}

export async function updateDocumentTags(
  fileId: string,
  tags: readonly string[],
): Promise<DocumentItemDto> {
  return apiRequest<DocumentItemDto>(
    `/documents/${encodeURIComponent(fileId)}/tags`,
    {
      method: 'PATCH',
      body: { tags: [...tags] },
    },
  );
}

export async function signPdfDocument(
  fileId: string,
  payload: PdfSignRequest,
): Promise<DocumentItemDto> {
  return apiRequest<DocumentItemDto>(
    `/documents/${encodeURIComponent(fileId)}/sign-pdf`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export async function getOfficeEditorConfig(
  fileId: string,
): Promise<OfficeEditorConfigResponse> {
  return apiRequest<OfficeEditorConfigResponse>(
    `/documents/${encodeURIComponent(fileId)}/office-config`,
    { method: 'GET' },
  );
}

export async function listSmartRules(): Promise<SmartFolderRuleDto[]> {
  return apiRequest<SmartFolderRuleDto[]>('/documents/rules', {
    method: 'GET',
  });
}

export async function createSmartRule(
  payload: CreateSmartFolderRuleRequest,
): Promise<SmartFolderRuleDto> {
  return apiRequest<SmartFolderRuleDto>('/documents/rules', {
    method: 'POST',
    body: payload,
  });
}

export async function updateSmartRule(
  id: string,
  payload: UpdateSmartFolderRuleRequest,
): Promise<SmartFolderRuleDto> {
  return apiRequest<SmartFolderRuleDto>(
    `/documents/rules/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export async function deleteSmartRule(id: string): Promise<void> {
  await apiRequest<unknown>(`/documents/rules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function runSmartRules(): Promise<RunSmartRulesResponse> {
  return apiRequest<RunSmartRulesResponse>('/documents/rules/run', {
    method: 'POST',
  });
}
