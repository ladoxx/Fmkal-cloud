import type {
  ApiResponse,
  CreatePasswordEntryRequest,
  PasswordEntryDto,
  UpdatePasswordEntryRequest,
  VaultFileItemDto,
  VaultSetupRequest,
  VaultStatusResponse,
  VaultUnlockRequest,
  VaultUnlockResponse,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

function vaultHeaders(vaultToken: string): Record<string, string> {
  return { 'x-vault-token': vaultToken };
}

export async function getVaultStatus(): Promise<VaultStatusResponse> {
  return apiRequest<VaultStatusResponse>('/vault/status', { method: 'GET' });
}

export async function setupVault(pin: string): Promise<VaultStatusResponse> {
  const payload: VaultSetupRequest = { pin };
  return apiRequest<VaultStatusResponse>('/vault/setup', {
    method: 'POST',
    body: payload,
  });
}

export async function unlockVault(pin: string): Promise<VaultUnlockResponse> {
  const payload: VaultUnlockRequest = { pin };
  return apiRequest<VaultUnlockResponse>('/vault/unlock', {
    method: 'POST',
    body: payload,
  });
}

export async function lockVault(vaultToken: string): Promise<void> {
  await apiRequest<{ locked: boolean }>('/vault/lock', {
    method: 'POST',
    headers: vaultHeaders(vaultToken),
  }).catch(() => undefined);
}

export async function listVaultFiles(
  vaultToken: string,
): Promise<VaultFileItemDto[]> {
  return apiRequest<VaultFileItemDto[]>('/vault/files', {
    method: 'GET',
    headers: vaultHeaders(vaultToken),
  });
}

export async function uploadVaultFile(
  vaultToken: string,
  file: File,
): Promise<VaultFileItemDto[]> {
  const buildInit = (token: string | null): RequestInit => {
    const formData = new FormData();
    formData.append('files', file);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'x-vault-token': vaultToken,
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return {
      method: 'POST',
      credentials: 'include',
      headers,
      body: formData,
    };
  };

  let response: Response;
  try {
    response = await fetch(
      `${API_BASE_PREFIX}/vault/files/upload`,
      buildInit(getAccessToken()),
    );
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
      response = await fetch(
        `${API_BASE_PREFIX}/vault/files/upload`,
        buildInit(refreshed.accessToken),
      );
    }
  }

  const payload = (await response
    .json()
    .catch(() => null)) as ApiResponse<VaultFileItemDto[]> | null;
  if (!response.ok || !payload || !payload.success || !payload.data) {
    throw new ApiError({
      status: response.status,
      code: payload?.error?.code ?? `HTTP_${response.status}`,
      messageKey: payload?.error?.messageKey ?? 'common.errorGeneric',
      details: payload?.error?.details,
    });
  }

  return payload.data;
}

export async function downloadVaultFile(
  vaultToken: string,
  id: string,
): Promise<{ readonly objectUrl: string; readonly blob: Blob }> {
  const url = `${API_BASE_PREFIX}/vault/files/${encodeURIComponent(id)}/download`;

  const doFetch = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {
      'x-vault-token': vaultToken,
    };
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
  return {
    blob,
    objectUrl: URL.createObjectURL(blob),
  };
}

export async function deleteVaultFile(
  vaultToken: string,
  id: string,
): Promise<void> {
  await apiRequest<unknown>(`/vault/files/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: vaultHeaders(vaultToken),
  });
}

export async function listPasswordEntries(
  vaultToken: string,
): Promise<PasswordEntryDto[]> {
  return apiRequest<PasswordEntryDto[]>('/vault/passwords', {
    method: 'GET',
    headers: vaultHeaders(vaultToken),
  });
}

export async function createPasswordEntry(
  vaultToken: string,
  payload: CreatePasswordEntryRequest,
): Promise<PasswordEntryDto> {
  return apiRequest<PasswordEntryDto>('/vault/passwords', {
    method: 'POST',
    body: payload,
    headers: vaultHeaders(vaultToken),
  });
}

export async function updatePasswordEntry(
  vaultToken: string,
  id: string,
  payload: UpdatePasswordEntryRequest,
): Promise<PasswordEntryDto> {
  return apiRequest<PasswordEntryDto>(
    `/vault/passwords/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
      headers: vaultHeaders(vaultToken),
    },
  );
}

export async function deletePasswordEntry(
  vaultToken: string,
  id: string,
): Promise<void> {
  await apiRequest<unknown>(`/vault/passwords/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: vaultHeaders(vaultToken),
  });
}
