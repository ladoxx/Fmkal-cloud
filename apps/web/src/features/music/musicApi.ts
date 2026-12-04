import type {
  CreateMusicPlaylistRequest,
  MusicPlaylistDto,
  MusicStreamTokenResponse,
  MusicTrackDto,
  UpdateMusicPlaylistRequest,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

export interface ListMusicTracksParams {
  readonly search?: string;
  readonly artist?: string;
  readonly album?: string;
  readonly playlistId?: string | null;
}

export interface ScanMusicResponse {
  readonly processed: number;
}

const coverCache = new Map<string, string | null>();
const inFlightCovers = new Map<string, Promise<string | null>>();

export async function listMusicTracks(
  params: ListMusicTracksParams = {},
): Promise<MusicTrackDto[]> {
  const query = new URLSearchParams();
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    query.set('search', trimmedSearch);
  }
  const trimmedArtist = params.artist?.trim();
  if (trimmedArtist) {
    query.set('artist', trimmedArtist);
  }
  const trimmedAlbum = params.album?.trim();
  if (trimmedAlbum) {
    query.set('album', trimmedAlbum);
  }
  if (params.playlistId) {
    query.set('playlistId', params.playlistId);
  }
  const qs = query.toString();
  const path = qs.length > 0 ? `/music/tracks?${qs}` : '/music/tracks';
  return apiRequest<MusicTrackDto[]>(path, { method: 'GET' });
}

export async function listMusicHistory(): Promise<MusicTrackDto[]> {
  return apiRequest<MusicTrackDto[]>('/music/history', { method: 'GET' });
}

export async function scanMusicLibrary(): Promise<ScanMusicResponse> {
  return apiRequest<ScanMusicResponse>('/music/scan', { method: 'POST' });
}

export async function createMusicStreamToken(
  fileId: string,
): Promise<MusicStreamTokenResponse> {
  return apiRequest<MusicStreamTokenResponse>(
    `/music/tracks/${encodeURIComponent(fileId)}/stream-token`,
    { method: 'POST' },
  );
}

export async function fetchMusicCoverUrl(
  fileId: string,
): Promise<string | null> {
  if (coverCache.has(fileId)) {
    return coverCache.get(fileId) ?? null;
  }

  const pending = inFlightCovers.get(fileId);
  if (pending) {
    return pending;
  }

  const url = `${API_BASE_PREFIX}/music/tracks/${encodeURIComponent(fileId)}/cover`;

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

  const request = (async (): Promise<string | null> => {
    try {
      let response = await doFetch(getAccessToken());
      if (response.status === 401) {
        const refreshed = await refreshAccessToken();
        if (refreshed?.accessToken) {
          response = await doFetch(refreshed.accessToken);
        }
      }
      if (response.status === 404 || !response.ok) {
        coverCache.set(fileId, null);
        return null;
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      coverCache.set(fileId, objectUrl);
      return objectUrl;
    } catch {
      return null;
    }
  })().finally(() => {
    inFlightCovers.delete(fileId);
  });

  inFlightCovers.set(fileId, request);
  return request;
}

export async function listMusicPlaylists(): Promise<MusicPlaylistDto[]> {
  return apiRequest<MusicPlaylistDto[]>('/music/playlists', { method: 'GET' });
}

export async function createMusicPlaylist(
  payload: CreateMusicPlaylistRequest,
): Promise<MusicPlaylistDto> {
  return apiRequest<MusicPlaylistDto>('/music/playlists', {
    method: 'POST',
    body: payload,
  });
}

export async function updateMusicPlaylist(
  id: string,
  payload: UpdateMusicPlaylistRequest,
): Promise<MusicPlaylistDto> {
  return apiRequest<MusicPlaylistDto>(
    `/music/playlists/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export async function deleteMusicPlaylist(id: string): Promise<void> {
  await apiRequest<unknown>(`/music/playlists/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function addTracksToPlaylist(
  id: string,
  fileIds: readonly string[],
): Promise<MusicPlaylistDto> {
  return apiRequest<MusicPlaylistDto>(
    `/music/playlists/${encodeURIComponent(id)}/items`,
    {
      method: 'POST',
      body: { fileIds: [...fileIds] },
    },
  );
}

export async function removeTrackFromPlaylist(
  id: string,
  fileId: string,
): Promise<MusicPlaylistDto> {
  return apiRequest<MusicPlaylistDto>(
    `/music/playlists/${encodeURIComponent(id)}/items/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
  );
}

export function isMusicApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}
