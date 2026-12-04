import * as BackgroundFetch from 'expo-background-fetch';
import * as MediaLibrary from 'expo-media-library';
import * as SecureStore from 'expo-secure-store';
import * as TaskManager from 'expo-task-manager';
import { getAccessToken, uploadPhotoAsset } from './mobileApi';

export const AUTO_PHOTO_BACKUP_TASK = 'FMKAL_AUTO_PHOTO_BACKUP_TASK';

const KEY_BACKUP_ENABLED = 'fmkal_photo_backup_enabled';
const KEY_LAST_ASSET_ID = 'fmkal_photo_backup_last_asset_id';
const KEY_LAST_SYNC_AT = 'fmkal_photo_backup_last_sync_at';
const KEY_LAST_UPLOADED_COUNT = 'fmkal_photo_backup_last_count';

const MAX_ASSETS_PER_RUN = 15;

export interface PhotoBackupState {
  enabled: boolean;
  lastAssetId: string | null;
  lastSyncAt: string | null;
  lastUploadedCount: number;
}

export interface PhotoBackupRunResult {
  permissionGranted: boolean;
  uploadedCount: number;
  skippedCount: number;
  lastSyncAt: string | null;
}

function inferImageMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) {
    return 'image/png';
  }
  if (lower.endsWith('.webp')) {
    return 'image/webp';
  }
  if (lower.endsWith('.heic') || lower.endsWith('.heif')) {
    return 'image/heic';
  }
  return 'image/jpeg';
}

export async function getPhotoBackupState(): Promise<PhotoBackupState> {
  const [enabledRaw, lastAssetId, lastSyncAt, lastCountRaw] = await Promise.all([
    SecureStore.getItemAsync(KEY_BACKUP_ENABLED),
    SecureStore.getItemAsync(KEY_LAST_ASSET_ID),
    SecureStore.getItemAsync(KEY_LAST_SYNC_AT),
    SecureStore.getItemAsync(KEY_LAST_UPLOADED_COUNT),
  ]);

  const parsedCount = lastCountRaw ? Number.parseInt(lastCountRaw, 10) : 0;

  return {
    enabled: enabledRaw === 'true',
    lastAssetId,
    lastSyncAt,
    lastUploadedCount: Number.isFinite(parsedCount) ? parsedCount : 0,
  };
}

export async function runPhotoBackupNow(): Promise<PhotoBackupRunResult> {
  const token = await getAccessToken();
  if (!token) {
    return {
      permissionGranted: true,
      uploadedCount: 0,
      skippedCount: 0,
      lastSyncAt: null,
    };
  }

  const permission = await MediaLibrary.requestPermissionsAsync();
  if (!permission.granted) {
    return {
      permissionGranted: false,
      uploadedCount: 0,
      skippedCount: 0,
      lastSyncAt: null,
    };
  }

  const lastAssetId = await SecureStore.getItemAsync(KEY_LAST_ASSET_ID);
  const page = await MediaLibrary.getAssetsAsync({
    mediaType: MediaLibrary.MediaType.photo,
    sortBy: [[MediaLibrary.SortBy.creationTime, false]],
    first: MAX_ASSETS_PER_RUN,
  });

  const pendingAssets: MediaLibrary.Asset[] = [];
  for (const asset of page.assets) {
    if (lastAssetId && asset.id === lastAssetId) {
      break;
    }
    pendingAssets.push(asset);
  }

  // Upload oldest-first among new photos so cursor advances cleanly
  const chronological = [...pendingAssets].reverse();
  let uploadedCount = 0;
  let skippedCount = 0;
  let newestUploadedId: string | null = lastAssetId;

  for (const asset of chronological) {
    const info = await MediaLibrary.getAssetInfoAsync(asset);
    const localUri = info.localUri ?? asset.uri;
    if (!localUri) {
      skippedCount += 1;
      continue;
    }

    await uploadPhotoAsset({
      uri: localUri,
      fileName: asset.filename,
      mimeType: inferImageMimeType(asset.filename),
    });

    uploadedCount += 1;
    newestUploadedId = asset.id;
  }

  const nowIso = new Date().toISOString();
  if (newestUploadedId) {
    await SecureStore.setItemAsync(KEY_LAST_ASSET_ID, newestUploadedId);
  }
  await SecureStore.setItemAsync(KEY_LAST_SYNC_AT, nowIso);
  await SecureStore.setItemAsync(KEY_LAST_UPLOADED_COUNT, String(uploadedCount));

  return {
    permissionGranted: true,
    uploadedCount,
    skippedCount,
    lastSyncAt: nowIso,
  };
}

if (!TaskManager.isTaskDefined(AUTO_PHOTO_BACKUP_TASK)) {
  TaskManager.defineTask(AUTO_PHOTO_BACKUP_TASK, async () => {
    try {
      const state = await getPhotoBackupState();
      if (!state.enabled) {
        return BackgroundFetch.BackgroundFetchResult.NoData;
      }

      const result = await runPhotoBackupNow();
      return result.uploadedCount > 0
        ? BackgroundFetch.BackgroundFetchResult.NewData
        : BackgroundFetch.BackgroundFetchResult.NoData;
    } catch {
      return BackgroundFetch.BackgroundFetchResult.Failed;
    }
  });
}

export async function enableAutoPhotoBackup(): Promise<boolean> {
  const permission = await MediaLibrary.requestPermissionsAsync();
  if (!permission.granted) {
    return false;
  }

  await SecureStore.setItemAsync(KEY_BACKUP_ENABLED, 'true');

  const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(
    AUTO_PHOTO_BACKUP_TASK,
  );
  if (!alreadyRegistered) {
    await BackgroundFetch.registerTaskAsync(AUTO_PHOTO_BACKUP_TASK, {
      minimumInterval: 15 * 60,
      stopOnTerminate: false,
      startOnBoot: true,
    });
  }

  return true;
}

export async function disableAutoPhotoBackup(): Promise<void> {
  await SecureStore.setItemAsync(KEY_BACKUP_ENABLED, 'false');

  const registered = await TaskManager.isTaskRegisteredAsync(
    AUTO_PHOTO_BACKUP_TASK,
  );
  if (registered) {
    await BackgroundFetch.unregisterTaskAsync(AUTO_PHOTO_BACKUP_TASK);
  }
}
