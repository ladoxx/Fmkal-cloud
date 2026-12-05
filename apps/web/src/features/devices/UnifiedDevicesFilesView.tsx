import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  Download,
  ExternalLink,
  Eye,
  File,
  Folder,
  FolderOpen,
  HardDrive,
  Laptop,
  Layers,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { DeviceStatus, UserRole } from '@fmkal/shared';
import type {
  DeviceAllowedRootDto,
  PlacementPolicy,
  StorageDeviceDto,
  UnifiedDeviceEntryDto,
  UnifiedFilesResponse,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
  useToast,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { DeviceFileBrowserModal } from './DeviceFileBrowserModal';
import {
  DeviceMediaPreviewModal,
  isPreviewableDeviceFile,
} from './DeviceMediaPreviewModal';
import { DeviceShareModal } from './DeviceShareModal';
import { PendingOperationsPanel } from './PendingOperationsPanel';
import {
  deleteFromDeviceRoot,
  downloadFromDeviceRoot,
  listDevices,
  listUnifiedDeviceFiles,
  uploadToUnifiedPool,
} from './devicesApi';

export interface UnifiedDevicesFilesViewProps {
  readonly onOpenDevices?: () => void;
}

type EntryKindFilter = 'all' | 'files' | 'folders';

interface UploadProgressState {
  readonly currentIndex: number;
  readonly total: number;
  readonly currentFileName: string;
}

interface BrowserModalTarget {
  readonly device: StorageDeviceDto;
  readonly root: DeviceAllowedRootDto;
}

function formatBytes(sizeBytes: string | number | null | undefined): string {
  if (sizeBytes === null || sizeBytes === undefined) {
    return '0 B';
  }
  const value = typeof sizeBytes === 'string' ? Number(sizeBytes) : sizeBytes;
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;
  const exponent = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  );
  const scaled = value / 1024 ** exponent;
  return `${scaled >= 100 || exponent === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[exponent]}`;
}

