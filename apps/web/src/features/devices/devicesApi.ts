import type {
  AddDeviceRootRequest,
  CreatePairingCodeResponse,
  StorageDeviceDto,
  UpdateDeviceRequest,
  UpdateDeviceRootRequest,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

export interface DeleteDeviceResponse {
  readonly deleted: boolean;
  readonly deviceId: string;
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
