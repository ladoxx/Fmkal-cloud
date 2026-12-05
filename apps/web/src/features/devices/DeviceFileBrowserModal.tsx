import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowUp,
  Check,
  ChevronRight,
  Download,
  Eye,
  File,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { DeviceStatus, UserRole } from '@fmkal/shared';
import type {
  DeviceAllowedRootDto,
  DeviceBrowseResponse,
  DeviceFileEntryDto,
  P2PDeviceStatusDto,
  StorageDeviceDto,
} from '@fmkal/shared';
import { GlassButton, GlassInput, useToast } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  browseDeviceRoot,
  deleteFromDeviceRoot,
  downloadFromDeviceRoot,
  getDeviceP2PStatus,
  mkdirInDeviceRoot,
  moveInDeviceRoot,
  uploadToDeviceRoot,
} from './devicesApi';
import {
  DeviceMediaPreviewModal,
  isPreviewableDeviceFile,
} from './DeviceMediaPreviewModal';
import { DeviceShareModal } from './DeviceShareModal';

export interface DeviceFileBrowserModalProps {
  readonly device: StorageDeviceDto;
  readonly root: DeviceAllowedRootDto;
  readonly onClose: () => void;
  readonly onOperationQueued?: () => void;
}

interface UploadProgressState {
  readonly currentIndex: number;
  readonly total: number;
  readonly currentFileName: string;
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
  fallbackIso: string | null | undefined,
  locale: string,
): string {
  const numericMs = mtimeMs ? Number(mtimeMs) : Number.NaN;
  const date =
    Number.isFinite(numericMs) && numericMs > 0
      ? new Date(numericMs)
      : fallbackIso
        ? new Date(fallbackIso)
        : null;

  if (!date || Number.isNaN(date.getTime())) {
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

function normalizeRelativePath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0)
    .join('/');
}

function joinRelativePath(base: string, name: string): string {
  const cleanBase = normalizeRelativePath(base);
  const cleanName = name.trim().replace(/^\/+|\/+$/g, '');
  return cleanBase ? `${cleanBase}/${cleanName}` : cleanName;
}

function parentRelativePath(relPath: string): string {
  const normalized = normalizeRelativePath(relPath);
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : '';
}