function formatEntryDate(
  mtimeMs: string | null | undefined,
  locale: string,
): string {
  const numericMs = mtimeMs ? Number(mtimeMs) : Number.NaN;
  if (!Number.isFinite(numericMs) || numericMs <= 0) {
    return '—';
  }
  const date = new Date(numericMs);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return date.toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function encodeManualTarget(deviceId: string, rootId: string): string {
  return `MANUAL::${deviceId}::${rootId}`;
}

function decodeTargetSelection(value: string): {
  readonly policy: PlacementPolicy;
  readonly deviceId?: string;
  readonly rootId?: string;
} {
  if (value.startsWith('MANUAL::')) {
    const parts = value.split('::');
    if (parts.length === 3 && parts[1] && parts[2]) {
      return {
        policy: 'MANUAL',
        deviceId: parts[1],
        rootId: parts[2],
      };
    }
  }
  return { policy: 'AUTO' };
}

export function UnifiedDevicesFilesView({
  onOpenDevices,
}: UnifiedDevicesFilesViewProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const isDemo = user?.role === UserRole.DEMO;

  const targetSelectId = useId();
  const subPathInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [unifiedData, setUnifiedData] = useState<UnifiedFilesResponse | null>(
    null,
  );
  const [devices, setDevices] = useState<readonly StorageDeviceDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Filters
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [kindFilter, setKindFilter] = useState<EntryKindFilter>('all');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');

  // Upload & Placement Picker
  const [selectedTarget, setSelectedTarget] = useState<string>('AUTO');
  const [subPath, setSubPath] = useState<string>('');
  const [uploadProgress, setUploadProgress] =
    useState<UploadProgressState | null>(null);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);

  // Row Actions
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [browserTarget, setBrowserTarget] =
    useState<BrowserModalTarget | null>(null);
  const [previewEntry, setPreviewEntry] =
    useState<UnifiedDeviceEntryDto | null>(null);
  const [shareEntry, setShareEntry] = useState<UnifiedDeviceEntryDto | null>(
    null,
  );
  const [opsRefreshSignal, setOpsRefreshSignal] = useState<number>(0);

  const resolveError = useCallback(
    (error: unknown): string => {
      const fallback = t('common.errorGeneric');
      if (isApiError(error) && i18n.exists(error.messageKey)) {
        return t(error.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  // Debounce search query
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchInput]);

  const requestIdRef = useRef<number>(0);

  const loadData = useCallback(
    async (isManualRefresh = false): Promise<void> => {
      const reqId = ++requestIdRef.current;
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorBanner(null);

      try {
        const [unifiedRes, devicesRes] = await Promise.all([
          listUnifiedDeviceFiles({
            search: debouncedSearch || undefined,
            deviceId: selectedDeviceId || undefined,
            kind: kindFilter,
          }),
          listDevices(),
        ]);
        if (reqId !== requestIdRef.current) {
          return;
        }
        setUnifiedData(unifiedRes);
        setDevices(devicesRes);
      } catch (error: unknown) {
        if (reqId !== requestIdRef.current) {
          return;
        }
        setErrorBanner(resolveError(error));
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [debouncedSearch, selectedDeviceId, kindFilter, resolveError],
  );

  useEffect(() => {
    setConfirmDeleteId(null);
    void loadData(false);
  }, [loadData]);

  const summary = unifiedData?.summary;
  const writableTargets = useMemo(
    () => summary?.writableTargets ?? [],
    [summary?.writableTargets],
  );

  // Reset manual target back to AUTO if it is no longer online/writable
  useEffect(() => {
    if (selectedTarget === 'AUTO') {
      return;
    }
    const stillValid = writableTargets.some(
      (target) =>
        encodeManualTarget(target.deviceId, target.rootId) === selectedTarget,
    );
    if (!stillValid) {
      setSelectedTarget('AUTO');
    }
  }, [selectedTarget, writableTargets]);

  const activeDevices = useMemo(
    () => devices.filter((d) => d.status !== DeviceStatus.REVOKED),
    [devices],
  );

  const entries = useMemo(
    () => unifiedData?.entries ?? [],
    [unifiedData?.entries],
  );

  const uploadFilesList = useCallback(
    async (files: readonly File[]): Promise<void> => {
      if (files.length === 0 || isDemo || writableTargets.length === 0) {
        return;
      }

      const selection = decodeTargetSelection(selectedTarget);
      const trimmedPath = subPath.trim();

      setErrorBanner(null);
      let uploadedAny = false;
      let lastError: string | null = null;

      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        setUploadProgress({
          currentIndex: i + 1,
          total: files.length,
          currentFileName: file.name,
        });

        try {
          const result = await uploadToUnifiedPool(file, {
            policy: selection.policy,
            deviceId: selection.deviceId,
            rootId: selection.rootId,
            path: trimmedPath || undefined,
          });
          uploadedAny = true;
          showToast(
            'success',
            t('devices.unified.uploadPlacedToast', {
              fileName: result.entry.name,
              deviceName: result.selectedDeviceName,
              rootLabel: result.selectedRootLabel,
            }),
          );
        } catch (error: unknown) {
          lastError = resolveError(error);
        }
      }

      setUploadProgress(null);

      if (lastError) {
        setErrorBanner(lastError);
        showToast('error', lastError);
      }

      if (uploadedAny) {
        await loadData(true);
      }
    },
    [
      isDemo,
      loadData,
      resolveError,
      selectedTarget,
      showToast,
      subPath,
      t,
      writableTargets.length,
    ],
  );

  const handleUploadFilesChange = async (
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0 || isDemo) {
      return;
    }

    const files = Array.from(fileList);
    event.target.value = '';
    await uploadFilesList(files);
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    if (!canUpload || !event.dataTransfer.types.includes('Files')) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!canUpload || !event.dataTransfer.types.includes('Files')) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!event.dataTransfer.types.includes('Files')) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setIsDragOver(false);
    if (!canUpload) {
      return;
    }
    const droppedFiles = Array.from(event.dataTransfer.files);
    if (droppedFiles.length > 0) {
      void uploadFilesList(droppedFiles);
    }
  };

  const handleDownload = async (
    entry: UnifiedDeviceEntryDto,
  ): Promise<void> => {
    if (
      entry.isDir ||
      entry.deviceStatus !== DeviceStatus.ONLINE ||
      downloadingId
    ) {
      return;
    }

    setDownloadingId(entry.entryId);
    setErrorBanner(null);
    try {
      await downloadFromDeviceRoot(
        entry.deviceId,
        entry.rootId,
        entry.relativePath,
        entry.name,
      );
      showToast('success', t('devices.browser.downloadStarted'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setDownloadingId(null);
    }
  };

  const handleConfirmDelete = async (
    entry: UnifiedDeviceEntryDto,
  ): Promise<void> => {
    if (
      isDemo ||
      entry.isReadOnly ||
      entry.deviceStatus === DeviceStatus.REVOKED
    ) {
      return;
    }

    setDeletingId(entry.entryId);
    setErrorBanner(null);
    try {
      const res = await deleteFromDeviceRoot(
        entry.deviceId,
        entry.rootId,
        entry.relativePath,
      );
      setConfirmDeleteId(null);
      if (res.queued) {
        showToast('info', t('devices.operations.queuedNotice'));
        setOpsRefreshSignal((n) => n + 1);
      } else {
        showToast('success', t('devices.browser.deletedSuccess'));
      }
      await loadData(true);
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setDeletingId(null);
    }
  };

  const handleOpenInDevice = (entry: UnifiedDeviceEntryDto): void => {
    const matchedDevice = devices.find((d) => d.id === entry.deviceId);
    const matchedRoot = matchedDevice?.allowedRoots.find(
      (r) => r.id === entry.rootId,
    );

    const nowIso = new Date().toISOString();
    const fallbackRoot: DeviceAllowedRootDto = matchedRoot ?? {
      id: entry.rootId,
      deviceId: entry.deviceId,
      label: entry.rootLabel,
      localPath: entry.rootLabel,
      isReadOnly: entry.isReadOnly,
      isActive: true,
      quotaBytes: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const fallbackDevice: StorageDeviceDto = matchedDevice ?? {
      id: entry.deviceId,
      ownerId: user?.id ?? '',
      name: entry.deviceName,
      os: '',
      arch: '',
      agentVersion: null,
      publicKey: '',
      status: entry.deviceStatus,
      storageMode: entry.storageMode,
      totalBytes: null,
      freeBytes: null,
      lastSeenAt: null,
      revokedAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      allowedRoots: [fallbackRoot],
    };

    setBrowserTarget({
      device: fallbackDevice,
      root: fallbackRoot,
    });
  };

  const hasNoDevices = !loading && summary !== undefined && summary.totalDevices === 0;
  const canUpload = !isDemo && writableTargets.length > 0 && !uploadProgress;

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`flex flex-col gap-4 rounded-3xl transition-all ${
        isDragOver
          ? 'ring-2 ring-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)]/15 p-2 -m-2'
          : ''
      }`}
    >
      {isDragOver && (
        <div className="flex items-center justify-center gap-2 rounded-2xl px-4 py-3 border border-dashed border-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)] text-xs font-semibold text-[var(--fmkal-accent-electric)]">
          <Upload size={16} aria-hidden="true" />
          <span>{t('devices.unified.dropHint')}</span>
        </div>
      )}
      {/* Distributed Pool Summary Bar */}
      <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]">
              <Layers size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold tracking-tight text-[var(--fmkal-text-primary)] truncate">
                {t('devices.unified.title')}
              </h2>
              <p className="text-xs text-[var(--fmkal-text-muted)]">
                {t('devices.unified.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            {/* Online / Total Devices */}
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${
                  (summary?.onlineDevices ?? 0) > 0
                    ? 'bg-[var(--fmkal-accent-emerald)] shadow-[0_0_8px_var(--fmkal-accent-emerald)]'
                    : 'bg-[var(--fmkal-text-muted)]'
                }`}
              />
              <div className="flex flex-col leading-tight">
                <span className="text-[10px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                  {t('devices.unified.onlineDevices')}
                </span>
                <span className="text-xs font-semibold font-mono text-[var(--fmkal-text-primary)]">
                  {summary
                    ? `${summary.onlineDevices} / ${summary.totalDevices}`
                    : '—'}
                </span>
              </div>
            </div>

            {/* Combined Total Capacity */}
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
              <HardDrive
                size={14}
                className="text-[var(--fmkal-accent-electric)] shrink-0"
                aria-hidden="true"
              />
              <div className="flex flex-col leading-tight">
                <span className="text-[10px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                  {t('devices.unified.totalCapacity')}
                </span>
                <span className="text-xs font-semibold font-mono text-[var(--fmkal-text-primary)]">
                  {summary ? formatBytes(summary.totalBytes) : '—'}
                </span>
              </div>
            </div>

            {/* Combined Free Space */}
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
              <Sparkles
                size={14}
                className="text-[var(--fmkal-accent-emerald)] shrink-0"
                aria-hidden="true"
              />
              <div className="flex flex-col leading-tight">
                <span className="text-[10px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                  {t('devices.unified.freeSpace')}
                </span>
                <span className="text-xs font-semibold font-mono text-[var(--fmkal-accent-emerald)]">
                  {summary ? formatBytes(summary.freeBytes) : '—'}
                </span>
              </div>
            </div>

            <GlassButton
              variant="glass"
              size="sm"
              loading={refreshing}
              disabled={loading || Boolean(uploadProgress)}
              onClick={() => void loadData(true)}
              leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            >
              {t('devices.refresh')}
            </GlassButton>
          </div>
        </div>
      </AmbientGlowCard>

      {/* Error Banner */}
      {errorBanner && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-text-primary)]"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <AlertTriangle
              size={15}
              className="text-[var(--fmkal-accent-danger)] shrink-0"
              aria-hidden="true"
            />
            <span className="truncate">{errorBanner}</span>
          </span>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label={t('common.close')}
            className="p-1 rounded-lg hover:bg-[var(--fmkal-surface-pill-hover)] text-[var(--fmkal-text-secondary)] cursor-pointer shrink-0"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Empty / No-Devices State */}
      {hasNoDevices ? (
        <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="lg">
          <div className="flex flex-col items-center justify-center text-center py-8 px-4 max-w-lg mx-auto gap-4">
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]">
              <Laptop size={28} aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h3 className="text-lg font-semibold text-[var(--fmkal-text-primary)]">
                {t('devices.unified.emptyNoDevicesTitle')}
              </h3>
              <p className="text-sm text-[var(--fmkal-text-secondary)] leading-relaxed">
                {t('devices.unified.emptyNoDevicesDesc')}
              </p>
            </div>
            {onOpenDevices && (
              <GlassButton
                variant="primary"
                size="md"
                onClick={onOpenDevices}
                leftIcon={<Laptop size={16} aria-hidden="true" />}
              >
                {t('devices.unified.openDevicesCta')}
              </GlassButton>
            )}
          </div>
        </AmbientGlowCard>
      ) : (
        <>
          {/* Upload + Placement Picker Bar (non-DEMO users) */}
          {!isDemo ? (
            <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="sm">
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-end gap-3">
                  {/* Placement Target Select */}
                  <div className="flex flex-col gap-1 flex-1 min-w-[240px]">
                    <label
                      htmlFor={targetSelectId}
                      className="text-[11px] font-medium text-[var(--fmkal-text-secondary)] flex items-center justify-between gap-2"
                    >
                      <span>{t('devices.unified.uploadTargetLabel')}</span>
                      <span className="font-mono text-[10px] text-[var(--fmkal-text-muted)]">
                        {t('devices.unified.writableTargetsCount', {
                          count: writableTargets.length,
                        })}
                      </span>
                    </label>
                    <select
                      id={targetSelectId}
                      value={selectedTarget}
                      onChange={(e) => setSelectedTarget(e.target.value)}
                      disabled={Boolean(uploadProgress)}
                      className="h-9 w-full rounded-xl px-3 text-xs sm:text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] focus:outline-none focus:border-[var(--fmkal-accent-electric)] transition-colors cursor-pointer disabled:opacity-60"
                    >
                      <option
                        value="AUTO"
                        className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                      >
                        {t('devices.unified.policyAuto')}
                      </option>
                      {writableTargets.map((target) => {
                        const val = encodeManualTarget(
                          target.deviceId,
                          target.rootId,
                        );
                        return (
                          <option
                            key={val}
                            value={val}
                            className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                          >
                            {target.deviceName} / {target.rootLabel} (
                            {formatBytes(target.freeBytes)}{' '}
                            {t('devices.unified.freeShort')})
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  {/* Optional Subfolder Path Input */}
                  <div className="flex flex-col gap-1 w-full sm:w-56 md:w-64">
                    <label
                      htmlFor={subPathInputId}
                      className="text-[11px] font-medium text-[var(--fmkal-text-secondary)]"
                    >
                      {t('devices.unified.subPathLabel')}
                    </label>
                    <GlassInput
                      id={subPathInputId}
                      size="sm"
                      value={subPath}
                      onChange={(e) => setSubPath(e.target.value)}
                      placeholder={t('devices.unified.subPathPlaceholder')}
                      disabled={Boolean(uploadProgress)}
                      leftIcon={<FolderOpen size={14} aria-hidden="true" />}
                    />
                  </div>

                  {/* Multi-file Upload Button */}
                  <div className="shrink-0">
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => void handleUploadFilesChange(e)}
                      disabled={!canUpload}
                    />
                    <GlassButton
                      variant="primary"
                      size="sm"
                      disabled={!canUpload}
                      title={
                        writableTargets.length === 0
                          ? t('devices.errors.noWritableDeviceOnline')
                          : undefined
                      }
                      onClick={() => fileInputRef.current?.click()}
                      leftIcon={<Upload size={15} aria-hidden="true" />}
                    >
                      {t('devices.unified.uploadButton')}
                    </GlassButton>
                  </div>
                </div>

                {/* No Writable Device Online Warning */}
                {!loading && writableTargets.length === 0 && (
                  <div className="flex items-center gap-2 rounded-xl px-3 py-2 border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-xs text-[var(--fmkal-text-primary)]">
                    <WifiOff
                      size={14}
                      className="text-[var(--fmkal-accent-warning)] shrink-0"
                      aria-hidden="true"
                    />
                    <span>{t('devices.errors.noWritableDeviceOnline')}</span>
                  </div>
                )}

                {/* Upload Progress Bar */}
                {uploadProgress && (
                  <div className="flex flex-col gap-1.5 rounded-xl px-3 py-2 bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/35">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-2 font-medium text-[var(--fmkal-text-primary)] truncate">
                        <Loader2
                          size={13}
                          className="animate-spin text-[var(--fmkal-accent-electric)] shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {t('devices.unified.uploadingFile', {
                            current: uploadProgress.currentIndex,
                            total: uploadProgress.total,
                            name: uploadProgress.currentFileName,
                          })}
                        </span>
                      </span>
                      <span className="font-mono text-[11px] text-[var(--fmkal-text-secondary)] shrink-0">
                        {Math.round(
                          (uploadProgress.currentIndex / uploadProgress.total) *
                            100,
                        )}
                        %
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full overflow-hidden bg-[var(--fmkal-surface-divider)]">
                      <div
                        className="h-full rounded-full bg-[var(--fmkal-accent-electric)] transition-all duration-300"
                        style={{
                          width: `${Math.round((uploadProgress.currentIndex / uploadProgress.total) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </AmbientGlowCard>
          ) : (
            <div className="flex items-center gap-2 rounded-2xl px-4 py-2.5 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-xs text-[var(--fmkal-text-secondary)]">
              <Lock size={14} aria-hidden="true" className="shrink-0" />
              <span>{t('devices.unified.demoUploadNotice')}</span>
            </div>
          )}

          {/* Pending & Recent Offline Operations Queue (non-DEMO users) */}
          {!isDemo && (
            <PendingOperationsPanel
              deviceId={selectedDeviceId || undefined}
              refreshSignal={opsRefreshSignal}
              onChanged={() => void loadData(true)}
              compactEmpty
            />
          )}

          {/* Filter & Search Row */}
          <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="sm">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {/* Search Input */}
                <div className="w-full sm:w-72 md:w-80">
                  <GlassInput
                    size="sm"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder={t('devices.unified.searchPlaceholder')}
                    aria-label={t('devices.unified.searchPlaceholder')}
                    leftIcon={<Search size={14} aria-hidden="true" />}
                  />
                </div>

                {/* Kind Filter Pills */}
                <div
                  className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
                  role="tablist"
                  aria-label={t('devices.unified.kindAll')}
                >
                  {(
                    [
                      { id: 'all', label: t('devices.unified.kindAll') },
                      { id: 'files', label: t('devices.unified.kindFiles') },
                      {
                        id: 'folders',
                        label: t('devices.unified.kindFolders'),
                      },
                    ] as const
                  ).map((item) => {
                    const active = kindFilter === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setKindFilter(item.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                            : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Device Filter Pills */}
              {activeDevices.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  <button
                    type="button"
                    onClick={() => setSelectedDeviceId('')}
                    aria-pressed={selectedDeviceId === ''}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer shrink-0 ${
                      selectedDeviceId === ''
                        ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]/50 text-[var(--fmkal-accent-electric)]'
                        : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
                    }`}
                  >
                    <Layers size={12} aria-hidden="true" />
                    <span>{t('devices.unified.allDevices')}</span>
                  </button>

                  {activeDevices.map((device) => {
                    const isOnline = device.status === DeviceStatus.ONLINE;
                    const active = selectedDeviceId === device.id;
                    return (
                      <button
                        key={device.id}
                        type="button"
                        onClick={() => setSelectedDeviceId(device.id)}
                        aria-pressed={active}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors cursor-pointer shrink-0 ${
                          active
                            ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]/50 text-[var(--fmkal-accent-electric)]'
                            : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-1.5 rounded-full ${
                            isOnline
                              ? 'bg-[var(--fmkal-accent-emerald)]'
                              : 'bg-[var(--fmkal-text-muted)]'
                          }`}
                        />
                        <span className="max-w-[160px] truncate">
                          {device.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </AmbientGlowCard>

          {/* Unified Multi-Device File Table */}
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="none">
            {loading ? (
              <div className="flex flex-col items-center justify-center py-14 gap-3 text-[var(--fmkal-text-secondary)]">
                <Loader2
                  size={24}
                  className="animate-spin text-[var(--fmkal-accent-electric)]"
                  aria-hidden="true"
                />
                <span className="text-xs font-medium">
                  {t('common.loading')}
                </span>
              </div>
            ) : entries.length === 0 ? (
              <div className="flex flex-col items-center justify-center text-center py-14 px-4 gap-2.5">
                <FolderOpen
                  size={34}
                  className="text-[var(--fmkal-text-muted)] opacity-70"
                  aria-hidden="true"
                />
                <h3 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                  {t('devices.unified.emptyEntriesTitle')}
                </h3>
                <p className="text-xs text-[var(--fmkal-text-muted)] max-w-md">
                  {t('devices.unified.emptyEntriesDesc')}
                </p>
              </div>
            ) : (
              <>
                <div
                  tabIndex={0}
                  role="region"
                  aria-label={t('devices.unified.tableLabel')}
                  className="overflow-x-auto max-h-[65dvh] overflow-y-auto"
                >
                  <table className="w-full text-left border-collapse min-w-[680px]">
                    <thead className="sticky top-0 z-10 bg-[var(--fmkal-surface-glass-strong)] backdrop-blur-xl border-b border-[var(--fmkal-surface-divider)]">
                      <tr className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                        <th scope="col" className="py-3 pl-4 pr-3">
                          {t('devices.browser.colName')}
                        </th>
                        <th scope="col" className="py-3 px-3">
                          {t('devices.unified.colDevice')}
                        </th>
                        <th scope="col" className="py-3 px-3 whitespace-nowrap">
                          {t('devices.browser.colSize')}
                        </th>
                        <th scope="col" className="py-3 px-3 whitespace-nowrap">
                          {t('devices.browser.colModified')}
                        </th>
                        <th
                          scope="col"
                          className="py-3 pl-3 pr-4 text-right whitespace-nowrap"
                        >
                          {t('devices.browser.colActions')}
                        </th>
                      </tr>
                    </thead>

                    <tbody className="divide-y divide-[var(--fmkal-surface-divider)] text-xs sm:text-sm">
                      {entries.map((entry) => {
                        const isOnline =
                          entry.deviceStatus === DeviceStatus.ONLINE;
                        const canDelete =
                          !isDemo &&
                          !entry.isReadOnly &&
                          entry.deviceStatus !== DeviceStatus.REVOKED;
                        const isDownloading = downloadingId === entry.entryId;
                        const isDeleting = deletingId === entry.entryId;
                        const isConfirmingDelete =
                          confirmDeleteId === entry.entryId;

                        return (
                          <tr
                            key={entry.entryId}
                            className="hover:bg-[var(--fmkal-surface-pill-hover)]/60 transition-colors"
                          >
                            {/* Name + relativePath */}
                            <td className="py-2.5 pl-4 pr-3 max-w-[300px]">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span className="shrink-0">
                                  {entry.isDir ? (
                                    <Folder
                                      size={18}
                                      className="text-[var(--fmkal-glow-amber)]"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <File
                                      size={18}
                                      className="text-[var(--fmkal-accent-electric)]"
                                      aria-hidden="true"
                                    />
                                  )}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div
                                    className="font-medium text-[var(--fmkal-text-primary)] truncate"
                                    title={entry.name}
                                  >
                                    {entry.name}
                                  </div>
                                  {entry.relativePath &&
                                    entry.relativePath !== entry.name && (
                                      <div
                                        className="text-[11px] font-mono text-[var(--fmkal-text-muted)] truncate"
                                        title={entry.relativePath}
                                      >
                                        {entry.relativePath}
                                      </div>
                                    )}
                                </div>
                              </div>
                            </td>

                            {/* Device Badge + rootLabel pill */}
                            <td className="py-2.5 px-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-primary)]"
                                  title={
                                    isOnline
                                      ? t('devices.statusOnline')
                                      : t('devices.statusOffline')
                                  }
                                >
                                  <span
                                    aria-hidden="true"
                                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                      isOnline
                                        ? 'bg-[var(--fmkal-accent-emerald)]'
                                        : 'bg-[var(--fmkal-text-muted)]'
                                    }`}
                                  />
                                  <span className="max-w-[120px] truncate">
                                    {entry.deviceName}
                                  </span>
                                  {isOnline ? (
                                    <Wifi
                                      size={10}
                                      className="text-[var(--fmkal-accent-emerald)] shrink-0"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <WifiOff
                                      size={10}
                                      className="text-[var(--fmkal-text-muted)] shrink-0"
                                      aria-hidden="true"
                                    />
                                  )}
                                </span>

                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border border-[var(--fmkal-accent-electric)]/30 bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] max-w-[140px] truncate">
                                  {entry.rootLabel}
                                </span>

                                {entry.isReadOnly && (
                                  <span
                                    title={t('devices.readOnly')}
                                    className="inline-flex items-center p-1 rounded-full border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]"
                                  >
                                    <Lock size={10} aria-hidden="true" />
                                  </span>
                                )}
                              </div>
                            </td>

                            {/* Size */}
                            <td className="py-2.5 px-3 font-mono text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                              {entry.isDir
                                ? t('devices.browser.folderType')
                                : formatBytes(entry.sizeBytes)}
                            </td>

                            {/* Modified */}
                            <td className="py-2.5 px-3 text-xs text-[var(--fmkal-text-muted)] whitespace-nowrap">
                              {formatEntryDate(entry.mtimeMs, i18n.language)}
                            </td>

                            {/* Actions */}
                            <td className="py-2.5 pl-3 pr-4">
                              <div className="flex items-center justify-end gap-1.5">
                                {isConfirmingDelete ? (
                                  <>
                                    <GlassButton
                                      variant="danger"
                                      size="sm"
                                      loading={isDeleting}
                                      onClick={() =>
                                        void handleConfirmDelete(entry)
                                      }
                                      leftIcon={
                                        <Check size={13} aria-hidden="true" />
                                      }
                                    >
                                      {t('devices.browser.confirmDelete')}
                                    </GlassButton>
                                    <GlassButton
                                      variant="glass"
                                      size="sm"
                                      disabled={isDeleting}
                                      onClick={() => setConfirmDeleteId(null)}
                                    >
                                      {t('common.cancel')}
                                    </GlassButton>
                                  </>
                                ) : (
                                  <>
                                    {!entry.isDir &&
                                      isOnline &&
                                      isPreviewableDeviceFile(entry.name) && (
                                        <button
                                          type="button"
                                          onClick={() => setPreviewEntry(entry)}
                                          title={t('devices.preview.button')}
                                          aria-label={t('devices.preview.button')}
                                          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:border-[var(--fmkal-accent-electric)]/40 transition-colors cursor-pointer"
                                        >
                                          <Eye size={13} aria-hidden="true" />
                                          <span className="hidden xl:inline">
                                            {t('devices.preview.button')}
                                          </span>
                                        </button>
                                      )}

                                    {!entry.isDir && !isDemo && (
                                      <button
                                        type="button"
                                        onClick={() => setShareEntry(entry)}
                                        title={t('devices.share.button')}
                                        aria-label={t('devices.share.button')}
                                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-emerald)] hover:border-[var(--fmkal-accent-emerald)]/40 transition-colors cursor-pointer"
                                      >
                                        <Share2 size={13} aria-hidden="true" />
                                        <span className="hidden xl:inline">
                                          {t('devices.share.button')}
                                        </span>
                                      </button>
                                    )}

                                    {!entry.isDir && isOnline && (
                                      <button
                                        type="button"
                                        disabled={Boolean(downloadingId)}
                                        onClick={() =>
                                          void handleDownload(entry)
                                        }
                                        title={t('devices.browser.download')}
                                        aria-label={t(
                                          'devices.browser.download',
                                        )}
                                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:border-[var(--fmkal-accent-electric)]/40 transition-colors cursor-pointer disabled:opacity-50"
                                      >
                                        {isDownloading ? (
                                          <Loader2
                                            size={13}
                                            className="animate-spin"
                                            aria-hidden="true"
                                          />
                                        ) : (
                                          <Download
                                            size={13}
                                            aria-hidden="true"
                                          />
                                        )}
                                        <span className="hidden lg:inline">
                                          {t('devices.browser.download')}
                                        </span>
                                      </button>
                                    )}

                                    <button
                                      type="button"
                                      onClick={() => handleOpenInDevice(entry)}
                                      title={t('devices.unified.openInDevice')}
                                      aria-label={t(
                                        'devices.unified.openInDevice',
                                      )}
                                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                    >
                                      <ExternalLink
                                        size={13}
                                        aria-hidden="true"
                                      />
                                      <span className="hidden xl:inline">
                                        {t('devices.unified.openInDevice')}
                                      </span>
                                    </button>

                                    {canDelete && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setConfirmDeleteId(entry.entryId)
                                        }
                                        title={t('devices.browser.delete')}
                                        aria-label={t('devices.browser.delete')}
                                        className="inline-flex items-center justify-center p-1.5 rounded-lg border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:border-[var(--fmkal-accent-danger)]/40 transition-colors cursor-pointer"
                                      >
                                        <Trash2 size={13} aria-hidden="true" />
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Footer Item Count */}
                <div className="flex items-center justify-between px-4 py-2.5 border-t border-[var(--fmkal-surface-divider)] bg-[var(--fmkal-surface-input)]/50 text-[11px] text-[var(--fmkal-text-muted)]">
                  <span>
                    {t('devices.unified.itemCount', { count: entries.length })}
                  </span>
                </div>
              </>
            )}
          </AmbientGlowCard>
        </>
      )}

      {/* Device File Browser Modal */}
      {browserTarget && (
        <DeviceFileBrowserModal
          device={browserTarget.device}
          root={browserTarget.root}
          onOperationQueued={() => setOpsRefreshSignal((n) => n + 1)}
          onClose={() => {
            setBrowserTarget(null);
            setOpsRefreshSignal((n) => n + 1);
            void loadData(true);
          }}
        />
      )}

      {/* Remote Media Preview Lightbox */}
      {previewEntry && (
        <DeviceMediaPreviewModal
          deviceId={previewEntry.deviceId}
          deviceName={previewEntry.deviceName}
          rootId={previewEntry.rootId}
          relativePath={previewEntry.relativePath}
          fileName={previewEntry.name}
          onClose={() => setPreviewEntry(null)}
        />
      )}

      {/* Remote Device File Share Modal */}
      {shareEntry && (
        <DeviceShareModal
          deviceId={shareEntry.deviceId}
          deviceName={shareEntry.deviceName}
          rootId={shareEntry.rootId}
          relativePath={shareEntry.relativePath}
          fileName={shareEntry.name}
          onClose={() => setShareEntry(null)}
        />
      )}
    </div>
  );
}
