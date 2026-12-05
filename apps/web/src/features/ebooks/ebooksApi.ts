import type {
  EbookCategory,
  EbookItemDto,
  EbookProgressRequest,
  ImportOpenLibraryBookRequest,
  OpenLibrarySearchResponse,
  UpdateEbookCategoryRequest,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

export interface EbookBlobResult {
  readonly blob: Blob;
  readonly blobUrl: string;
  readonly contentType: string;
}

export interface ListEbooksParams {
  readonly search?: string;
  readonly category?: EbookCategory | 'all';
  readonly language?: string;
}

export async function listEbooks(
  params: ListEbooksParams = {},
): Promise<EbookItemDto[]> {
  const query = new URLSearchParams();
  const trimmed = params.search?.trim();
  if (trimmed) {
    query.set('search', trimmed);
  }
  if (params.category && params.category !== 'all') {
    query.set('category', params.category);
  }
  if (params.language && params.language !== 'all') {
    query.set('language', params.language);
  }
  const qs = query.toString();
  return apiRequest<EbookItemDto[]>(qs ? `/ebooks?${qs}` : '/ebooks', {
    method: 'GET',
  });
}

export async function updateEbookCategory(
  fileId: string,
  payload: UpdateEbookCategoryRequest,
): Promise<EbookItemDto> {
  return apiRequest<EbookItemDto>(
    `/ebooks/${encodeURIComponent(fileId)}/category`,
    {
      method: 'PUT',
      body: payload,
    },
  );
}

export interface SearchOpenLibraryParams {
  readonly q?: string;
  readonly lang?: string;
  readonly topic?: string;
  readonly page?: number;
}

export async function searchOpenLibrary(
  params: SearchOpenLibraryParams = {},
): Promise<OpenLibrarySearchResponse> {
  const query = new URLSearchParams();
  if (params.q?.trim()) {
    query.set('q', params.q.trim());
  }
  if (params.lang && params.lang !== 'all') {
    query.set('lang', params.lang);
  }
  if (params.topic && params.topic !== 'all') {
    query.set('topic', params.topic);
  }
  if (params.page && params.page > 1) {
    query.set('page', String(params.page));
  }
  const qs = query.toString();
  return apiRequest<OpenLibrarySearchResponse>(
    qs ? `/ebooks/open-library?${qs}` : '/ebooks/open-library',
    { method: 'GET' },
  );
}

export async function importOpenLibraryBook(
  payload: ImportOpenLibraryBookRequest,
): Promise<EbookItemDto> {
  return apiRequest<EbookItemDto>('/ebooks/open-library/import', {
    method: 'POST',
    body: payload,
  });
}

export async function saveEbookProgress(
  fileId: string,
  payload: EbookProgressRequest,
): Promise<EbookItemDto> {
  return apiRequest<EbookItemDto>(
    `/ebooks/${encodeURIComponent(fileId)}/progress`,
    {
      method: 'PUT',
      body: payload,
    },
  );
}

export async function fetchEbookBlobUrl(
  fileId: string,
): Promise<EbookBlobResult> {
  const url = `${API_BASE_PREFIX}/ebooks/${encodeURIComponent(fileId)}/content`;

  const doFetch = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers,
    });
  };

  let response: Response;
  try {
    response = await doFetch(getAccessToken());
  } catch {
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      messageKey: 'common.errorGeneric',
    });
  }

  if (response.status === 401) {
    const refreshed = await refreshAccessToken();
    if (refreshed?.accessToken) {
      response = await doFetch(refreshed.accessToken);
    }
  }

  if (!response.ok) {
    throw new ApiError({
      status: response.status,
      code: `HTTP_${response.status}`,
      messageKey: 'common.errorGeneric',
    });
  }

  const blob = await response.blob();
  const contentType =
    response.headers.get('content-type') ??
    blob.type ??
    'application/octet-stream';
  const blobUrl = URL.createObjectURL(blob);

  return {
    blob,
    blobUrl,
    contentType,
  };
}
