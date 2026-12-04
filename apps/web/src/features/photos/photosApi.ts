import type {
  AlbumItemsRequest,
  CreatePhotoAlbumRequest,
  MediaQueueStatsDto,
  PhotoAlbumDto,
  PhotoItemDto,
  PhotoMapPointDto,
  UpdatePhotoAlbumRequest,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

export type PhotoThumbnailSize = 'sm' | 'md';

export interface ListPhotosParams {
  readonly search?: string;
  readonly albumId?: string | null;
  readonly favoritesOnly?: boolean;
}

export interface ScanLibraryResponse {
  readonly queued: number;
  readonly scanned?: number;
}

const thumbnailUrlCache = new Map<string, string>();
const inFlightThumbnails = new Map<string, Promise<string>>();

export function revokeCachedThumbnails(): void {
  thumbnailUrlCache.forEach((url) => {
    URL.revokeObjectURL(url);
  });
  thumbnailUrlCache.clear();
  inFlightThumbnails.clear();
}

export async function listPhotos(
  params: ListPhotosParams = {},
): Promise<PhotoItemDto[]> {
  const query = new URLSearchParams();
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    query.set('search', trimmedSearch);
  }
  if (params.albumId) {
    query.set('albumId', params.albumId);
  }
  if (params.favoritesOnly) {
    query.set('favoritesOnly', 'true');
  }
  const qs = query.toString();
  const path = qs.length > 0 ? `/photos?${qs}` : '/photos';
  return apiRequest<PhotoItemDto[]>(path, { method: 'GET' });
}

export async function scanPhotoLibrary(): Promise<ScanLibraryResponse> {
  return apiRequest<ScanLibraryResponse>('/photos/scan', { method: 'POST' });
}

export async function getPhotoMapPoints(): Promise<PhotoMapPointDto[]> {
  return apiRequest<PhotoMapPointDto[]>('/photos/map', { method: 'GET' });
}

export async function getMediaQueueStats(): Promise<MediaQueueStatsDto> {
  return apiRequest<MediaQueueStatsDto>('/photos/queue-stats', {
    method: 'GET',
  });
}

export async function listAlbums(): Promise<PhotoAlbumDto[]> {
  return apiRequest<PhotoAlbumDto[]>('/photos/albums', { method: 'GET' });
}

export async function createAlbum(
  payload: CreatePhotoAlbumRequest,
): Promise<PhotoAlbumDto> {
  return apiRequest<PhotoAlbumDto>('/photos/albums', {
    method: 'POST',
    body: payload,
  });
}

export async function updateAlbum(
  id: string,
  payload: UpdatePhotoAlbumRequest,
): Promise<PhotoAlbumDto> {
  return apiRequest<PhotoAlbumDto>(
    `/photos/albums/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export async function deleteAlbum(id: string): Promise<void> {
  await apiRequest<unknown>(`/photos/albums/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function addAlbumItems(
  id: string,
  fileIds: readonly string[],
): Promise<unknown> {
  const payload: AlbumItemsRequest = { fileIds: [...fileIds] };
  return apiRequest<unknown>(
    `/photos/albums/${encodeURIComponent(id)}/items`,
    {
      method: 'POST',
      body: payload,
    },
  );
}

export async function removeAlbumItem(
  id: string,
  fileId: string,
): Promise<void> {
  await apiRequest<unknown>(
    `/photos/albums/${encodeURIComponent(id)}/items/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function toggleShareAlbum(id: string): Promise<PhotoAlbumDto> {
  return apiRequest<PhotoAlbumDto>(
    `/photos/albums/${encodeURIComponent(id)}/share`,
    {
      method: 'POST',
    },
  );
}

async function fetchThumbnailInternal(
  fileId: string,
  size: PhotoThumbnailSize,
): Promise<string> {
  const url = `${API_BASE_PREFIX}/photos/${encodeURIComponent(fileId)}/thumbnail?size=${size}`;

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
  return URL.createObjectURL(blob);
}

export async function fetchPhotoThumbnailUrl(
  fileId: string,
  size: PhotoThumbnailSize = 'sm',
): Promise<string> {
  const cacheKey = `${fileId}:${size}`;
  const cached = thumbnailUrlCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const pending = inFlightThumbnails.get(cacheKey);
  if (pending) {
    return pending;
  }

  const request = fetchThumbnailInternal(fileId, size)
    .then((objectUrl) => {
      thumbnailUrlCache.set(cacheKey, objectUrl);
      inFlightThumbnails.delete(cacheKey);
      return objectUrl;
    })
    .catch((error: unknown) => {
      inFlightThumbnails.delete(cacheKey);
      throw error;
    });

  inFlightThumbnails.set(cacheKey, request);
  return request;
}
