import * as FileSystem from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import type {
  ApiResponse,
  AuthUserProfile,
  DashboardSummaryResponse,
  DirectoryListingResponse,
  FileItemDto,
  LoginRequest,
  LoginResponse,
  PasswordEntryDto,
  VaultFileItemDto,
  VaultStatusResponse,
  VaultUnlockResponse,
  Verify2faRequest,
  VideoStreamTokenResponse,
} from '@fmkal/shared';

export const DEFAULT_SERVER_URL = 'https://cloud.fmkal.com';

const KEY_SERVER_URL = 'fmkal_server_url';
const KEY_ACCESS_TOKEN = 'fmkal_access_token';

export class MobileApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly messageKey: string;

  constructor(
    message: string,
    statusCode: number,
    code = 'API_ERROR',
    messageKey = 'common.errorGeneric',
  ) {
    super(message);
    this.name = 'MobileApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.messageKey = messageKey;
  }
}

export function normalizeServerUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return DEFAULT_SERVER_URL;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

export async function getServerUrl(): Promise<string> {
  const stored = await SecureStore.getItemAsync(KEY_SERVER_URL);
  return stored ? normalizeServerUrl(stored) : DEFAULT_SERVER_URL;
}

export async function setServerUrl(url: string): Promise<string> {
  const normalized = normalizeServerUrl(url);
  await SecureStore.setItemAsync(KEY_SERVER_URL, normalized);
  return normalized;
}

export async function getAccessToken(): Promise<string | null> {
  return SecureStore.getItemAsync(KEY_ACCESS_TOKEN);
}

export async function setAccessToken(token: string): Promise<void> {
  await SecureStore.setItemAsync(KEY_ACCESS_TOKEN, token);
}

export async function clearSession(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY_ACCESS_TOKEN);
}

export function resolveApiUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const cleanBase = normalizeServerUrl(baseUrl);
  const cleanPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${cleanBase}${cleanPath}`;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  authenticated?: boolean;
  serverUrlOverride?: string;
}

async function apiRequest<T>(
  endpoint: string,
  options: RequestOptions = {},
): Promise<T> {
  const {
    method = 'GET',
    body,
    headers = {},
    authenticated = true,
    serverUrlOverride,
  } = options;

  const baseUrl = serverUrlOverride
    ? normalizeServerUrl(serverUrlOverride)
    : await getServerUrl();

  const requestHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...headers,
  };

  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
  }

  if (authenticated) {
    const token = await getAccessToken();
    if (token) {
      requestHeaders.Authorization = `Bearer ${token}`;
    }
  }

  const url = `${baseUrl}/api/v1${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  let parsed: ApiResponse<T> | null = null;
  try {
    parsed = (await response.json()) as ApiResponse<T>;
  } catch {
    parsed = null;
  }

  if (!response.ok || !parsed || !parsed.success || parsed.data === undefined) {
    const errorCode = parsed?.error?.code ?? `HTTP_${response.status}`;
    const errorKey = parsed?.error?.messageKey ?? 'common.errorGeneric';
    throw new MobileApiError(
      `API request failed (${response.status}): ${errorCode}`,
      response.status,
      errorCode,
      errorKey,
    );
  }

  return parsed.data;
}

export async function login(
  payload: LoginRequest,
  serverUrl?: string,
): Promise<LoginResponse> {
  const targetUrl = serverUrl ? await setServerUrl(serverUrl) : await getServerUrl();
  const data = await apiRequest<LoginResponse>('/auth/login', {
    method: 'POST',
    body: payload,
    authenticated: false,
    serverUrlOverride: targetUrl,
  });

  if (data.accessToken) {
    await setAccessToken(data.accessToken);
  }
  return data;
}

export async function verify2fa(
  payload: Verify2faRequest,
): Promise<LoginResponse> {
  const data = await apiRequest<LoginResponse>('/auth/verify-2fa', {
    method: 'POST',
    body: payload,
    authenticated: false,
  });

  if (data.accessToken) {
    await setAccessToken(data.accessToken);
  }
  return data;
}

export async function getMe(): Promise<AuthUserProfile> {
  return apiRequest<AuthUserProfile>('/auth/me');
}

export async function logout(): Promise<void> {
  try {
    await apiRequest<{ loggedOut: boolean }>('/auth/logout', {
      method: 'POST',
    });
  } finally {
    await clearSession();
  }
}

export async function getDashboardSummary(): Promise<DashboardSummaryResponse> {
  return apiRequest<DashboardSummaryResponse>('/dashboard/summary');
}

export async function listDirectory(
  folderId?: string | null,
): Promise<DirectoryListingResponse> {
  const query = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
  return apiRequest<DirectoryListingResponse>(`/files${query}`);
}

export interface UploadPhotoAssetParams {
  uri: string;
  fileName: string;
  mimeType: string;
  folderId?: string | null;
}

export async function uploadPhotoAsset(
  params: UploadPhotoAssetParams,
): Promise<FileItemDto[]> {
  const baseUrl = await getServerUrl();
  const token = await getAccessToken();

  if (!token) {
    throw new MobileApiError('Missing access token', 401, 'UNAUTHORIZED');
  }

  const uploadUrl = `${baseUrl}/api/v1/files/upload`;
  const parameters: Record<string, string> = {};
  if (params.folderId) {
    parameters.folderId = params.folderId;
  }

  const result = await FileSystem.uploadAsync(uploadUrl, params.uri, {
    httpMethod: 'POST',
    uploadType: FileSystem.FileSystemUploadType.MULTIPART,
    fieldName: 'files',
    mimeType: params.mimeType,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    parameters,
  });

  let parsed: ApiResponse<FileItemDto[]> | null = null;
  try {
    parsed = JSON.parse(result.body) as ApiResponse<FileItemDto[]>;
  } catch {
    parsed = null;
  }

  if (result.status < 200 || result.status >= 300 || !parsed?.success || !parsed.data) {
    throw new MobileApiError(
      `Photo upload failed (${result.status})`,
      result.status,
      parsed?.error?.code ?? 'UPLOAD_FAILED',
      parsed?.error?.messageKey ?? 'common.errorGeneric',
    );
  }

  return parsed.data;
}

export async function getVaultStatus(): Promise<VaultStatusResponse> {
  return apiRequest<VaultStatusResponse>('/vault/status');
}

export async function unlockVault(pin: string): Promise<VaultUnlockResponse> {
  return apiRequest<VaultUnlockResponse>('/vault/unlock', {
    method: 'POST',
    body: { pin },
  });
}

export async function listVaultFiles(
  vaultToken: string,
): Promise<VaultFileItemDto[]> {
  return apiRequest<VaultFileItemDto[]>('/vault/files', {
    headers: {
      'x-vault-token': vaultToken,
    },
  });
}

export async function listPasswordEntries(
  vaultToken: string,
): Promise<PasswordEntryDto[]> {
  return apiRequest<PasswordEntryDto[]>('/vault/passwords', {
    headers: {
      'x-vault-token': vaultToken,
    },
  });
}

export function formatBytes(bytesInput: string | number): string {
  const bytes = typeof bytesInput === 'string' ? Number(bytesInput) : bytesInput;
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** exponent;
  return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}
