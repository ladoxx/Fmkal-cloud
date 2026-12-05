import type {
  ApiResponse,
  CreateFolderRequest,
  DirectoryListingResponse,
  FileItemDto,
  FileVersionDto,
  FolderItemDto,
  TrashListingResponse,
  UpdateFileRequest,
  UpdateFolderRequest,
  ZipCreateRequest,
} from '@fmkal/shared';
import {
  ApiError,
  apiRequest,
  getAccessToken,
  refreshAccessToken,
} from '../../lib/apiClient';

const API_BASE_PREFIX = '/api/v1';

export type TrashItemType = 'file' | 'folder';

export interface ListDirectoryParams {
  readonly folderId?: string | null;
  readonly search?: string;
  readonly tag?: string;
  readonly favoritesOnly?: boolean;
}

export interface FileBlobResult {
  readonly blob: Blob;
  readonly objectUrl: string;
  readonly contentType: string;
}

export interface UnzipResult {
  readonly folder?: FolderItemDto;
  readonly files?: FileItemDto[];
  readonly extractedCount?: number;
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

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    try {
      const payload = (await response.json()) as ApiResponse<unknown>;
      return new ApiError({
        status: response.status,
        code: payload.error?.code ?? `HTTP_${response.status}`,
        messageKey:
          payload.error?.messageKey ?? defaultErrorMessageKey(response.status),
        details: payload.error?.details,
      });
    } catch {
      // Fall through to generic ApiError
    }
  }

  return new ApiError({
    status: response.status,
    code: `HTTP_${response.status}`,
    messageKey: defaultErrorMessageKey(response.status),
  });
}

async function fetchWithAuthRetry(
  url: string,
  initFactory: (token: string | null) => RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, initFactory(getAccessToken()));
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
        response = await fetch(url, initFactory(refreshed.accessToken));
      } catch {
        throw new ApiError({
          status: 0,
          code: 'NETWORK_ERROR',
          messageKey: 'common.errorGeneric',
        });
      }
    }
  }

  return response;
}

export async function listDirectory(
  params: ListDirectoryParams = {},
): Promise<DirectoryListingResponse> {
  const query = new URLSearchParams();
  if (params.folderId) {
    query.set('folderId', params.folderId);
  }
  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    query.set('search', trimmedSearch);
  }
  const trimmedTag = params.tag?.trim();
  if (trimmedTag) {
    query.set('tag', trimmedTag);
  }
  if (params.favoritesOnly) {
    query.set('favoritesOnly', 'true');
  }

  const queryString = query.toString();
  const path = queryString.length > 0 ? `/files?${queryString}` : '/files';

  return apiRequest<DirectoryListingResponse>(path, { method: 'GET' });
}

export async function createFolder(
  payload: CreateFolderRequest,
): Promise<FolderItemDto> {
  return apiRequest<FolderItemDto>('/files/folders', {
    method: 'POST',
    body: payload,
  });
}

