import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Ban,
  Box,
  Check,
  Clock,
  Copy,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Laptop,
  Lock,
  Monitor,
  Pencil,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Unlock,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import {
  DeviceStatus,
  DeviceStorageMode,
  UserRole,
} from '@fmkal/shared';
import type {
  CreatePairingCodeResponse,
  DeviceAllowedRootDto,
  StorageDeviceDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassCardSkeletonGrid,
  GlassInput,
  useToast,
} from '../../design-system';
import type { AmbientGlowVariant } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  addDeviceRoot,
  createPairingCode,
  deleteDevice,
  deleteDeviceRoot,
  listDevices,
  revokeDevice,
  updateDevice,
  updateDeviceRoot,
} from './devicesApi';
import { DeviceFileBrowserModal } from './DeviceFileBrowserModal';
import { BrowserFoldersPanel } from './BrowserFoldersPanel';
import { ConnectionGuidesPanel } from './ConnectionGuidesPanel';
import { TailscaleWebDavPanel } from './TailscaleWebDavPanel';
import { FolderSyncPanel } from './FolderSyncPanel';
import { PendingOperationsPanel } from './PendingOperationsPanel';
import { probeDeviceP2PConnection } from './p2pClient';
import type { P2PProbeResult } from './p2pClient';

interface AddFolderFormState {
  readonly open: boolean;
  readonly label: string;
  readonly localPath: string;
  readonly isReadOnly: boolean;
}

type ConfirmAction =
  | { readonly type: 'revoke'; readonly device: StorageDeviceDto }
  | { readonly type: 'delete'; readonly device: StorageDeviceDto };

type AgentPlatform = 'windows' | 'linux' | 'macos' | 'docker';
type PairingCopyKey = 'code' | 'install' | 'pair' | 'folder';

interface PlatformTabDef {
  readonly id: AgentPlatform;
  readonly label: string;
}

const AGENT_PLATFORMS: readonly PlatformTabDef[] = [
  { id: 'windows', label: 'Windows' },
  { id: 'linux', label: 'Linux / Raspberry Pi' },
  { id: 'macos', label: 'macOS' },
  { id: 'docker', label: 'Docker' },
];

function detectDefaultPlatform(): AgentPlatform {
  if (typeof navigator === 'undefined') {
    return 'windows';
  }
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) {
    return 'macos';
  }
  if (ua.includes('linux')) {
    return 'linux';
  }
  return 'windows';
}

function getPlatformCommands(
  platform: AgentPlatform,
  code: string,
  serverOrigin: string,
): {
  readonly install: string;
  readonly pair: string;
  readonly folder: string;
} {
  switch (platform) {
    case 'windows':
      return {
        install:
          'powershell -ExecutionPolicy Bypass -File .\\apps\\agent\\packaging\\windows\\install-windows.ps1',
        pair: `fmkal-agent pair ${code} --server ${serverOrigin} --name "My Windows PC"`,
        folder:
          'fmkal-agent add-folder D:\\FMKAL --label "Storage"\nfmkal-agent start',
      };
    case 'linux':
      return {
        install: 'bash ./apps/agent/packaging/linux/install-linux.sh',
        pair: `fmkal-agent pair ${code} --server ${serverOrigin} --name "My Linux / Pi"`,
        folder:
          'fmkal-agent add-folder /mnt/storage --label "Storage"\nsystemctl --user restart fmkal-agent',
      };
    case 'macos':
      return {
        install: 'bash ./apps/agent/packaging/macos/install-macos.sh',
        pair: `fmkal-agent pair ${code} --server ${serverOrigin} --name "My Mac"`,
        folder:
          'fmkal-agent add-folder ~/FMKAL --label "Storage"\nfmkal-agent start',
      };
    case 'docker':
      return {
        install:
          'docker compose -f apps/agent/packaging/docker/docker-compose.agent.yml build',
        pair: `docker compose -f apps/agent/packaging/docker/docker-compose.agent.yml run --rm fmkal-agent pair ${code} --server ${serverOrigin} --name "Docker Agent"`,
        folder:
          'docker compose -f apps/agent/packaging/docker/docker-compose.agent.yml run --rm fmkal-agent add-folder /data --label "Storage"\ndocker compose -f apps/agent/packaging/docker/docker-compose.agent.yml up -d',
      };
  }
}

function renderPlatformIcon(platform: AgentPlatform) {
  switch (platform) {
    case 'windows':
      return <Monitor size={14} aria-hidden="true" />;
    case 'linux':
      return <Server size={14} aria-hidden="true" />;
    case 'macos':
      return <Laptop size={14} aria-hidden="true" />;
    case 'docker':
      return <Box size={14} aria-hidden="true" />;
  }
}

const STORAGE_MODES: readonly DeviceStorageMode[] = [
  DeviceStorageMode.DEVICE_ONLY,
  DeviceStorageMode.DISTRIBUTED,
  DeviceStorageMode.SYNC,
];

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