export function DeviceFileBrowserModal({
  device,
  root,
  onClose,
  onOperationQueued,
}: DeviceFileBrowserModalProps) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const titleId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const backdropPressedRef = useRef<boolean>(false);

  const isDemo = user?.role === UserRole.DEMO;

  const [currentPath, setCurrentPath] = useState<string>('');
  const [browseData, setBrowseData] = useState<DeviceBrowseResponse | null>(
    null,
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // New folder inline form
  const [newFolderOpen, setNewFolderOpen] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [creatingFolder, setCreatingFolder] = useState<boolean>(false);

  // Sequential upload progress
  const [uploadProgress, setUploadProgress] =
    useState<UploadProgressState | null>(null);

  // Inline rename state
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [renamingBusy, setRenamingBusy] = useState<boolean>(false);

  // Inline delete confirmation state
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(
    null,
  );
  const [deletingPath, setDeletingPath] = useState<string | null>(null);

  // Download tracking
  const [downloadingPath, setDownloadingPath] = useState<string | null>(null);

  // Media preview & public share modals
  const [previewEntry, setPreviewEntry] = useState<DeviceFileEntryDto | null>(
    null,
  );
  const [shareEntry, setShareEntry] = useState<DeviceFileEntryDto | null>(null);

  // Background P2P / E2E status
  const [p2pStatus, setP2pStatus] = useState<P2PDeviceStatusDto | null>(null);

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

  const loadDirectory = useCallback(
    async (targetPath: string, isManualRefresh = false): Promise<void> => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorBanner(null);
      try {
        const res = await browseDeviceRoot(device.id, root.id, targetPath);
        setBrowseData(res);
      } catch (error: unknown) {
        setErrorBanner(resolveError(error));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [device.id, root.id, resolveError],
  );

  useEffect(() => {
    setRenamingPath(null);
    setConfirmDeletePath(null);
    setNewFolderOpen(false);
    setNewFolderName('');
    void loadDirectory(currentPath, false);
  }, [currentPath, loadDirectory]);

  // Fetch P2P / E2E transport status in the background when opening an online device
  useEffect(() => {
    if (device.status !== DeviceStatus.ONLINE) {
      setP2pStatus(null);
      return;
    }

    let cancelled = false;
    void getDeviceP2PStatus(device.id)
      .then((status) => {
        if (!cancelled) {
          setP2pStatus(status);
        }
      })
      .catch(() => {
        // Non-blocking background status check
      });

    return () => {
      cancelled = true;
    };
  }, [device.id, device.status]);

  // Escape key closes active inline edit first, otherwise closes modal
  useEffect(() => {
    if (previewEntry || shareEntry) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      if (renamingPath) {
        setRenamingPath(null);
        setRenameValue('');
        return;
      }
      if (confirmDeletePath) {
        setConfirmDeletePath(null);
        return;
      }
      if (newFolderOpen) {
        setNewFolderOpen(false);
        setNewFolderName('');
        return;
      }
      if (!uploadProgress) {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    previewEntry,
    shareEntry,
    renamingPath,
    confirmDeletePath,
    newFolderOpen,
    uploadProgress,
    onClose,
  ]);

  const effectiveIsOnline = browseData
    ? browseData.isOnline
    : device.status === DeviceStatus.ONLINE;
  const effectiveIsReadOnly = browseData ? browseData.isReadOnly : root.isReadOnly;
  const effectiveRootLabel = browseData?.rootLabel || root.label;
  const canMutate =
    !effectiveIsReadOnly &&
    !isDemo &&
    device.status !== DeviceStatus.REVOKED;
  const canUpload = effectiveIsOnline && canMutate;

  const uploadDisabledReason = useMemo((): string | undefined => {
    if (canUpload) {
      return undefined;
    }
    if (isDemo) {
      return t('devices.demoRestricted');
    }
    if (!effectiveIsOnline) {
      return t('devices.browser.disabledOffline');
    }
    if (effectiveIsReadOnly) {
      return t('devices.browser.disabledReadOnly');
    }
    return undefined;
  }, [canUpload, isDemo, effectiveIsOnline, effectiveIsReadOnly, t]);

  const mutateDisabledReason = useMemo((): string | undefined => {
    if (canMutate) {
      return undefined;
    }
    if (isDemo) {
      return t('devices.demoRestricted');
    }
    if (effectiveIsReadOnly) {
      return t('devices.browser.disabledReadOnly');
    }
    return undefined;
  }, [canMutate, isDemo, effectiveIsReadOnly, t]);

  const breadcrumbs = useMemo(() => {
    const normalized = normalizeRelativePath(currentPath);
    if (!normalized) {
      return [];
    }
    const parts = normalized.split('/');
    return parts.map((name, index) => ({
      name,
      path: parts.slice(0, index + 1).join('/'),
    }));
  }, [currentPath]);

  const sortedEntries = useMemo(() => {
    const raw = browseData?.entries ?? [];
    return [...raw].sort((a, b) => {
      if (a.isDir !== b.isDir) {
        return a.isDir ? -1 : 1;
      }
      return a.name.localeCompare(b.name, i18n.language, {
        sensitivity: 'base',
        numeric: true,
      });
    });
  }, [browseData?.entries, i18n.language]);

  const counts = useMemo(() => {
    let folders = 0;
    let files = 0;
    for (const entry of sortedEntries) {
      if (entry.isDir) {
        folders += 1;
      } else {
        files += 1;
      }
    }
    return { folders, files };
  }, [sortedEntries]);

  const handleNavigate = (targetPath: string): void => {
    const normalized = normalizeRelativePath(targetPath);
    if (normalized === currentPath) {
      return;
    }
    setCurrentPath(normalized);
  };

  const handleGoUp = (): void => {
    if (!currentPath) {
      return;
    }
    setCurrentPath(parentRelativePath(currentPath));
  };

  const handleCreateFolder = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || !canMutate) {
      return;
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      setErrorBanner(t('devices.browser.invalidName'));
      return;
    }

    setCreatingFolder(true);
    setErrorBanner(null);
    try {
      const targetPath = joinRelativePath(currentPath, trimmed);
      const res = await mkdirInDeviceRoot(device.id, root.id, targetPath);
      setNewFolderName('');
      setNewFolderOpen(false);
      if (res.queued) {
        showToast('info', t('devices.operations.queuedNotice'));
        onOperationQueued?.();
      } else {
        showToast('success', t('devices.browser.folderCreated'));
      }
      await loadDirectory(currentPath, true);
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleUploadFilesChange = async (
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const fileList = event.target.files;
    if (!fileList || fileList.length === 0 || !canUpload) {
      return;
    }

    const files = Array.from(fileList);
    // Reset input so selecting the same file again triggers onChange
    event.target.value = '';

    setErrorBanner(null);
    let successCount = 0;
    let lastError: string | null = null;

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      setUploadProgress({
        currentIndex: i + 1,
        total: files.length,
        currentFileName: file.name,
      });

      try {
        await uploadToDeviceRoot(device.id, root.id, currentPath, file);
        successCount += 1;
      } catch (error: unknown) {
        lastError = resolveError(error);
      }
    }

    setUploadProgress(null);

    if (successCount > 0) {
      showToast(
        'success',
        t('devices.browser.uploadSuccess', { count: successCount }),
      );
      await loadDirectory(currentPath, true);
    }
    if (lastError) {
      setErrorBanner(lastError);
      showToast('error', lastError);
    }
  };

  const handleDownload = async (entry: DeviceFileEntryDto): Promise<void> => {
    if (entry.isDir || !effectiveIsOnline || downloadingPath) {
      return;
    }
    setDownloadingPath(entry.relativePath);
    setErrorBanner(null);
    try {
      await downloadFromDeviceRoot(
        device.id,
        root.id,
        entry.relativePath,
        entry.name,
      );
      showToast('success', t('devices.browser.downloadStarted'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setDownloadingPath(null);
    }
  };

  const handleStartRename = (entry: DeviceFileEntryDto): void => {
    if (!canMutate) {
      return;
    }
    setConfirmDeletePath(null);
    setRenamingPath(entry.relativePath);
    setRenameValue(entry.name);
  };

  const handleCancelRename = (): void => {
    setRenamingPath(null);
    setRenameValue('');
  };

  const handleSubmitRename = async (
    event: FormEvent<HTMLFormElement>,
    entry: DeviceFileEntryDto,
  ): Promise<void> => {
    event.preventDefault();
    if (!canMutate) {
      return;
    }
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === entry.name) {
      handleCancelRename();
      return;
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      setErrorBanner(t('devices.browser.invalidName'));
      return;
    }

    const parent = parentRelativePath(entry.relativePath);
    const toPath = joinRelativePath(parent, trimmed);

    setRenamingBusy(true);
    setErrorBanner(null);
    try {
      const res = await moveInDeviceRoot(
        device.id,
        root.id,
        entry.relativePath,
        toPath,
      );
      setRenamingPath(null);
      setRenameValue('');
      if (res.queued) {
        showToast('info', t('devices.operations.queuedNotice'));
        onOperationQueued?.();
      } else {
        showToast('success', t('devices.browser.renamedSuccess'));
      }
      await loadDirectory(currentPath, true);
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setRenamingBusy(false);
    }
  };

  const handleConfirmDelete = async (
    entry: DeviceFileEntryDto,
  ): Promise<void> => {
    if (!canMutate) {
      return;
    }
    setDeletingPath(entry.relativePath);
    setErrorBanner(null);
    try {
      const res = await deleteFromDeviceRoot(
        device.id,
        root.id,
        entry.relativePath,
      );
      setConfirmDeletePath(null);
      if (res.queued) {
        showToast('info', t('devices.operations.queuedNotice'));
        onOperationQueued?.();
      } else {
        showToast('success', t('devices.browser.deletedSuccess'));
      }
      await loadDirectory(currentPath, true);
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setDeletingPath(null);
    }
  };

  const handleBackdropPointerDown = (
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    backdropPressedRef.current = event.target === event.currentTarget;
  };

  const handleBackdropPointerUp = (
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    if (
      backdropPressedRef.current &&
      event.target === event.currentTarget &&
      !uploadProgress
    ) {
      onClose();
    }
    backdropPressedRef.current = false;
  };

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-2.5 sm:p-5 bg-[var(--fmkal-bg-backdrop)] backdrop-blur-md overscroll-contain"
      onPointerDown={handleBackdropPointerDown}
      onPointerUp={handleBackdropPointerUp}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-5xl h-[85dvh] flex flex-col rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)] shadow-[var(--fmkal-shadow-modal)] overflow-hidden overscroll-contain"
        style={{
          backdropFilter: 'blur(var(--fmkal-blur-modal)) saturate(160%)',
          WebkitBackdropFilter: 'blur(var(--fmkal-blur-modal)) saturate(160%)',
        }}
      >
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-[var(--fmkal-surface-divider)] shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]">
              <FolderOpen size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <h2
                  id={titleId}
                  className="text-base sm:text-lg font-semibold text-[var(--fmkal-text-primary)] truncate"
                >
                  {device.name}
                  <span className="mx-1.5 text-[var(--fmkal-text-muted)] font-normal">
                    /
                  </span>
                  <span className="text-[var(--fmkal-accent-electric)]">
                    {effectiveRootLabel}
                  </span>
                </h2>

                {/* Online / Offline Status Pill */}
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${
                    effectiveIsOnline
                      ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/40 text-[var(--fmkal-accent-emerald)]'
                      : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-muted)]'
                  }`}
                >
                  {effectiveIsOnline ? (
                    <Wifi size={11} aria-hidden="true" />
                  ) : (
                    <WifiOff size={11} aria-hidden="true" />
                  )}
                  {effectiveIsOnline
                    ? t('devices.statusOnline')
                    : t('devices.statusOffline')}
                </span>

                {/* E2E Encrypted Transport Pill */}
                {effectiveIsOnline && p2pStatus?.e2eSupported && (
                  <span
                    title={
                      p2pStatus.stunEndpoint
                        ? t('devices.p2p.stunTooltip', {
                            endpoint: p2pStatus.stunEndpoint,
                          })
                        : t('devices.p2p.e2eEncryptedTooltip')
                    }
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]/35 text-[var(--fmkal-accent-electric)] shrink-0"
                  >
                    <ShieldCheck size={11} aria-hidden="true" />
                    {t('devices.p2p.e2eEncryptedBadge')}
                  </span>
                )}

                {/* Read-Only Badge */}
                {effectiveIsReadOnly && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border bg-[var(--fmkal-accent-warning-soft)] border-[var(--fmkal-accent-warning)]/35 text-[var(--fmkal-accent-warning)] shrink-0">
                    <Lock size={10} aria-hidden="true" />
                    {t('devices.readOnly')}
                  </span>
                )}
              </div>

              <p
                className="text-xs font-mono text-[var(--fmkal-text-muted)] truncate mt-0.5"
                title={root.localPath}
              >
                {root.localPath}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <GlassButton
              variant="glass"
              size="sm"
              loading={refreshing}
              disabled={loading || Boolean(uploadProgress)}
              onClick={() => void loadDirectory(currentPath, true)}
              leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            >
              <span className="hidden sm:inline">{t('devices.refresh')}</span>
            </GlassButton>

            <button
              type="button"
              onClick={onClose}
              disabled={Boolean(uploadProgress)}
              aria-label={t('common.close')}
              className="w-8 h-8 rounded-xl inline-flex items-center justify-center border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Breadcrumb + Toolbar */}
        <div className="flex flex-col gap-2.5 px-4 sm:px-5 py-3 border-b border-[var(--fmkal-surface-divider)] bg-[var(--fmkal-surface-input)]/60 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            {/* Breadcrumb Bar */}
            <nav
              aria-label={t('devices.browser.breadcrumbsLabel')}
              className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto py-0.5"
            >
              {currentPath && (
                <button
                  type="button"
                  onClick={handleGoUp}
                  title={t('devices.browser.upOneLevel')}
                  aria-label={t('devices.browser.upOneLevel')}
                  className="p-1.5 mr-1 rounded-lg border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer shrink-0"
                >
                  <ArrowUp size={13} aria-hidden="true" />
                </button>
              )}

              <button
                type="button"
                onClick={() => handleNavigate('')}
                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                  breadcrumbs.length === 0
                    ? 'bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] border border-[var(--fmkal-accent-electric)]/30'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
                }`}
              >
                <HardDrive size={12} aria-hidden="true" />
                <span>{effectiveRootLabel}</span>
              </button>

              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <div
                    key={crumb.path}
                    className="flex items-center gap-1 shrink-0"
                  >
                    <ChevronRight
                      size={13}
                      className="text-[var(--fmkal-text-muted)]"
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      onClick={() => handleNavigate(crumb.path)}
                      className={`px-2 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer max-w-[180px] truncate ${
                        isLast
                          ? 'bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] border border-[var(--fmkal-accent-electric)]/30'
                          : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
                      }`}
                      title={crumb.name}
                    >
                      {crumb.name}
                    </button>
                  </div>
                );
              })}
            </nav>

            {/* Action Toolbar */}
            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => void handleUploadFilesChange(e)}
                disabled={!canUpload || Boolean(uploadProgress)}
              />

              <GlassButton
                variant="primary"
                size="sm"
                disabled={!canUpload || Boolean(uploadProgress)}
                title={uploadDisabledReason}
                onClick={() => fileInputRef.current?.click()}
                leftIcon={<Upload size={14} aria-hidden="true" />}
              >
                {t('devices.browser.uploadFiles')}
              </GlassButton>

              <GlassButton
                variant="glass"
                size="sm"
                disabled={!canMutate || Boolean(uploadProgress)}
                title={mutateDisabledReason}
                onClick={() => {
                  setNewFolderOpen((prev) => !prev);
                  setNewFolderName('');
                }}
                leftIcon={
                  newFolderOpen ? (
                    <X size={14} aria-hidden="true" />
                  ) : (
                    <FolderPlus size={14} aria-hidden="true" />
                  )
                }
              >
                {newFolderOpen
                  ? t('common.cancel')
                  : t('devices.browser.newFolder')}
              </GlassButton>
            </div>
          </div>

          {/* Inline New Folder Form */}
          {newFolderOpen && canMutate && (
            <form
              onSubmit={(e) => void handleCreateFolder(e)}
              className="flex flex-wrap items-center gap-2 pt-1"
            >
              <GlassInput
                size="sm"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder={t('devices.browser.newFolderPlaceholder')}
                aria-label={t('devices.browser.newFolder')}
                containerClassName="flex-1 min-w-[200px]"
                autoFocus
                required
              />
              <GlassButton
                type="submit"
                variant="emerald"
                size="sm"
                loading={creatingFolder}
                disabled={!newFolderName.trim()}
                leftIcon={<Check size={14} aria-hidden="true" />}
              >
                {t('devices.browser.createFolder')}
              </GlassButton>
            </form>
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
                    {t('devices.browser.uploadingFile', {
                      current: uploadProgress.currentIndex,
                      total: uploadProgress.total,
                      name: uploadProgress.currentFileName,
                    })}
                  </span>
                </span>
                <span className="font-mono text-[11px] text-[var(--fmkal-text-secondary)] shrink-0">
                  {Math.round(
                    (uploadProgress.currentIndex / uploadProgress.total) * 100,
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

        {/* Offline / Error Banners */}
        {(!effectiveIsOnline || errorBanner) && (
          <div className="flex flex-col gap-2 px-4 sm:px-5 pt-3 shrink-0">
            {!effectiveIsOnline && (
              <div className="flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-xs text-[var(--fmkal-text-primary)]">
                <WifiOff
                  size={15}
                  className="text-[var(--fmkal-accent-warning)] shrink-0"
                  aria-hidden="true"
                />
                <span>{t('devices.browser.offlineBanner')}</span>
              </div>
            )}

            {errorBanner && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-text-primary)]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle
                    size={15}
                    className="text-[var(--fmkal-accent-danger)] shrink-0"
                    aria-hidden="true"
                  />
                  <span className="truncate">{errorBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorBanner(null)}
                  aria-label={t('common.close')}
                  className="text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer shrink-0"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Main File List Area */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5 py-3">
          {loading ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-[var(--fmkal-text-secondary)]">
              <Loader2
                size={28}
                className="animate-spin text-[var(--fmkal-accent-electric)]"
                aria-hidden="true"
              />
              <span className="text-sm">{t('common.loading')}</span>
            </div>
          ) : sortedEntries.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-3 py-10">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-muted)]">
                <Folder size={26} aria-hidden="true" />
              </div>
              <div>
                <p className="text-sm font-medium text-[var(--fmkal-text-primary)]">
                  {t('devices.browser.emptyFolder')}
                </p>
                <p className="text-xs text-[var(--fmkal-text-muted)] mt-1">
                  {canMutate
                    ? t('devices.browser.emptyFolderHint')
                    : t('devices.browser.emptyFolderReadOnlyHint')}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--fmkal-surface-divider)] text-[11px] font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] bg-[var(--fmkal-surface-input)]/70">
                      <th className="py-2.5 pl-3.5 pr-3">
                        {t('devices.browser.colName')}
                      </th>
                      <th className="py-2.5 px-3 w-28 hidden sm:table-cell">
                        {t('devices.browser.colSize')}
                      </th>
                      <th className="py-2.5 px-3 w-44 hidden md:table-cell">
                        {t('devices.browser.colModified')}
                      </th>
                      <th className="py-2.5 pl-3 pr-3.5 text-right w-44">
                        {t('devices.browser.colActions')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {sortedEntries.map((entry) => {
                      const isRenaming = renamingPath === entry.relativePath;
                      const isConfirmingDelete =
                        confirmDeletePath === entry.relativePath;
                      const isDeleting = deletingPath === entry.relativePath;
                      const isDownloading =
                        downloadingPath === entry.relativePath;

                      return (
                        <tr
                          key={entry.relativePath}
                          className="group hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors"
                        >
                          {/* Name Cell */}
                          <td className="py-2.5 pl-3.5 pr-3 min-w-0">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border ${
                                  entry.isDir
                                    ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]'
                                    : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]'
                                }`}
                              >
                                {entry.isDir ? (
                                  <Folder size={15} aria-hidden="true" />
                                ) : (
                                  <File size={15} aria-hidden="true" />
                                )}
                              </span>

                              {isRenaming ? (
                                <form
                                  onSubmit={(e) =>
                                    void handleSubmitRename(e, entry)
                                  }
                                  className="flex items-center gap-1.5 flex-1 min-w-0"
                                >
                                  <GlassInput
                                    size="sm"
                                    value={renameValue}
                                    onChange={(e) =>
                                      setRenameValue(e.target.value)
                                    }
                                    aria-label={t('devices.browser.rename')}
                                    containerClassName="flex-1 min-w-[140px]"
                                    autoFocus
                                  />
                                  <GlassButton
                                    type="submit"
                                    variant="emerald"
                                    size="sm"
                                    loading={renamingBusy}
                                    aria-label={t('common.save')}
                                  >
                                    <Check size={13} aria-hidden="true" />
                                  </GlassButton>
                                  <GlassButton
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={handleCancelRename}
                                    aria-label={t('common.cancel')}
                                  >
                                    <X size={13} aria-hidden="true" />
                                  </GlassButton>
                                </form>
                              ) : (
                                <div className="min-w-0 flex-1">
                                  {entry.isDir ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleNavigate(entry.relativePath)
                                      }
                                      className="text-sm font-medium text-[var(--fmkal-text-primary)] hover:text-[var(--fmkal-accent-electric)] transition-colors truncate block max-w-full text-left cursor-pointer"
                                      title={entry.name}
                                    >
                                      {entry.name}
                                    </button>
                                  ) : (
                                    <span
                                      className="text-sm text-[var(--fmkal-text-primary)] truncate block"
                                      title={entry.name}
                                    >
                                      {entry.name}
                                    </span>
                                  )}
                                  <div className="flex items-center gap-2 text-[11px] text-[var(--fmkal-text-muted)] sm:hidden mt-0.5">
                                    <span>
                                      {entry.isDir
                                        ? t('devices.browser.folderType')
                                        : formatBytes(entry.sizeBytes)}
                                    </span>
                                    <span>•</span>
                                    <span>
                                      {formatEntryDate(
                                        entry.mtimeMs,
                                        entry.updatedAt,
                                        i18n.language,
                                      )}
                                    </span>
                                  </div>
                                </div>
                              )}
                            </div>
                          </td>

                          {/* Size Cell */}
                          <td className="py-2.5 px-3 text-xs font-mono text-[var(--fmkal-text-secondary)] whitespace-nowrap hidden sm:table-cell">
                            {entry.isDir ? '—' : formatBytes(entry.sizeBytes)}
                          </td>

                          {/* Modified Cell */}
                          <td className="py-2.5 px-3 text-xs text-[var(--fmkal-text-muted)] whitespace-nowrap hidden md:table-cell">
                            {formatEntryDate(
                              entry.mtimeMs,
                              entry.updatedAt,
                              i18n.language,
                            )}
                          </td>

                          {/* Actions Cell */}
                          <td className="py-2.5 pl-3 pr-3.5 text-right whitespace-nowrap">
                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center justify-end gap-1.5">
                                <GlassButton
                                  variant="danger"
                                  size="sm"
                                  loading={isDeleting}
                                  onClick={() => void handleConfirmDelete(entry)}
                                >
                                  {t('devices.browser.confirmDelete')}
                                </GlassButton>
                                <GlassButton
                                  variant="ghost"
                                  size="sm"
                                  disabled={isDeleting}
                                  onClick={() => setConfirmDeletePath(null)}
                                >
                                  {t('common.cancel')}
                                </GlassButton>
                              </div>
                            ) : (
                              <div className="inline-flex items-center justify-end gap-1">
                                {!entry.isDir &&
                                  effectiveIsOnline &&
                                  isPreviewableDeviceFile(entry.name) && (
                                    <button
                                      type="button"
                                      onClick={() => setPreviewEntry(entry)}
                                      title={t('devices.preview.button')}
                                      aria-label={t('devices.preview.button')}
                                      className="p-1.5 rounded-lg border border-transparent text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-accent-electric-soft)] hover:border-[var(--fmkal-accent-electric)]/30 transition-colors cursor-pointer"
                                    >
                                      <Eye size={14} aria-hidden="true" />
                                    </button>
                                  )}

                                {!entry.isDir && !isDemo && (
                                  <button
                                    type="button"
                                    onClick={() => setShareEntry(entry)}
                                    title={t('devices.share.button')}
                                    aria-label={t('devices.share.button')}
                                    className="p-1.5 rounded-lg border border-transparent text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-emerald)] hover:bg-[var(--fmkal-accent-emerald-soft)] hover:border-[var(--fmkal-accent-emerald)]/30 transition-colors cursor-pointer"
                                  >
                                    <Share2 size={14} aria-hidden="true" />
                                  </button>
                                )}

                                {!entry.isDir && (
                                  <button
                                    type="button"
                                    disabled={
                                      !effectiveIsOnline ||
                                      Boolean(downloadingPath)
                                    }
                                    onClick={() => void handleDownload(entry)}
                                    title={
                                      effectiveIsOnline
                                        ? t('devices.browser.download')
                                        : t('devices.browser.disabledOffline')
                                    }
                                    aria-label={t('devices.browser.download')}
                                    className="p-1.5 rounded-lg border border-transparent text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-accent-electric-soft)] hover:border-[var(--fmkal-accent-electric)]/30 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                                  >
                                    {isDownloading ? (
                                      <Loader2
                                        size={14}
                                        className="animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <Download size={14} aria-hidden="true" />
                                    )}
                                  </button>
                                )}

                                {canMutate && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => handleStartRename(entry)}
                                      title={t('devices.browser.rename')}
                                      aria-label={t('devices.browser.rename')}
                                      className="p-1.5 rounded-lg border border-transparent text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-input)] hover:border-[var(--fmkal-border-glass)] transition-colors cursor-pointer"
                                    >
                                      <Pencil size={14} aria-hidden="true" />
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRenamingPath(null);
                                        setConfirmDeletePath(
                                          entry.relativePath,
                                        );
                                      }}
                                      title={t('devices.browser.delete')}
                                      aria-label={t('devices.browser.delete')}
                                      className="p-1.5 rounded-lg border border-transparent text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] hover:border-[var(--fmkal-accent-danger)]/30 transition-colors cursor-pointer"
                                    >
                                      <Trash2 size={14} aria-hidden="true" />
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer Status Bar */}
        <footer className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-2.5 border-t border-[var(--fmkal-surface-divider)] bg-[var(--fmkal-surface-input)]/50 text-xs text-[var(--fmkal-text-muted)] shrink-0">
          <span>
            {t('devices.browser.itemSummary', {
              folders: counts.folders,
              files: counts.files,
            })}
          </span>
          <span className="font-mono truncate max-w-full sm:max-w-[55%]">
            /{currentPath}
          </span>
        </footer>
      </div>

      {previewEntry && (
        <DeviceMediaPreviewModal
          deviceId={device.id}
          deviceName={device.name}
          rootId={root.id}
          relativePath={previewEntry.relativePath}
          fileName={previewEntry.name}
          onClose={() => setPreviewEntry(null)}
        />
      )}

      {shareEntry && (
        <DeviceShareModal
          deviceId={device.id}
          deviceName={device.name}
          rootId={root.id}
          relativePath={shareEntry.relativePath}
          fileName={shareEntry.name}
          onClose={() => setShareEntry(null)}
        />
      )}
    </div>,
    document.body,
  );
}
