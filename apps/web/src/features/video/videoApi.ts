import type {
  VideoFolderOptionDto,
  VideoItemDto,
  VideoStreamTokenResponse,
  VideoWatchProgressRequest,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

export interface ListVideosParams {
  readonly folderId?: string | null;
  readonly search?: string;
  readonly continueOnly?: boolean;
}

export interface ScanVideosResponse {
  readonly queued: number;
  readonly scanned?: number;
}

const posterCache = new Map<string, string | null>();
const inFlightPosters = new Map<string, Promise<string | null>>();

export async function listVideos(
  params: ListVideosParams = {},
): Promise<VideoItemDto[]> {
  const query = new URLSearchParams();
  if (params.folderId) {
    query.set('folderId', params.folderId);
  }
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    query.set('search', trimmedSearch);
  }
  if (params.continueOnly) {
    query.set('continueOnly', 'true');
  }
  const qs = query.toString();
  const path = qs.length > 0 ? `/video?${qs}` : '/video';
  return apiRequest<VideoItemDto[]>(path, { method: 'GET' });
}

export async function listVideoFolders(): Promise<VideoFolderOptionDto[]> {
  return apiRequest<VideoFolderOptionDto[]>('/video/folders', {
    method: 'GET',
  });
}

export async function listVideoHistory(): Promise<VideoItemDto[]> {
  return apiRequest<VideoItemDto[]>('/video/history', { method: 'GET' });
}

export async function createVideoStreamToken(
  fileId: string,
): Promise<VideoStreamTokenResponse> {
  return apiRequest<VideoStreamTokenResponse>(
    `/video/${encodeURIComponent(fileId)}/stream-token`,
    { method: 'POST' },
  );
}

export async function saveVideoProgress(
  fileId: string,
  payload: VideoWatchProgressRequest,
): Promise<void> {
  await apiRequest<unknown>(`/video/${encodeURIComponent(fileId)}/progress`, {
    method: 'PUT',
    body: payload,
  });
}

export async function scanVideos(): Promise<ScanVideosResponse> {
  return apiRequest<ScanVideosResponse>('/video/scan', { method: 'POST' });
}

async function fetchAuthBlob(url: string): Promise<Response> {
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

  return response;
}

export async function fetchVideoPosterUrl(
  fileId: string,
): Promise<string | null> {
  if (posterCache.has(fileId)) {
    return posterCache.get(fileId) ?? null;
  }

  const pending = inFlightPosters.get(fileId);
  if (pending) {
    return pending;
  }

  const url = `${API_BASE_PREFIX}/video/${encodeURIComponent(fileId)}/poster`;
  const request = fetchAuthBlob(url)
    .then(async (response) => {
      if (response.status === 404 || !response.ok) {
        posterCache.set(fileId, null);
        return null;
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      posterCache.set(fileId, objectUrl);
      return objectUrl;
    })
    .catch(() => null)
    .finally(() => {
      inFlightPosters.delete(fileId);
    });

  inFlightPosters.set(fileId, request);
  return request;
}

export async function fetchSubtitleVttUrl(
  fileId: string,
  subFileId: string,
): Promise<string> {
  const url = `${API_BASE_PREFIX}/video/${encodeURIComponent(fileId)}/subtitles/${encodeURIComponent(subFileId)}`;
  const response = await fetchAuthBlob(url);
  if (!response.ok) {
    throw new ApiError({
      status: response.status,
      code: `HTTP_${response.status}`,
      messageKey: 'common.errorGeneric',
    });
  }
  const text = await response.text();
  const vttBlob = new Blob([text], { type: 'text/vtt;charset=utf-8' });
  return URL.createObjectURL(vttBlob);
}
