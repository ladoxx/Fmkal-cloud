import type {
  AddDeviceRootRequest,
  ApiResponse,
  CreatePairingCodeResponse,
  DeviceBrowseResponse,
  DeviceFileEntryDto,
  DeviceMkdirRequest,
  DeviceMoveRequest,
  StorageDeviceDto,
  UpdateDeviceRequest,
  UpdateDeviceRootRequest,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

export interface DeleteDeviceResponse {
  readonly deleted: boolean;
  readonly deviceId: string;
}

export interface DeleteDeviceItemResponse {
  readonly deleted: boolean;
  readonly path: string;
}

export function listDevices(): Promise<StorageDeviceDto[]> {
  return apiRequest<StorageDeviceDto[]>('/devices');
}

export function createPairingCode(): Promise<CreatePairingCodeResponse> {
  return apiRequest<CreatePairingCodeResponse>('/devices/pairing-code', {
    method: 'POST',
  });
}

export function updateDevice(
  id: string,
  body: UpdateDeviceRequest,
): Promise<StorageDeviceDto> {
  return apiRequest<StorageDeviceDto>(`/devices/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body,
  });
}

export function revokeDevice(id: string): Promise<StorageDeviceDto> {
  return apiRequest<StorageDeviceDto>(
    `/devices/${encodeURIComponent(id)}/revoke`,
    {
      method: 'POST',
    },
  );
}

export function deleteDevice(id: string): Promise<DeleteDeviceResponse> {
  return apiRequest<DeleteDeviceResponse>(
    `/devices/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

export function addDeviceRoot(
  deviceId: string,
  body: AddDeviceRootRequest,
): Promise<StorageDeviceDto> {
  return apiRequest<StorageDeviceDto>(
    `/devices/${encodeURIComponent(deviceId)}/roots`,
    {
      method: 'POST',
      body,
    },
  );
}

export function updateDeviceRoot(
  deviceId: string,
  rootId: string,
  body: UpdateDeviceRootRequest,
): Promise<StorageDeviceDto> {
  return apiRequest<StorageDeviceDto>(
    `/devices/${encodeURIComponent(deviceId)}/roots/${encodeURIComponent(rootId)}`,
    {
      method: 'PATCH',
      body,
    },
  );
}

export function deleteDeviceRoot(
  deviceId: string,
  rootId: string,
): Promise<StorageDeviceDto> {
  return apiRequest<StorageDeviceDto>(
    `/devices/${encodeURIComponent(deviceId)}/roots/${encodeURIComponent(rootId)}`,
    {
      method: 'DELETE',
    },
  );
}

function buildRootBasePath(deviceId: string, rootId: string): string {
  return `/devices/${encodeURIComponent(deviceId)}/roots/${encodeURIComponent(rootId)}`;
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const payload = (await response.json()) as ApiResponse<unknown>;
      if (payload?.error) {
        return new ApiError({
          status: response.status,
          code: payload.error.code ?? `HTTP_${response.status}`,
          messageKey: payload.error.messageKey ?? 'common.errorGeneric',
          details: payload.error.details,
        });
      }
    } catch {
      // Fallback to generic HTTP error below
    }
  }

  return new ApiError({
    status: response.status,
    code: `HTTP_${response.status}`,
    messageKey:
      response.status === 401
        ? 'errors.unauthorized'
        : response.status === 403
          ? 'errors.forbidden'
          : 'common.errorGeneric',
  });
}

export function browseDeviceRoot(
  deviceId: string,
  rootId: string,
  path?: string,
): Promise<DeviceBrowseResponse> {
  const base = `${buildRootBasePath(deviceId, rootId)}/browse`;
  const normalized = path?.trim() ?? '';
  const query = normalized ? `?path=${encodeURIComponent(normalized)}` : '';
  return apiRequest<DeviceBrowseResponse>(`${base}${query}`);
}

export function mkdirInDeviceRoot(
  deviceId: string,
  rootId: string,
  path: string,
): Promise<DeviceFileEntryDto> {
  const body: DeviceMkdirRequest = { path };
  return apiRequest<DeviceFileEntryDto>(
    `${buildRootBasePath(deviceId, rootId)}/mkdir`,
    {
      method: 'POST',
      body,
    },
  );
}

export interface MoveDeviceItemResponse {
  readonly moved: boolean;
  readonly fromPath: string;
  readonly toPath: string;
}

export function moveInDeviceRoot(
  deviceId: string,
  rootId: string,
  fromPath: string,
  toPath: string,
): Promise<MoveDeviceItemResponse> {
  const body: DeviceMoveRequest = { fromPath, toPath };
  return apiRequest<MoveDeviceItemResponse>(
    `${buildRootBasePath(deviceId, rootId)}/move`,
    {
      method: 'POST',
      body,
    },
  );
}

export function deleteFromDeviceRoot(
  deviceId: string,
  rootId: string,
  path: string,
): Promise<DeleteDeviceItemResponse> {
  return apiRequest<DeleteDeviceItemResponse>(
    `${buildRootBasePath(deviceId, rootId)}/item?path=${encodeURIComponent(path)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function downloadFromDeviceRoot(
  deviceId: string,
  rootId: string,
  path: string,
  fileName: string,
): Promise<void> {
  const url = `${API_BASE_PREFIX}${buildRootBasePath(deviceId, rootId)}/download?path=${encodeURIComponent(path)}`;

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
      try {
        response = await doFetch(refreshed.accessToken);
      } catch {
        throw new ApiError({
          status: 0,
          code: 'NETWORK_ERROR',
          messageKey: 'common.errorGeneric',
        });
      }
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const blob = await response.blob();
  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 15_000);
}

export async function uploadToDeviceRoot(
  deviceId: string,
  rootId: string,
  folderPath: string,
  file: File,
): Promise<DeviceFileEntryDto> {
  const normalized = folderPath.trim();
  const query = normalized ? `?path=${encodeURIComponent(normalized)}` : '';
  const url = `${API_BASE_PREFIX}${buildRootBasePath(deviceId, rootId)}/upload${query}`;

  const doFetch = async (token: string | null): Promise<Response> => {
    const formData = new FormData();
    formData.append('file', file);
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: formData,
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
      try {
        response = await doFetch(refreshed.accessToken);
      } catch {
        throw new ApiError({
          status: 0,
          code: 'NETWORK_ERROR',
          messageKey: 'common.errorGeneric',
        });
      }
    }
  }

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  let payload: ApiResponse<DeviceFileEntryDto> | null = null;
  try {
    payload = (await response.json()) as ApiResponse<DeviceFileEntryDto>;
  } catch {
    payload = null;
  }

  if (!payload || !payload.success || !payload.data) {
    throw new ApiError({
      status: response.status,
      code: payload?.error?.code ?? `HTTP_${response.status}`,
      messageKey: payload?.error?.messageKey ?? 'common.errorGeneric',
      details: payload?.error?.details,
    });
  }

  return payload.data;
}