function formatDateTime(iso: string | null | undefined, locale: string): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(locale, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatTimeOnly(iso: string | null | undefined, locale: string): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getDeviceGlow(status: DeviceStatus): AmbientGlowVariant {
  switch (status) {
    case DeviceStatus.ONLINE:
      return 'emerald';
    case DeviceStatus.REVOKED:
      return 'crimson';
    default:
      return 'silver';
  }
}

function renderOsIcon(os: string) {
  const normalized = os.toLowerCase();
  if (normalized.includes('linux')) {
    return <Server size={18} aria-hidden="true" />;
  }
  if (normalized.includes('win')) {
    return <Monitor size={18} aria-hidden="true" />;
  }
  return <Laptop size={18} aria-hidden="true" />;
}

export function DevicesPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();
  const isDemo = user?.role === UserRole.DEMO;

  const [devices, setDevices] = useState<StorageDeviceDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [connectionTab, setConnectionTab] = useState<
    'all' | 'browser' | 'tailscale' | 'agent'
  >('all');
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Pairing Modal state
  const [pairingOpen, setPairingOpen] = useState<boolean>(false);
  const [pairingLoading, setPairingLoading] = useState<boolean>(false);
  const [pairingData, setPairingData] =
    useState<CreatePairingCodeResponse | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<PairingCopyKey | null>(null);
  const [selectedPlatform, setSelectedPlatform] = useState<AgentPlatform>(
    detectDefaultPlatform,
  );

  // Inline rename state
  const [editingDeviceId, setEditingDeviceId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');

  // Per-device busy tracking
  const [busyDeviceIds, setBusyDeviceIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [busyRootIds, setBusyRootIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // Per-device inline Add Folder form state
  const [addForms, setAddForms] = useState<Record<string, AddFolderFormState>>(
    {},
  );

  // Revoke / Delete confirmation modal state
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(
    null,
  );
  const [confirmBusy, setConfirmBusy] = useState<boolean>(false);

  // Remote file browser modal state
  const [browsingTarget, setBrowsingTarget] = useState<{
    readonly device: StorageDeviceDto;
    readonly root: DeviceAllowedRootDto;
  } | null>(null);
  const [opsRefreshSignal, setOpsRefreshSignal] = useState<number>(0);

  // Per-device P2P / E2E probe state
  const [p2pProbingIds, setP2pProbingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [p2pResults, setP2pResults] = useState<Record<string, P2PProbeResult>>(
    {},
  );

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

  const setDeviceBusy = useCallback((deviceId: string, busy: boolean): void => {
    setBusyDeviceIds((prev) => {
      const next = new Set(prev);
      if (busy) {
        next.add(deviceId);
      } else {
        next.delete(deviceId);
      }
      return next;
    });
  }, []);

  const setRootBusy = useCallback((rootId: string, busy: boolean): void => {
    setBusyRootIds((prev) => {
      const next = new Set(prev);
      if (busy) {
        next.add(rootId);
      } else {
        next.delete(rootId);
      }
      return next;
    });
  }, []);

  const replaceDevice = useCallback((updated: StorageDeviceDto): void => {
    setDevices((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item)),
    );
  }, []);

  const loadDevices = useCallback(
    async (isManualRefresh = false): Promise<void> => {
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setBannerError(null);
      try {
        const list = await listDevices();
        setDevices(list);
      } catch (error: unknown) {
        setBannerError(resolveError(error));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [resolveError],
  );

  useEffect(() => {
    void loadDevices(false);
  }, [loadDevices]);

  // Summary stats across non-revoked devices
  const summary = useMemo(() => {
    const activeDevices = devices.filter(
      (d) => d.status !== DeviceStatus.REVOKED,
    );
    const onlineCount = activeDevices.filter(
      (d) => d.status === DeviceStatus.ONLINE,
    ).length;

    let totalBytes = 0;
    let freeBytes = 0;
    for (const device of activeDevices) {
      const tb = device.totalBytes ? Number(device.totalBytes) : 0;
      const fb = device.freeBytes ? Number(device.freeBytes) : 0;
      if (Number.isFinite(tb) && tb > 0) {
        totalBytes += tb;
      }
      if (Number.isFinite(fb) && fb > 0) {
        freeBytes += fb;
      }
    }

    return {
      onlineCount,
      activeCount: activeDevices.length,
      totalCount: devices.length,
      totalBytes,
      freeBytes,
    };
  }, [devices]);

  // --- Pairing Modal Handlers ---
  const requestNewPairingCode = useCallback(async (): Promise<void> => {
    setPairingLoading(true);
    setPairingError(null);
    setCopiedKey(null);
    try {
      const res = await createPairingCode();
      setPairingData(res);
    } catch (error: unknown) {
      setPairingError(resolveError(error));
    } finally {
      setPairingLoading(false);
    }
  }, [resolveError]);

  const handleOpenPairingModal = (): void => {
    if (isDemo) {
      showToast('info', t('devices.demoRestricted'));
      return;
    }
    setPairingOpen(true);
    setPairingData(null);
    void requestNewPairingCode();
  };

  const serverOrigin =
    typeof window !== 'undefined'
      ? window.location.origin
      : 'https://cloud.fmkal.com';

  const platformCommands = useMemo(() => {
    if (!pairingData) {
      return null;
    }
    return getPlatformCommands(selectedPlatform, pairingData.code, serverOrigin);
  }, [pairingData, selectedPlatform, serverOrigin]);

  const handleCopyText = async (
    text: string,
    key: PairingCopyKey,
  ): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      showToast('success', t('common.copiedSuccess'));
      window.setTimeout(() => {
        setCopiedKey((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      showToast('error', t('common.errorGeneric'));
    }
  };

  // --- Device Mutation Handlers ---
  const handleStartRename = (device: StorageDeviceDto): void => {
    if (isDemo || device.status === DeviceStatus.REVOKED) {
      return;
    }
    setEditingDeviceId(device.id);
    setEditingName(device.name);
  };

  const handleCancelRename = (): void => {
    setEditingDeviceId(null);
    setEditingName('');
  };

  const handleSaveRename = async (
    event: FormEvent<HTMLFormElement>,
    device: StorageDeviceDto,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = editingName.trim();
    if (!trimmed || trimmed === device.name) {
      handleCancelRename();
      return;
    }
    setDeviceBusy(device.id, true);
    try {
      const updated = await updateDevice(device.id, { name: trimmed });
      replaceDevice(updated);
      setEditingDeviceId(null);
      setEditingName('');
      showToast('success', t('devices.deviceUpdated'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setDeviceBusy(device.id, false);
    }
  };

  const handleChangeStorageMode = async (
    device: StorageDeviceDto,
    mode: DeviceStorageMode,
  ): Promise<void> => {
    if (
      isDemo ||
      device.status === DeviceStatus.REVOKED ||
      device.storageMode === mode
    ) {
      return;
    }
    setDeviceBusy(device.id, true);
    try {
      const updated = await updateDevice(device.id, { storageMode: mode });
      replaceDevice(updated);
      showToast('success', t('devices.deviceUpdated'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setDeviceBusy(device.id, false);
    }
  };

  const handleConfirmAction = async (): Promise<void> => {
    if (!confirmAction) {
      return;
    }
    setConfirmBusy(true);
    try {
      if (confirmAction.type === 'revoke') {
        const updated = await revokeDevice(confirmAction.device.id);
        replaceDevice(updated);
        showToast('success', t('devices.deviceRevoked'));
      } else {
        await deleteDevice(confirmAction.device.id);
        setDevices((prev) =>
          prev.filter((item) => item.id !== confirmAction.device.id),
        );
        showToast('success', t('devices.deviceDeleted'));
      }
      setConfirmAction(null);
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setConfirmBusy(false);
    }
  };

  // --- Allowed Folder Root Handlers ---
  const getAddForm = (deviceId: string): AddFolderFormState =>
    addForms[deviceId] ?? {
      open: false,
      label: '',
      localPath: '',
      isReadOnly: false,
    };

  const updateAddForm = (
    deviceId: string,
    patch: Partial<AddFolderFormState>,
  ): void => {
    setAddForms((prev) => {
      const current = prev[deviceId] ?? {
        open: false,
        label: '',
        localPath: '',
        isReadOnly: false,
      };
      return {
        ...prev,
        [deviceId]: { ...current, ...patch },
      };
    });
  };

  const handleAddRoot = async (
    event: FormEvent<HTMLFormElement>,
    device: StorageDeviceDto,
  ): Promise<void> => {
    event.preventDefault();
    const form = getAddForm(device.id);
    const label = form.label.trim();
    const localPath = form.localPath.trim();
    if (!label || !localPath) {
      return;
    }
    setDeviceBusy(device.id, true);
    try {
      const updated = await addDeviceRoot(device.id, {
        label,
        localPath,
        isReadOnly: form.isReadOnly,
      });
      replaceDevice(updated);
      updateAddForm(device.id, {
        open: false,
        label: '',
        localPath: '',
        isReadOnly: false,
      });
      showToast('success', t('devices.folderAdded'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setDeviceBusy(device.id, false);
    }
  };

  const handleToggleRootReadOnly = async (
    device: StorageDeviceDto,
    root: DeviceAllowedRootDto,
  ): Promise<void> => {
    if (isDemo || device.status === DeviceStatus.REVOKED) {
      return;
    }
    setRootBusy(root.id, true);
    try {
      const updated = await updateDeviceRoot(device.id, root.id, {
        isReadOnly: !root.isReadOnly,
      });
      replaceDevice(updated);
      showToast('success', t('devices.folderUpdated'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setRootBusy(root.id, false);
    }
  };

  const handleToggleRootActive = async (
    device: StorageDeviceDto,
    root: DeviceAllowedRootDto,
  ): Promise<void> => {
    if (isDemo || device.status === DeviceStatus.REVOKED) {
      return;
    }
    setRootBusy(root.id, true);
    try {
      const updated = await updateDeviceRoot(device.id, root.id, {
        isActive: !root.isActive,
      });
      replaceDevice(updated);
      showToast('success', t('devices.folderUpdated'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setRootBusy(root.id, false);
    }
  };

  const handleDeleteRoot = async (
    device: StorageDeviceDto,
    root: DeviceAllowedRootDto,
  ): Promise<void> => {
    if (isDemo) {
      return;
    }
    setRootBusy(root.id, true);
    try {
      const updated = await deleteDeviceRoot(device.id, root.id);
      replaceDevice(updated);
      showToast('success', t('devices.folderDeleted'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setRootBusy(root.id, false);
    }
  };

  const handleProbeP2P = useCallback(async (deviceId: string): Promise<void> => {
    setP2pProbingIds((prev) => {
      const next = new Set(prev);
      next.add(deviceId);
      return next;
    });
    try {
      const result = await probeDeviceP2PConnection(deviceId);
      setP2pResults((prev) => ({
        ...prev,
        [deviceId]: result,
      }));
    } finally {
      setP2pProbingIds((prev) => {
        const next = new Set(prev);
        next.delete(deviceId);
        return next;
      });
    }
  }, []);

  const getStorageModeLabel = (mode: DeviceStorageMode): string => {
    switch (mode) {
      case DeviceStorageMode.DEVICE_ONLY:
        return t('devices.modeDeviceOnly');
      case DeviceStorageMode.DISTRIBUTED:
        return t('devices.modeDistributed');
      case DeviceStorageMode.SYNC:
        return t('devices.modeSync');
    }
  };

  const getStorageModeHint = (mode: DeviceStorageMode): string => {
    switch (mode) {
      case DeviceStorageMode.DEVICE_ONLY:
        return t('devices.modeDeviceOnlyHint');
      case DeviceStorageMode.DISTRIBUTED:
        return t('devices.modeDistributedHint');
      case DeviceStorageMode.SYNC:
        return t('devices.modeSyncHint');
    }
  };

  return (
    <div className="flex flex-col gap-5 md:gap-6">
      {/* Page Header */}
      <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex items-center justify-center w-11 h-11 rounded-2xl bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)] shrink-0">
              <Laptop size={22} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-xl md:text-2xl font-bold tracking-tight text-[var(--fmkal-text-primary)]">
                  {t('devices.title')}
                </h1>
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]">
                  FMKAL Cloud v
                  {typeof __FMKAL_APP_VERSION__ === 'string'
                    ? __FMKAL_APP_VERSION__
                    : '2.0.0.0'}
                </span>
              </div>
              <p className="mt-1 text-sm text-[var(--fmkal-text-secondary)]">
                {t('devices.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <GlassButton
              variant="glass"
              size="md"
              onClick={() => {
                void loadDevices(true);
                setOpsRefreshSignal((n) => n + 1);
              }}
              loading={refreshing}
              leftIcon={<RefreshCw size={15} aria-hidden="true" />}
            >
              {t('devices.refresh')}
            </GlassButton>

            <GlassButton
              variant="primary"
              size="md"
              onClick={handleOpenPairingModal}
              disabled={isDemo}
              title={isDemo ? t('devices.demoRestricted') : undefined}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              {t('devices.pairNewDevice')}
            </GlassButton>
          </div>
        </div>

        {isDemo && (
          <div className="mt-4 flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-xs text-[var(--fmkal-text-primary)]">
            <AlertTriangle
              size={15}
              className="text-[var(--fmkal-accent-warning)] shrink-0"
              aria-hidden="true"
            />
            <span>{t('devices.demoRestricted')}</span>
          </div>
        )}

        {/* 3-Mode Connection Switcher: Browser Folder | Tailscale WebDAV | Go Agent */}
        <div className="mt-4 pt-4 border-t border-[var(--fmkal-surface-divider)] flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'all', label: t('devices.modes.all') },
              { id: 'browser', label: t('devices.modes.browser') },
              { id: 'tailscale', label: t('devices.modes.tailscale') },
              { id: 'agent', label: t('devices.modes.agent') },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setConnectionTab(tab.id)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                connectionTab === tab.id
                  ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                  : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] bg-[var(--fmkal-surface-input)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </AmbientGlowCard>

      {/* Detailed Step-by-Step Setup Guides for All 3 Connection Modes */}
      <ConnectionGuidesPanel />

      {/* Option 1: Zero-Install Browser Folder (File System Access API + PWA) */}
      {(connectionTab === 'all' || connectionTab === 'browser') && (
        <BrowserFoldersPanel />
      )}

      {/* Option 2: Tailscale Funnel + WebDAV / Rclone (Zero FMKAL Agent) */}
      {(connectionTab === 'all' || connectionTab === 'tailscale') &&
        !isDemo && <TailscaleWebDavPanel />}

      {/* Option 3: FMKAL Go Storage Agent / Docker */}
      {(connectionTab === 'all' || connectionTab === 'agent') && (
        <>

      {/* Summary Stats Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="md">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                {t('devices.summaryConnected')}
              </p>
              <p className="mt-1 text-2xl font-bold text-[var(--fmkal-text-primary)]">
                {summary.onlineCount}
                <span className="text-sm font-normal text-[var(--fmkal-text-muted)]">
                  {' '}
                  / {summary.activeCount}
                </span>
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
              <Wifi size={18} aria-hidden="true" />
            </div>
          </div>
        </AmbientGlowCard>

        <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                {t('devices.summaryTotalStorage')}
              </p>
              <p className="mt-1 text-2xl font-bold text-[var(--fmkal-text-primary)]">
                {formatBytes(summary.totalBytes)}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-glow-cyan-soft)] text-[var(--fmkal-glow-cyan)]">
              <HardDrive size={18} aria-hidden="true" />
            </div>
          </div>
        </AmbientGlowCard>

        <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="md">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                {t('devices.summaryFreeStorage')}
              </p>
              <p className="mt-1 text-2xl font-bold text-[var(--fmkal-text-primary)]">
                {formatBytes(summary.freeBytes)}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-glow-teal-soft)] text-[var(--fmkal-glow-teal)]">
              <Server size={18} aria-hidden="true" />
            </div>
          </div>
        </AmbientGlowCard>
      </div>

      {/* Pending & Recent Offline Operations Queue (non-DEMO users) */}
      {!isDemo && (
        <PendingOperationsPanel
          refreshSignal={opsRefreshSignal}
          onChanged={() => void loadDevices(true)}
        />
      )}

      {/* Multi-Device Folder Sync Groups (non-DEMO users) */}
      {!isDemo && (
        <FolderSyncPanel
          devices={devices}
          isDemo={isDemo}
          refreshSignal={opsRefreshSignal}
        />
      )}

      {/* Error Banner */}
      {bannerError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle
              size={16}
              className="text-[var(--fmkal-accent-danger)] shrink-0"
              aria-hidden="true"
            />
            <span className="truncate">{bannerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            aria-label={t('common.close')}
            className="text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Content: Loading / Empty / Devices Grid */}
      {loading ? (
        <GlassCardSkeletonGrid count={4} />
      ) : devices.length === 0 ? (
        <AmbientGlowCard glow="silver" glowIntensity="subtle" padding="lg">
          <div className="py-10 flex flex-col items-center justify-center text-center max-w-md mx-auto gap-4">
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-accent-electric)]">
              <Laptop size={28} aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-[var(--fmkal-text-primary)]">
                {t('devices.emptyTitle')}
              </h2>
              <p className="mt-1.5 text-sm text-[var(--fmkal-text-secondary)]">
                {t('devices.emptyDesc')}
              </p>
            </div>
            <GlassButton
              variant="primary"
              size="md"
              onClick={handleOpenPairingModal}
              disabled={isDemo}
              leftIcon={<Plus size={16} aria-hidden="true" />}
            >
              {t('devices.pairFirstDevice')}
            </GlassButton>
          </div>
        </AmbientGlowCard>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
          {devices.map((device) => {
            const isRevoked = device.status === DeviceStatus.REVOKED;
            const isOnline = device.status === DeviceStatus.ONLINE;
            const isBusy = busyDeviceIds.has(device.id);
            const isEditing = editingDeviceId === device.id;
            const addForm = getAddForm(device.id);
            const isP2PProbing = p2pProbingIds.has(device.id);
            const p2pResult = p2pResults[device.id];

            const totalBytesNum = device.totalBytes
              ? Number(device.totalBytes)
              : 0;
            const freeBytesNum = device.freeBytes
              ? Number(device.freeBytes)
              : 0;
            const hasDiskStats =
              Number.isFinite(totalBytesNum) && totalBytesNum > 0;
            const usedBytesNum = hasDiskStats
              ? Math.max(0, totalBytesNum - Math.max(0, freeBytesNum))
              : 0;
            const usedPercent = hasDiskStats
              ? Math.min(100, Math.round((usedBytesNum / totalBytesNum) * 100))
              : 0;
            const barColor =
              usedPercent >= 90
                ? 'var(--fmkal-accent-danger)'
                : usedPercent >= 75
                  ? 'var(--fmkal-accent-warning)'
                  : 'var(--fmkal-accent-electric)';

            return (
              <AmbientGlowCard
                key={device.id}
                glow={getDeviceGlow(device.status)}
                glowIntensity={isOnline ? 'normal' : 'subtle'}
                padding="lg"
                className="flex flex-col"
              >
                <div className="flex flex-col gap-5 h-full">
                  {/* Card Top: Name, OS/Arch, Agent Version, Status Pill */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                          isOnline
                            ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/35 text-[var(--fmkal-accent-emerald)]'
                            : isRevoked
                              ? 'bg-[var(--fmkal-accent-danger-soft)] border-[var(--fmkal-accent-danger)]/35 text-[var(--fmkal-accent-danger)]'
                              : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)]'
                        }`}
                      >
                        {renderOsIcon(device.os)}
                      </div>

                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <form
                            onSubmit={(e) => void handleSaveRename(e, device)}
                            className="flex items-center gap-2"
                          >
                            <GlassInput
                              size="sm"
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              placeholder={t('devices.deviceNamePlaceholder')}
                              aria-label={t('devices.renameDevice')}
                              containerClassName="flex-1 min-w-0"
                              autoFocus
                            />
                            <GlassButton
                              type="submit"
                              variant="emerald"
                              size="sm"
                              loading={isBusy}
                              aria-label={t('common.save')}
                            >
                              <Check size={14} />
                            </GlassButton>
                            <GlassButton
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={handleCancelRename}
                              aria-label={t('common.cancel')}
                            >
                              <X size={14} />
                            </GlassButton>
                          </form>
                        ) : (
                          <div className="flex items-center gap-2 min-w-0">
                            <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)] truncate">
                              {device.name}
                            </h2>
                            {!isRevoked && !isDemo && (
                              <button
                                type="button"
                                onClick={() => handleStartRename(device)}
                                aria-label={t('devices.renameDevice')}
                                title={t('devices.renameDevice')}
                                className="p-1 rounded-lg text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer shrink-0"
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        )}

                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)]">
                            {device.os} / {device.arch}
                          </span>
                          {device.agentVersion && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-muted)]">
                              v{device.agentVersion.replace(/^v/i, '')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Status Pill */}
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold shrink-0 border ${
                        isOnline
                          ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/40 text-[var(--fmkal-accent-emerald)]'
                          : isRevoked
                            ? 'bg-[var(--fmkal-accent-danger-soft)] border-[var(--fmkal-accent-danger)]/40 text-[var(--fmkal-accent-danger)]'
                            : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-muted)]'
                      }`}
                    >
                      {isOnline ? (
                        <Wifi size={12} aria-hidden="true" />
                      ) : isRevoked ? (
                        <Ban size={12} aria-hidden="true" />
                      ) : (
                        <WifiOff size={12} aria-hidden="true" />
                      )}
                      {isOnline
                        ? t('devices.statusOnline')
                        : isRevoked
                          ? t('devices.statusRevoked')
                          : t('devices.statusOffline')}
                    </span>
                  </div>

                  {/* Storage Mode Selector */}
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                        {t('devices.storageModeLabel')}
                      </span>
                      <span className="text-[11px] text-[var(--fmkal-text-muted)] truncate">
                        {getStorageModeHint(device.storageMode)}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                      {STORAGE_MODES.map((mode) => {
                        const selected = device.storageMode === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            disabled={isRevoked || isDemo || isBusy}
                            onClick={() =>
                              void handleChangeStorageMode(device, mode)
                            }
                            className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-all cursor-pointer disabled:cursor-not-allowed disabled:opacity-55 ${
                              selected
                                ? 'bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] border border-[var(--fmkal-accent-electric)]/40 shadow-sm'
                                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] border border-transparent'
                            }`}
                          >
                            {getStorageModeLabel(mode)}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Disk Usage Bar & Last Seen */}
                  <div className="flex flex-col gap-2 rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[var(--fmkal-text-secondary)]">
                        {t('devices.diskUsage')}
                      </span>
                      <span className="font-mono text-[var(--fmkal-text-primary)]">
                        {hasDiskStats
                          ? t('devices.diskFreeOf', {
                              free: formatBytes(freeBytesNum),
                              total: formatBytes(totalBytesNum),
                            })
                          : t('devices.diskTelemetryPending')}
                      </span>
                    </div>

                    <div className="h-2 w-full rounded-full overflow-hidden bg-[var(--fmkal-surface-divider)]">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${hasDiskStats ? usedPercent : 0}%`,
                          backgroundColor: barColor,
                        }}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--fmkal-text-muted)] pt-0.5">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock size={12} aria-hidden="true" />
                        {t('devices.lastSeen')}:{' '}
                        {device.lastSeenAt
                          ? formatDateTime(device.lastSeenAt, i18n.language)
                          : t('devices.neverSeen')}
                      </span>
                      {device.revokedAt && (
                        <span className="text-[var(--fmkal-accent-danger)]">
                          {t('devices.revokedAt')}:{' '}
                          {formatDateTime(device.revokedAt, i18n.language)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Allowed Folders Section */}
                  <div className="flex flex-col gap-2.5 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-secondary)]">
                        {t('devices.allowedFolders')} ({device.allowedRoots.length})
                      </h3>
                      {!isRevoked && !isDemo && (
                        <GlassButton
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            updateAddForm(device.id, { open: !addForm.open })
                          }
                          leftIcon={
                            addForm.open ? (
                              <X size={13} aria-hidden="true" />
                            ) : (
                              <FolderPlus size={13} aria-hidden="true" />
                            )
                          }
                        >
                          {addForm.open
                            ? t('common.cancel')
                            : t('devices.addFolder')}
                        </GlassButton>
                      )}
                    </div>

                    {device.allowedRoots.length === 0 ? (
                      <p className="text-xs text-[var(--fmkal-text-muted)] py-2 px-3 rounded-xl border border-dashed border-[var(--fmkal-border-glass)]">
                        {t('devices.allowedFoldersEmpty')}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {device.allowedRoots.map((root) => {
                          const rootBusy = busyRootIds.has(root.id);
                          return (
                            <div
                              key={root.id}
                              className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl border transition-colors ${
                                root.isActive
                                  ? 'bg-[var(--fmkal-surface-glass)] border-[var(--fmkal-border-glass)]'
                                  : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] opacity-70'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                                    {root.label}
                                  </span>
                                </div>
                                <p
                                  className="text-xs font-mono text-[var(--fmkal-text-muted)] truncate mt-0.5"
                                  title={root.localPath}
                                >
                                  {root.localPath}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                {/* Browse Remote Files Button */}
                                {root.isActive && !isRevoked && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setBrowsingTarget({ device, root })
                                    }
                                    title={t('devices.browseFiles')}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]/40 text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-accent-electric)]/20"
                                  >
                                    <FolderOpen size={12} aria-hidden="true" />
                                    <span>{t('devices.browseFiles')}</span>
                                  </button>
                                )}

                                {/* Read-Only Toggle Badge */}
                                <button
                                  type="button"
                                  disabled={isRevoked || isDemo || rootBusy}
                                  onClick={() =>
                                    void handleToggleRootReadOnly(device, root)
                                  }
                                  title={
                                    root.isReadOnly
                                      ? t('devices.readOnly')
                                      : t('devices.readWrite')
                                  }
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                    root.isReadOnly
                                      ? 'bg-[var(--fmkal-accent-warning-soft)] border-[var(--fmkal-accent-warning)]/35 text-[var(--fmkal-accent-warning)]'
                                      : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                                  }`}
                                >
                                  {root.isReadOnly ? (
                                    <Lock size={11} aria-hidden="true" />
                                  ) : (
                                    <Unlock size={11} aria-hidden="true" />
                                  )}
                                  <span>
                                    {root.isReadOnly
                                      ? t('devices.readOnly')
                                      : t('devices.readWrite')}
                                  </span>
                                </button>

                                {/* Active Toggle */}
                                <button
                                  type="button"
                                  disabled={isRevoked || isDemo || rootBusy}
                                  onClick={() =>
                                    void handleToggleRootActive(device, root)
                                  }
                                  title={
                                    root.isActive
                                      ? t('devices.active')
                                      : t('devices.paused')
                                  }
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                                    root.isActive
                                      ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/35 text-[var(--fmkal-accent-emerald)]'
                                      : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-muted)]'
                                  }`}
                                >
                                  <Power size={11} aria-hidden="true" />
                                  <span>
                                    {root.isActive
                                      ? t('devices.active')
                                      : t('devices.paused')}
                                  </span>
                                </button>

                                {/* Delete Root */}
                                <button
                                  type="button"
                                  disabled={isDemo || rootBusy}
                                  onClick={() =>
                                    void handleDeleteRoot(device, root)
                                  }
                                  aria-label={t('devices.folderDeleted')}
                                  className="p-1.5 rounded-lg border border-transparent text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] hover:border-[var(--fmkal-accent-danger)]/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                  <Trash2 size={13} aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {/* Inline Add Folder Form (hidden if revoked) */}
                    {!isRevoked && !isDemo && addForm.open && (
                      <form
                        onSubmit={(e) => void handleAddRoot(e, device)}
                        className="mt-1 flex flex-col gap-3 p-3.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-accent-electric)]/35"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <GlassInput
                            size="sm"
                            label={t('devices.folderLabel')}
                            placeholder={t('devices.folderLabelPlaceholder')}
                            value={addForm.label}
                            onChange={(e) =>
                              updateAddForm(device.id, {
                                label: e.target.value,
                              })
                            }
                            required
                          />
                          <GlassInput
                            size="sm"
                            label={t('devices.folderPath')}
                            placeholder={t('devices.folderPathPlaceholder')}
                            value={addForm.localPath}
                            onChange={(e) =>
                              updateAddForm(device.id, {
                                localPath: e.target.value,
                              })
                            }
                            className="font-mono"
                            required
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <label className="inline-flex items-center gap-2 text-xs text-[var(--fmkal-text-secondary)] cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={addForm.isReadOnly}
                              onChange={(e) =>
                                updateAddForm(device.id, {
                                  isReadOnly: e.target.checked,
                                })
                              }
                              className="rounded accent-[var(--fmkal-accent-electric)]"
                            />
                            <span>{t('devices.readOnly')}</span>
                          </label>

                          <div className="flex items-center gap-2">
                            <GlassButton
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                updateAddForm(device.id, { open: false })
                              }
                            >
                              {t('common.cancel')}
                            </GlassButton>
                            <GlassButton
                              type="submit"
                              variant="primary"
                              size="sm"
                              loading={isBusy}
                              disabled={
                                !addForm.label.trim() ||
                                !addForm.localPath.trim()
                              }
                              leftIcon={<Plus size={14} aria-hidden="true" />}
                            >
                              {t('devices.addFolder')}
                            </GlassButton>
                          </div>
                        </div>
                      </form>
                    )}
                  </div>

                  {/* Inline P2P / E2E Probe Result */}
                  {isOnline && p2pResult && (
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-xs">
                      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border shrink-0 ${
                            p2pResult.transportMode === 'p2p'
                              ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/40 text-[var(--fmkal-accent-emerald)]'
                              : 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]/40 text-[var(--fmkal-accent-electric)]'
                          }`}
                        >
                          <Radio size={11} aria-hidden="true" />
                          {p2pResult.transportMode === 'p2p'
                            ? t('devices.p2p.modeDirect')
                            : t('devices.p2p.modeRelay')}
                        </span>

                        {p2pResult.e2eVerified && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)]/35 text-[var(--fmkal-accent-emerald)] shrink-0">
                            <ShieldCheck size={11} aria-hidden="true" />
                            {t('devices.p2p.e2eVerified')}
                          </span>
                        )}

                        {p2pResult.stunEndpoint && (
                          <span
                            className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-mono bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)] truncate max-w-[220px]"
                            title={p2pResult.stunEndpoint}
                          >
                            {t('devices.p2p.stunEndpoint', {
                              endpoint: p2pResult.stunEndpoint,
                            })}
                          </span>
                        )}
                      </div>

                      <span className="inline-flex items-center font-mono text-[11px] font-medium text-[var(--fmkal-text-muted)] shrink-0">
                        {t('devices.p2p.latency', { ms: p2pResult.latencyMs })}
                      </span>
                    </div>
                  )}

                  {/* Card Footer Actions */}
                  <div className="pt-3 border-t border-[var(--fmkal-surface-divider)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {isOnline && (
                        <GlassButton
                          variant="glass"
                          size="sm"
                          loading={isP2PProbing}
                          disabled={isDemo || isBusy}
                          onClick={() => void handleProbeP2P(device.id)}
                          leftIcon={<Radio size={14} aria-hidden="true" />}
                        >
                          {isP2PProbing
                            ? t('devices.p2p.testing')
                            : t('devices.p2p.testButton')}
                        </GlassButton>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {!isRevoked && (
                        <GlassButton
                          variant="glass"
                          size="sm"
                          disabled={isDemo || isBusy}
                          onClick={() =>
                            setConfirmAction({ type: 'revoke', device })
                          }
                          leftIcon={<Ban size={14} aria-hidden="true" />}
                        >
                          {t('devices.revokeAction')}
                        </GlassButton>
                      )}
                      <GlassButton
                        variant="danger"
                        size="sm"
                        disabled={isDemo || isBusy}
                        onClick={() =>
                          setConfirmAction({ type: 'delete', device })
                        }
                        leftIcon={<Trash2 size={14} aria-hidden="true" />}
                      >
                        {t('devices.deleteAction')}
                      </GlassButton>
                    </div>
                  </div>
                </div>
              </AmbientGlowCard>
            );
          })}
        </div>
      )}

        </>
      )}

      {/* Pairing Modal */}
      <CyberGlassModal
        open={pairingOpen}
        onClose={() => setPairingOpen(false)}
        closeAriaLabel={t('common.close')}
        title={t('devices.pairingModalTitle')}
        subtitle={t('devices.pairingModalSubtitle')}
        headerIcon={<Laptop size={20} aria-hidden="true" />}
        maxWidth="lg"
        state={pairingError ? 'error' : pairingLoading ? 'verifying' : 'default'}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <GlassButton
              variant="glass"
              size="sm"
              loading={pairingLoading}
              onClick={() => void requestNewPairingCode()}
              leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            >
              {t('devices.generateNewCode')}
            </GlassButton>
            <GlassButton
              variant="primary"
              size="sm"
              onClick={() => setPairingOpen(false)}
            >
              {t('common.close')}
            </GlassButton>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          {pairingError ? (
            <div className="flex items-center gap-2.5 rounded-xl p-3.5 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]">
              <AlertTriangle
                size={16}
                className="text-[var(--fmkal-accent-danger)] shrink-0"
                aria-hidden="true"
              />
              <span>{pairingError}</span>
            </div>
          ) : pairingLoading && !pairingData ? (
            <div className="py-8 flex flex-col items-center justify-center gap-3">
              <div className="w-48 h-10 rounded-xl fmkal-skeleton" />
              <p className="text-xs text-[var(--fmkal-text-secondary)]">
                {t('common.loading')}
              </p>
            </div>
          ) : pairingData ? (
            <>
              {/* Large Monospace Pairing Code Box */}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('devices.pairingCodeLabel')}
                </span>
                <div className="flex items-center justify-between gap-3 rounded-2xl px-4 py-4 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-accent-electric)]/45">
                  <code className="text-xl sm:text-2xl font-mono font-bold tracking-[0.14em] text-[var(--fmkal-accent-electric)] select-all break-all">
                    {pairingData.code}
                  </code>
                  <GlassButton
                    variant="glass"
                    size="sm"
                    onClick={() => void handleCopyText(pairingData.code, 'code')}
                    leftIcon={
                      copiedKey === 'code' ? (
                        <Check size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )
                    }
                  >
                    {copiedKey === 'code'
                      ? t('devices.copied')
                      : t('devices.copyCode')}
                  </GlassButton>
                </div>
              </div>

              {/* Platform Quick-Setup Guide (4-Tab Selector) */}
              {platformCommands && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--fmkal-text-secondary)]">
                      <Terminal size={13} aria-hidden="true" />
                      <span>{t('devices.pairing.platformLabel')}</span>
                    </div>
                    <div
                      role="tablist"
                      aria-label={t('devices.pairing.platformLabel')}
                      className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]"
                    >
                      {AGENT_PLATFORMS.map((platform) => {
                        const isSelected = selectedPlatform === platform.id;
                        return (
                          <button
                            key={platform.id}
                            type="button"
                            role="tab"
                            aria-selected={isSelected}
                            onClick={() => setSelectedPlatform(platform.id)}
                            className={`inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] border border-[var(--fmkal-accent-electric)]/40 shadow-sm'
                                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] border border-transparent'
                            }`}
                          >
                            {renderPlatformIcon(platform.id)}
                            <span className="truncate">{platform.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Step 1: Install / Build */}
                  {(
                    [
                      {
                        key: 'install' as const,
                        label: t('devices.pairing.stepInstall'),
                        command: platformCommands.install,
                      },
                      {
                        key: 'pair' as const,
                        label: t('devices.pairing.stepPair'),
                        command: platformCommands.pair,
                      },
                      {
                        key: 'folder' as const,
                        label: t('devices.pairing.stepFolder'),
                        command: platformCommands.folder,
                      },
                    ] as const
                  ).map((step) => (
                    <div key={step.key} className="flex flex-col gap-1.5">
                      <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                        {step.label}
                      </span>
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2.5 rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                        <pre className="text-xs font-mono text-[var(--fmkal-text-primary)] whitespace-pre-wrap break-all select-all flex-1 m-0 leading-relaxed">
                          <code>{step.command}</code>
                        </pre>
                        <GlassButton
                          variant="glass"
                          size="sm"
                          onClick={() =>
                            void handleCopyText(step.command, step.key)
                          }
                          className="shrink-0 self-end sm:self-start"
                          leftIcon={
                            copiedKey === step.key ? (
                              <Check size={14} aria-hidden="true" />
                            ) : (
                              <Copy size={14} aria-hidden="true" />
                            )
                          }
                        >
                          {copiedKey === step.key
                            ? t('devices.copied')
                            : t('devices.copyCommand')}
                        </GlassButton>
                      </div>
                    </div>
                  ))}

                  <p className="text-xs text-[var(--fmkal-text-muted)]">
                    {t('devices.pairingCommandHint')}
                  </p>
                </div>
              )}

              {/* Expiry Timestamp */}
              <div className="flex items-center gap-2 text-xs text-[var(--fmkal-text-secondary)] pt-1">
                <Clock
                  size={14}
                  className="text-[var(--fmkal-accent-warning)] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  {t('devices.pairingExpiresAt', {
                    time: formatTimeOnly(pairingData.expiresAt, i18n.language),
                  })}
                </span>
              </div>
            </>
          ) : null}
        </div>
      </CyberGlassModal>

      {/* Revoke / Delete Confirmation Modal */}
      <CyberGlassModal
        open={confirmAction !== null}
        onClose={() => {
          if (!confirmBusy) {
            setConfirmAction(null);
          }
        }}
        closeAriaLabel={t('common.close')}
        title={
          confirmAction?.type === 'revoke'
            ? t('devices.confirmRevokeTitle')
            : t('devices.confirmDeleteTitle')
        }
        headerIcon={<ShieldAlert size={20} aria-hidden="true" />}
        state="error"
        maxWidth="sm"
        footer={
          <div className="flex items-center justify-end gap-2 w-full">
            <GlassButton
              variant="ghost"
              size="sm"
              disabled={confirmBusy}
              onClick={() => setConfirmAction(null)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              variant="danger"
              size="sm"
              loading={confirmBusy}
              onClick={() => void handleConfirmAction()}
              leftIcon={
                confirmAction?.type === 'revoke' ? (
                  <Ban size={14} aria-hidden="true" />
                ) : (
                  <Trash2 size={14} aria-hidden="true" />
                )
              }
            >
              {confirmAction?.type === 'revoke'
                ? t('devices.revokeAction')
                : t('devices.deleteAction')}
            </GlassButton>
          </div>
        }
      >
        <p className="text-sm text-[var(--fmkal-text-secondary)] leading-relaxed">
          {confirmAction?.type === 'revoke'
            ? t('devices.confirmRevokeDesc', {
                name: confirmAction.device.name,
              })
            : confirmAction
              ? t('devices.confirmDeleteDesc', {
                  name: confirmAction.device.name,
                })
              : ''}
        </p>
      </CyberGlassModal>

      {/* Remote Device File Browser Modal */}
      {browsingTarget && (
        <DeviceFileBrowserModal
          device={browsingTarget.device}
          root={browsingTarget.root}
          onOperationQueued={() => setOpsRefreshSignal((n) => n + 1)}
          onClose={() => {
            setBrowsingTarget(null);
            setOpsRefreshSignal((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