export async function updateFolder(
  id: string,
  payload: UpdateFolderRequest,
): Promise<FolderItemDto> {
  return apiRequest<FolderItemDto>(
    `/files/folders/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export async function deleteFolder(id: string): Promise<void> {
  await apiRequest<unknown>(`/files/folders/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// Cloudflare Tunnel Free plan drops single HTTP requests > 100 MB, and backend
// Multer caps each request at 50 files. Batch folder/multi-file uploads into
// safe chunks (max 15 files & max 45 MB per request) so tunnels never reset.
const MAX_UPLOAD_BATCH_FILES = 15;
const MAX_UPLOAD_BATCH_BYTES = 45 * 1024 * 1024; // 45 MB

interface UploadBatch {
  readonly files: File[];
  readonly relativePaths?: string[];
  readonly totalBytes: number;
}

function buildUploadBatches(
  files: readonly File[],
  relativePaths?: readonly string[],
): UploadBatch[] {
  const hasPaths =
    Array.isArray(relativePaths) && relativePaths.length === files.length;
  const batches: UploadBatch[] = [];
  let currentFiles: File[] = [];
  let currentPaths: string[] = [];
  let currentBytes = 0;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const fileSize = Math.max(0, file.size);
    const wouldExceedCount = currentFiles.length >= MAX_UPLOAD_BATCH_FILES;
    const wouldExceedBytes =
      currentFiles.length > 0 && currentBytes + fileSize > MAX_UPLOAD_BATCH_BYTES;

    if (wouldExceedCount || wouldExceedBytes) {
      batches.push({
        files: currentFiles,
        relativePaths: hasPaths ? currentPaths : undefined,
        totalBytes: currentBytes,
      });
      currentFiles = [];
      currentPaths = [];
      currentBytes = 0;
    }

    currentFiles.push(file);
    if (hasPaths) {
      currentPaths.push(relativePaths[i]);
    }
    currentBytes += fileSize;
  }

  if (currentFiles.length > 0) {
    batches.push({
      files: currentFiles,
      relativePaths: hasPaths ? currentPaths : undefined,
      totalBytes: currentBytes,
    });
  }

  return batches;
}

export async function uploadFiles(
  files: readonly File[] | FileList,
  folderId?: string | null,
  relativePaths?: readonly string[],
): Promise<FileItemDto[]> {
  const fileArray = Array.from(files);
  if (fileArray.length === 0) {
    return [];
  }

  const batches = buildUploadBatches(fileArray, relativePaths);
  const uploadedAll: FileItemDto[] = [];

  for (const batch of batches) {
    const buildFormData = (): FormData => {
      const formData = new FormData();
      batch.files.forEach((file) => {
        formData.append('files', file);
      });
      if (folderId) {
        formData.append('folderId', folderId);
      }
      if (batch.relativePaths && batch.relativePaths.length > 0) {
        formData.append('relativePaths', JSON.stringify(batch.relativePaths));
      }
      return formData;
    };

    const response = await fetchWithAuthRetry(
      `${API_BASE_PREFIX}/files/upload`,
      (token) => {
        const headers: Record<string, string> = {
          Accept: 'application/json',
        };
        if (token) {
          headers.Authorization = `Bearer ${token}`;
        }
        return {
          method: 'POST',
          credentials: 'include',
          headers,
          body: buildFormData(),
        };
      },
    );

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    const payload = (await response.json()) as ApiResponse<FileItemDto[]>;
    if (!payload.success || !payload.data) {
      throw new ApiError({
        status: response.status,
        code: payload.error?.code ?? `HTTP_${response.status}`,
        messageKey:
          payload.error?.messageKey ?? defaultErrorMessageKey(response.status),
        details: payload.error?.details,
      });
    }

    uploadedAll.push(...payload.data);
  }

  return uploadedAll;
}

export function uploadFilesWithProgress(
  files: readonly File[] | FileList,
  folderId: string | null | undefined,
  onProgress: (percent: number) => void,
  relativePaths?: readonly string[],
): Promise<FileItemDto[]> {
  const fileArray = Array.from(files);
  if (fileArray.length === 0) {
    onProgress(100);
    return Promise.resolve([]);
  }

  const batches = buildUploadBatches(fileArray, relativePaths);
  const grandTotalBytes = Math.max(
    1,
    batches.reduce((sum, b) => sum + Math.max(1, b.totalBytes), 0),
  );

  const sendBatchXhr = (
    batch: UploadBatch,
    completedBytesBefore: number,
    token: string | null,
  ): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const formData = new FormData();
      batch.files.forEach((file) => {
        formData.append('files', file);
      });
      if (folderId) {
        formData.append('folderId', folderId);
      }
      if (batch.relativePaths && batch.relativePaths.length > 0) {
        formData.append('relativePaths', JSON.stringify(batch.relativePaths));
      }

      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE_PREFIX}/files/upload`, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (token) {
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      }

      const batchWeight = Math.max(1, batch.totalBytes);
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const batchLoaded = (event.loaded / event.total) * batchWeight;
          const pct = Math.min(
            99,
            Math.round(((completedBytesBefore + batchLoaded) / grandTotalBytes) * 100),
          );
          onProgress(pct);
        }
      };

      xhr.onload = () => {
        resolve({ status: xhr.status, text: xhr.responseText });
      };

      xhr.onerror = () => {
        reject(
          new ApiError({
            status: 0,
            code: 'NETWORK_ERROR',
            messageKey: 'common.errorGeneric',
          }),
        );
      };

      xhr.send(formData);
    });

  return (async () => {
    const uploadedAll: FileItemDto[] = [];
    let completedBytes = 0;

    for (const batch of batches) {
      let result = await sendBatchXhr(batch, completedBytes, getAccessToken());
      if (result.status === 401) {
        const refreshed = await refreshAccessToken();
        if (refreshed?.accessToken) {
          result = await sendBatchXhr(
            batch,
            completedBytes,
            refreshed.accessToken,
          );
        }
      }

      let payload: ApiResponse<FileItemDto[]> | null = null;
      try {
        payload = JSON.parse(result.text) as ApiResponse<FileItemDto[]>;
      } catch {
        payload = null;
      }

      if (
        result.status < 200 ||
        result.status >= 300 ||
        !payload ||
        !payload.success ||
        !payload.data
      ) {
        throw new ApiError({
          status: result.status,
          code: payload?.error?.code ?? `HTTP_${result.status}`,
          messageKey:
            payload?.error?.messageKey ?? defaultErrorMessageKey(result.status),
          details: payload?.error?.details,
        });
      }

      uploadedAll.push(...payload.data);
      completedBytes += Math.max(1, batch.totalBytes);
      onProgress(
        Math.min(99, Math.round((completedBytes / grandTotalBytes) * 100)),
      );
    }

    onProgress(100);
    return uploadedAll;
  })();
}

export async function updateFile(
  id: string,
  payload: UpdateFileRequest,
): Promise<FileItemDto> {
  return apiRequest<FileItemDto>(`/files/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function copyFile(id: string): Promise<FileItemDto> {
  return apiRequest<FileItemDto>(`/files/${encodeURIComponent(id)}/copy`, {
    method: 'POST',
  });
}

export async function deleteFile(id: string): Promise<void> {
  await apiRequest<unknown>(`/files/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function createZip(
  payload: ZipCreateRequest,
): Promise<FileItemDto> {
  return apiRequest<FileItemDto>('/files/zip', {
    method: 'POST',
    body: payload,
  });
}

export async function unzipFile(id: string): Promise<UnzipResult> {
  return apiRequest<UnzipResult>(`/files/${encodeURIComponent(id)}/unzip`, {
    method: 'POST',
  });
}

export async function listVersions(fileId: string): Promise<FileVersionDto[]> {
  return apiRequest<FileVersionDto[]>(
    `/versions/file/${encodeURIComponent(fileId)}`,
    { method: 'GET' },
  );
}

export async function restoreVersion(versionId: string): Promise<FileItemDto> {
  return apiRequest<FileItemDto>(
    `/versions/${encodeURIComponent(versionId)}/restore`,
    { method: 'POST' },
  );
}

export async function listTrash(): Promise<TrashListingResponse> {
  return apiRequest<TrashListingResponse>('/trash', { method: 'GET' });
}

export async function restoreTrashItem(
  type: TrashItemType,
  id: string,
): Promise<void> {
  await apiRequest<unknown>('/trash/restore', {
    method: 'POST',
    body: { type, id },
  });
}

export async function deleteTrashItem(
  type: TrashItemType,
  id: string,
): Promise<void> {
  await apiRequest<unknown>(
    `/trash/${encodeURIComponent(type)}/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  );
}

export async function emptyTrash(): Promise<void> {
  await apiRequest<unknown>('/trash', { method: 'DELETE' });
}

export async function fetchFileBlob(
  id: string,
  inline = false,
): Promise<FileBlobResult> {
  const query = inline ? '?inline=true' : '';
  const url = `${API_BASE_PREFIX}/files/${encodeURIComponent(id)}/download${query}`;

  const response = await fetchWithAuthRetry(url, (token) => {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return {
      method: 'GET',
      credentials: 'include',
      headers,
    };
  });

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const blob = await response.blob();
  const contentType =
    response.headers.get('content-type') ??
    blob.type ??
    'application/octet-stream';
  const objectUrl = URL.createObjectURL(blob);

  return {
    blob,
    objectUrl,
    contentType,
  };
}
