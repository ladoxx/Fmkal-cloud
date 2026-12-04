import type { ApiResponse, AuthUserProfile } from '@fmkal/shared';

const API_BASE_PREFIX = '/api/v1';

export interface RefreshSessionResponse {
  readonly accessToken: string;
  readonly user: AuthUserProfile;
}

export interface ApiRequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
  readonly skipAuthRefresh?: boolean;
  readonly skipAuthHeader?: boolean;
}

export interface ApiErrorParams {
  readonly status: number;
  readonly code: string;
  readonly messageKey: string;
  readonly details?: Record<string, unknown>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly messageKey: string;
  readonly details?: Record<string, unknown>;

  constructor({ status, code, messageKey, details }: ApiErrorParams) {
    super(messageKey);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.messageKey = messageKey;
    this.details = details;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

type SessionRefreshListener = (session: RefreshSessionResponse | null) => void;

let inMemoryAccessToken: string | null = null;
let pendingRefresh: Promise<RefreshSessionResponse | null> | null = null;
const sessionListeners = new Set<SessionRefreshListener>();

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string | null): void {
  inMemoryAccessToken = token;
}

export function clearAccessToken(): void {
  inMemoryAccessToken = null;
}

export function subscribeSessionRefresh(
  listener: SessionRefreshListener,
): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function notifySessionListeners(session: RefreshSessionResponse | null): void {
  sessionListeners.forEach((listener) => {
    listener(session);
  });
}

function buildApiUrl(path: string): string {
  if (path.startsWith(API_BASE_PREFIX)) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${API_BASE_PREFIX}${normalizedPath}`;
}

function defaultErrorMessageKey(status: number): string {
  if (status === 401) {
    return 'errors.unauthorized';
  }
  if (status === 403) {
    return 'errors.forbidden';
  }
  return 'common.errorGeneric';
}

async function parseJsonSafe<T>(response: Response): Promise<ApiResponse<T> | null> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  try {
    return (await response.json()) as ApiResponse<T>;
  } catch {
    return null;
  }
}

export async function refreshAccessToken(): Promise<RefreshSessionResponse | null> {
  if (pendingRefresh) {
    return pendingRefresh;
  }

  pendingRefresh = (async () => {
    try {
      const response = await fetch(buildApiUrl('/auth/refresh'), {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
        },
      });

      const payload = await parseJsonSafe<RefreshSessionResponse>(response);
      if (
        !response.ok ||
        !payload ||
        !payload.success ||
        !payload.data?.accessToken ||
        !payload.data.user
      ) {
        inMemoryAccessToken = null;
        notifySessionListeners(null);
        return null;
      }

      inMemoryAccessToken = payload.data.accessToken;
      notifySessionListeners(payload.data);
      return payload.data;
    } catch {
      inMemoryAccessToken = null;
      notifySessionListeners(null);
      return null;
    } finally {
      pendingRefresh = null;
    }
  })();

  return pendingRefresh;
}

async function executeFetch(
  url: string,
  options: ApiRequestOptions,
  token: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };

  let serializedBody: BodyInit | undefined;
  if (options.body !== undefined) {
    if (options.body instanceof FormData) {
      serializedBody = options.body;
    } else {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
      serializedBody = JSON.stringify(options.body);
    }
  }

  if (token && !options.skipAuthHeader) {
    headers.Authorization = `Bearer ${token}`;
  }

  return fetch(url, {
    method: options.method ?? 'GET',
    credentials: 'include',
    headers,
    body: serializedBody,
    signal: options.signal,
  });
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const url = buildApiUrl(path);
  let response: Response;

  try {
    response = await executeFetch(url, options, inMemoryAccessToken);
  } catch {
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      messageKey: 'common.errorGeneric',
    });
  }

  const isRefreshEndpoint = url === `${API_BASE_PREFIX}/auth/refresh`;

  if (
    response.status === 401 &&
    !options.skipAuthRefresh &&
    !isRefreshEndpoint
  ) {
    const refreshed = await refreshAccessToken();
    if (refreshed?.accessToken) {
      try {
        response = await executeFetch(url, options, refreshed.accessToken);
      } catch {
        throw new ApiError({
          status: 0,
          code: 'NETWORK_ERROR',
          messageKey: 'common.errorGeneric',
        });
      }
    }
  }

  const payload = await parseJsonSafe<T>(response);

  if (!response.ok || !payload || !payload.success) {
    throw new ApiError({
      status: response.status,
      code: payload?.error?.code ?? `HTTP_${response.status}`,
      messageKey:
        payload?.error?.messageKey ?? defaultErrorMessageKey(response.status),
      details: payload?.error?.details,
    });
  }

  return payload.data as T;
}
