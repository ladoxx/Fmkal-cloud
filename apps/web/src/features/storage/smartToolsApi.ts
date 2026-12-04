import type {
  DuplicateScanResponse,
  LocalScanResponse,
  OcrIndexStatusResponse,
  OcrSearchResultDto,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

export interface RunOcrIndexResponse {
  readonly indexed: number;
}

export async function getDuplicates(): Promise<DuplicateScanResponse> {
  return apiRequest<DuplicateScanResponse>('/storage/duplicates', {
    method: 'GET',
  });
}

export async function runLocalScan(): Promise<LocalScanResponse> {
  return apiRequest<LocalScanResponse>('/storage/local-scan', {
    method: 'POST',
  });
}

export async function getOcrStatus(): Promise<OcrIndexStatusResponse> {
  return apiRequest<OcrIndexStatusResponse>('/storage/ocr/status', {
    method: 'GET',
  });
}

export async function runOcrIndex(): Promise<RunOcrIndexResponse> {
  return apiRequest<RunOcrIndexResponse>('/storage/ocr/index', {
    method: 'POST',
  });
}

export async function searchOcr(query: string): Promise<OcrSearchResultDto[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  return apiRequest<OcrSearchResultDto[]>(
    `/storage/ocr/search?q=${encodeURIComponent(trimmed)}`,
    { method: 'GET' },
  );
}
