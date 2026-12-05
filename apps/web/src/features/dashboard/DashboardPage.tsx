import { useCallback, useEffect, useMemo, useState } from 'react';
import type { CSSProperties, DragEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  Calendar,
  Check,
  Database,
  Eye,
  EyeOff,
  File as FileIcon,
  FileText,
  Folder,
  FolderKanban,
  GripVertical,
  HardDrive,
  Image,
  Laptop,
  Layers,
  Lock,
  Maximize2,
  Music,
  RotateCcw,
  Save,
  Shield,
  SlidersHorizontal,
  Star,
  Video,
} from 'lucide-react';
import type {
  DashboardSummaryResponse,
  DashboardWidgetConfig,
  DashboardWidgetId,
  DashboardWidgetSize,
  StorageFileCategory,
  SystemHealthStatus,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CircularQuotaRing,
  GlassButton,
  GlassCardSkeletonGrid,
} from '../../design-system';
import type { AmbientGlowVariant } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { getDashboardSummary, saveDashboardLayout } from './dashboardApi';

export interface DashboardPageProps {
  readonly onNavigate: (navId: string, folderId?: string | null) => void;
  readonly health: SystemHealthStatus | null;
}

const DEFAULT_WIDGET_LAYOUT: readonly DashboardWidgetConfig[] = [
  { id: 'storage-overview', visible: true, size: 'md', order: 0 },
  { id: 'backup-status', visible: true, size: 'md', order: 1 },
  { id: 'storage-by-type', visible: true, size: 'md', order: 2 },
  { id: 'largest-folders', visible: true, size: 'md', order: 3 },
  { id: 'monthly-growth', visible: true, size: 'lg', order: 4 },
  { id: 'recent-files', visible: true, size: 'md', order: 5 },
  { id: 'favorites', visible: true, size: 'md', order: 6 },
  { id: 'activity-feed', visible: true, size: 'lg', order: 7 },
  { id: 'quick-modules', visible: true, size: 'lg', order: 8 },
];

const WIDGET_TITLE_KEYS: Readonly<
  Record<
    DashboardWidgetId,
    | 'widgets.storageOverview'
    | 'widgets.storageByType'
    | 'widgets.largestFolders'
    | 'widgets.monthlyGrowth'
    | 'widgets.recentFiles'
    | 'widgets.favorites'
    | 'widgets.activityFeed'
    | 'widgets.backupStatus'
    | 'widgets.quickModules'
  >
> = {
  'storage-overview': 'widgets.storageOverview',
  'storage-by-type': 'widgets.storageByType',
  'largest-folders': 'widgets.largestFolders',
  'monthly-growth': 'widgets.monthlyGrowth',
  'recent-files': 'widgets.recentFiles',
  favorites: 'widgets.favorites',
  'activity-feed': 'widgets.activityFeed',
  'backup-status': 'widgets.backupStatus',
  'quick-modules': 'widgets.quickModules',
};

const WIDGET_GLOW_MAP: Readonly<Record<DashboardWidgetId, AmbientGlowVariant>> =
  {
    'storage-overview': 'emerald',
    'storage-by-type': 'silver',
    'largest-folders': 'silver',
    'monthly-growth': 'silver',
    'recent-files': 'silver',
    favorites: 'silver',
    'activity-feed': 'silver',
    'backup-status': 'emerald',
    'quick-modules': 'silver',
  };

interface CategoryVisualMeta {
  readonly labelKey:
    | 'analytics.catPhotos'
    | 'analytics.catVideos'
    | 'analytics.catMusic'
    | 'analytics.catDocuments'
    | 'analytics.catArchives'
    | 'analytics.catOther';
  readonly tokenVar: string;
}

const CATEGORY_META: Readonly<Record<StorageFileCategory, CategoryVisualMeta>> =
  {
    photos: {
      labelKey: 'analytics.catPhotos',
      tokenVar: 'var(--fmkal-glow-purple)',
    },
    videos: {
      labelKey: 'analytics.catVideos',
      tokenVar: 'var(--fmkal-glow-crimson)',
    },
    music: {
      labelKey: 'analytics.catMusic',
      tokenVar: 'var(--fmkal-glow-emerald)',
    },
    documents: {
      labelKey: 'analytics.catDocuments',
      tokenVar: 'var(--fmkal-glow-cyan)',
    },
    archives: {
      labelKey: 'analytics.catArchives',
      tokenVar: 'var(--fmkal-glow-amber)',
    },
    other: {
      labelKey: 'analytics.catOther',
      tokenVar: 'var(--fmkal-glow-blue)',
    },
  };

const FOLDER_TOKEN_BY_HEX: Readonly<Record<string, string>> = {
  '#fbbf24': 'var(--fmkal-glow-amber)',
  '#22d3ee': 'var(--fmkal-glow-cyan)',
  '#3b82f6': 'var(--fmkal-glow-blue)',
  '#a855f7': 'var(--fmkal-glow-purple)',
  '#e879f9': 'var(--fmkal-glow-magenta)',
  '#f43f5e': 'var(--fmkal-glow-crimson)',
  '#10b981': 'var(--fmkal-glow-emerald)',
  '#14b8a6': 'var(--fmkal-glow-teal)',
};

interface ModuleCardSpec {
  readonly id: string;
  readonly titleKey:
    | 'nav.files'
    | 'nav.devices'
    | 'nav.photos'
    | 'nav.videoCenter'
    | 'nav.music'
    | 'nav.documents'
    | 'nav.calendar'
    | 'nav.security';
  readonly glow: AmbientGlowVariant;
  readonly icon: ReactNode;
}

const QUICK_MODULE_CARDS: readonly ModuleCardSpec[] = [
  {
    id: 'files',
    titleKey: 'nav.files',
    glow: 'amber',
    icon: <FolderKanban size={20} />,
  },
  {
    id: 'devices',
    titleKey: 'nav.devices',
    glow: 'cyan',
    icon: <Laptop size={20} />,
  },
  {
    id: 'photos',
    titleKey: 'nav.photos',
    glow: 'purple',
    icon: <Image size={20} />,
  },
  {
    id: 'video',
    titleKey: 'nav.videoCenter',
    glow: 'crimson',
    icon: <Video size={20} />,
  },
  {
    id: 'music',
    titleKey: 'nav.music',
    glow: 'emerald',
    icon: <Music size={20} />,
  },
  {
    id: 'documents',
    titleKey: 'nav.documents',
    glow: 'teal',
    icon: <FileText size={20} />,
  },
  {
    id: 'calendar',
    titleKey: 'nav.calendar',
    glow: 'blue',
    icon: <Calendar size={20} />,
  },
  {
    id: 'security',
    titleKey: 'nav.security',
    glow: 'cyan',
    icon: <Lock size={20} />,
  },
];

function resolveFolderToken(colorHex: string | null): string {
  if (!colorHex) {
    return 'var(--fmkal-glow-amber)';
  }
  return (
    FOLDER_TOKEN_BY_HEX[colorHex.trim().toLowerCase()] ??
    'var(--fmkal-glow-amber)'
  );
}

function formatBytes(sizeBytes: string | number): string {
  const value = typeof sizeBytes === 'string' ? Number(sizeBytes) : sizeBytes;
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const exponent = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  );
  const scaled = value / 1024 ** exponent;
  return `${scaled >= 100 || exponent === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[exponent]}`;
}

function normalizeLayout(
  incoming: readonly DashboardWidgetConfig[] | undefined,
): DashboardWidgetConfig[] {
  if (!incoming || incoming.length === 0) {
    return DEFAULT_WIDGET_LAYOUT.map((w) => ({ ...w }));
  }
  const existingMap = new Map<DashboardWidgetId, DashboardWidgetConfig>();
  incoming.forEach((item) => {
    existingMap.set(item.id, item);
  });

  const merged: DashboardWidgetConfig[] = [];
  DEFAULT_WIDGET_LAYOUT.forEach((fallback) => {
    const found = existingMap.get(fallback.id);
    merged.push(found ? { ...found } : { ...fallback });
  });

  return merged
    .sort((a, b) => a.order - b.order)
    .map((item, idx) => ({ ...item, order: idx }));
}

function nextWidgetSize(size: DashboardWidgetSize): DashboardWidgetSize {
  if (size === 'sm') return 'md';
  if (size === 'md') return 'lg';
  return 'sm';
}

function getWidgetSpanClass(size: DashboardWidgetSize): string {
  if (size === 'sm') {
    return 'col-span-12 md:col-span-6 lg:col-span-4';
  }
  if (size === 'md') {
    return 'col-span-12 lg:col-span-6';
  }
  return 'col-span-12';
}

export function DashboardPage({ onNavigate, health }: DashboardPageProps) {
  const { t, i18n } = useTranslation();

  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(null);
  const [layout, setLayout] = useState<DashboardWidgetConfig[]>(() =>
    normalizeLayout(undefined),
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Customize mode state
  const [customizeMode, setCustomizeMode] = useState<boolean>(false);
  const [savingLayout, setSavingLayout] = useState<boolean>(false);
  const [savedFeedback, setSavedFeedback] = useState<boolean>(false);
  const [draggedId, setDraggedId] = useState<DashboardWidgetId | null>(null);
  const [dragOverId, setDragOverId] = useState<DashboardWidgetId | null>(null);

  const loadSummary = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const data = await getDashboardSummary();
      setSummary(data);
      setLayout(normalizeLayout(data.layout));
    } catch (err: unknown) {
      const fallback = t('common.errorGeneric');
      if (isApiError(err) && i18n.exists(err.messageKey)) {
        setError(t(err.messageKey, { defaultValue: fallback }));
      } else {
        setError(fallback);
      }
    } finally {
      setLoading(false);
    }
  }, [i18n, t]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const formatDateTime = useCallback(
    (isoString: string): string => {
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return isoString;
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
    },
    [i18n.language],
  );

  // --- Widget Customization Handlers ---
  const handleToggleWidgetVisibility = (id: DashboardWidgetId): void => {
    setLayout((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, visible: !item.visible } : item,
      ),
    );
  };

  const handleCycleWidgetSize = (id: DashboardWidgetId): void => {
    setLayout((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, size: nextWidgetSize(item.size) } : item,
      ),
    );
  };

  const handleDragStart = (
    event: DragEvent<HTMLDivElement>,
    id: DashboardWidgetId,
  ): void => {
    if (!customizeMode) {
      return;
    }
    setDraggedId(id);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
  };

  const handleDragOver = (
    event: DragEvent<HTMLDivElement>,
    targetId: DashboardWidgetId,
  ): void => {
    if (!customizeMode || !draggedId) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverId !== targetId) {
      setDragOverId(targetId);
    }
  };

  const handleDrop = (
    event: DragEvent<HTMLDivElement>,
    targetId: DashboardWidgetId,
  ): void => {
    event.preventDefault();
    if (!customizeMode || !draggedId || draggedId === targetId) {
      setDraggedId(null);
      setDragOverId(null);
      return;
    }

    setLayout((prev) => {
      const sourceIdx = prev.findIndex((item) => item.id === draggedId);
      const targetIdx = prev.findIndex((item) => item.id === targetId);
      if (sourceIdx === -1 || targetIdx === -1) {
        return prev;
      }
      const next = [...prev];
      const [moved] = next.splice(sourceIdx, 1);
      next.splice(targetIdx, 0, moved);
      return next.map((item, idx) => ({ ...item, order: idx }));
    });

    setDraggedId(null);
    setDragOverId(null);
  };

  const handleDragEnd = (): void => {
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleSaveLayout = async (): Promise<void> => {
    setSavingLayout(true);
    setError(null);
    try {
      const normalized = layout.map((item, idx) => ({ ...item, order: idx }));
      const persisted = await saveDashboardLayout(normalized);
      setLayout(normalizeLayout(persisted));
      setCustomizeMode(false);
      setSavedFeedback(true);
      window.setTimeout(() => {
        setSavedFeedback(false);
      }, 2200);
    } catch (err: unknown) {
      const fallback = t('common.errorGeneric');
      if (isApiError(err) && i18n.exists(err.messageKey)) {
        setError(t(err.messageKey, { defaultValue: fallback }));
      } else {
        setError(fallback);
      }
    } finally {
      setSavingLayout(false);
    }
  };

  const handleResetLayout = (): void => {
    setLayout(normalizeLayout(undefined));
  };

  const sizeLabel = (size: DashboardWidgetSize): string => {
    if (size === 'sm') return t('widgets.sizeSm');
    if (size === 'md') return t('widgets.sizeMd');
    return t('widgets.sizeLg');
  };

  const visibleWidgets = useMemo(() => {
    return customizeMode ? layout : layout.filter((w) => w.visible);
  }, [customizeMode, layout]);

  const statusText =
    health === null
      ? t('status.loading')
      : health.status === 'ok'
        ? t('status.systemOnline')
        : health.status === 'maintenance'
          ? t('status.maintenance')
          : t('status.systemDegraded');

  // --- Individual Widget Body Renderers ---
  const renderWidgetBody = (id: DashboardWidgetId): ReactNode => {
    const analytics = summary?.analytics;

    switch (id) {
      case 'storage-overview': {
        const usedNum = Number(analytics?.usedBytes ?? '0') || 0;
        const quotaNum =
          analytics?.quotaBytes === null || analytics?.quotaBytes === undefined
            ? null
            : Number(analytics.quotaBytes);
        const pct =
          quotaNum && quotaNum > 0
            ? Math.min(100, Math.round((usedNum / quotaNum) * 100))
            : 0;

        return (
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-col gap-3 flex-1 min-w-[180px]">
              <div>
                <p className="text-xs text-[var(--fmkal-text-muted)]">
                  {t('dashboard.usedStorage')} / {t('dashboard.totalStorage')}
                </p>
                <p className="mt-1 text-xl font-semibold tabular-nums text-[var(--fmkal-text-primary)]">
                  {formatBytes(usedNum)}{' '}
                  <span className="text-sm font-normal text-[var(--fmkal-text-secondary)]">
                    / {quotaNum === null ? t('status.quotaUnlimited') : formatBytes(quotaNum)}
                  </span>
                </p>
              </div>

              {quotaNum !== null && (
                <div className="w-full h-2 rounded-full bg-[var(--fmkal-surface-input)] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${pct}%`,
                      backgroundColor: 'var(--fmkal-glow-emerald)',
                    }}
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="rounded-xl px-3 py-2 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('analytics.totalFiles')}
                  </p>
                  <p className="text-base font-semibold tabular-nums text-[var(--fmkal-text-primary)]">
                    {analytics?.totalFiles ?? 0}
                  </p>
                </div>
                <div className="rounded-xl px-3 py-2 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('analytics.totalFolders')}
                  </p>
                  <p className="text-base font-semibold tabular-nums text-[var(--fmkal-text-primary)]">
                    {analytics?.totalFolders ?? 0}
                  </p>
                </div>
              </div>
            </div>

            <div className="shrink-0">
              <CircularQuotaRing
                usedBytes={usedNum}
                quotaBytes={quotaNum}
                size={88}
                strokeWidth={7}
                centerLabel={
                  quotaNum === null
                    ? '∞'
                    : `${quotaNum > 0 ? Math.min(100, Math.round((usedNum / quotaNum) * 100)) : 0}%`
                }
                ariaLabel={t('status.storageUsed')}
              />
            </div>
          </div>
        );
      }

      case 'storage-by-type': {
        const entries = analytics?.byType ?? [];
        const totalBytes = entries.reduce(
          (acc, entry) => acc + (Number(entry.bytes) || 0),
          0,
        );

        if (totalBytes <= 0) {
          return (
            <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
              {t('analytics.noData')}
            </p>
          );
        }

        const radius = 44;
        const circumference = 2 * Math.PI * radius;
        let cumulativeOffset = 0;

        return (
          <div className="flex flex-wrap items-center gap-6">
            <svg
              viewBox="0 0 120 120"
              className="w-32 h-32 shrink-0 -rotate-90"
              role="img"
              aria-label={t('analytics.byTypeTitle')}
            >
              <circle
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke="var(--fmkal-surface-input)"
                strokeWidth="14"
              />
              {entries.map((entry) => {
                const value = Number(entry.bytes) || 0;
                if (value <= 0) {
                  return null;
                }
                const ratio = value / totalBytes;
                const dashLength = ratio * circumference;
                const dashOffset = -cumulativeOffset;
                cumulativeOffset += dashLength;
                const meta = CATEGORY_META[entry.category];

                return (
                  <circle
                    key={entry.category}
                    cx="60"
                    cy="60"
                    r={radius}
                    fill="none"
                    stroke={meta.tokenVar}
                    strokeWidth="14"
                    strokeDasharray={`${dashLength} ${circumference}`}
                    strokeDashoffset={dashOffset}
                  />
                );
              })}
            </svg>

            <ul className="flex-1 min-w-[180px] grid grid-cols-1 sm:grid-cols-2 gap-2">
              {entries.map((entry) => {
                const meta = CATEGORY_META[entry.category];
                return (
                  <li
                    key={entry.category}
                    className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: meta.tokenVar }}
                        aria-hidden="true"
                      />
                      <span className="truncate text-[var(--fmkal-text-primary)]">
                        {t(meta.labelKey)}
                      </span>
                    </div>
                    <span className="text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                      {formatBytes(entry.bytes)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      }

      case 'largest-folders': {
        const largest = analytics?.largestFolders ?? [];
        if (largest.length === 0) {
          return (
            <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
              {t('analytics.noData')}
            </p>
          );
        }

        const maxBytes = Math.max(
          ...largest.map((f) => Number(f.bytes) || 0),
          1,
        );

        return (
          <ul className="flex flex-col gap-2.5">
            {largest.map((folder) => {
              const bytesNum = Number(folder.bytes) || 0;
              const pct = Math.max(4, Math.round((bytesNum / maxBytes) * 100));
              const tokenColor = resolveFolderToken(folder.colorHex);
              const barStyle: CSSProperties = {
                width: `${pct}%`,
                backgroundColor: tokenColor,
              };

              return (
                <li key={folder.id}>
                  <button
                    type="button"
                    onClick={() => onNavigate('files', folder.id)}
                    className="w-full text-left flex flex-col gap-1.5 p-2 rounded-xl hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-2 min-w-0 font-medium text-[var(--fmkal-text-primary)]">
                        <Folder
                          size={14}
                          style={{ color: tokenColor }}
                          fill="currentColor"
                          fillOpacity={0.22}
                          className="shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate">{folder.name}</span>
                      </span>
                      <span className="text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                        {formatBytes(folder.bytes)} · {folder.fileCount}{' '}
                        {t('analytics.filesCount')}
                      </span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-[var(--fmkal-surface-input)] overflow-hidden">
                      <div className="h-full rounded-full" style={barStyle} />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        );
      }

      case 'monthly-growth': {
        const growth = analytics?.monthlyGrowth ?? [];
        const byUser = analytics?.byUser ?? [];
        const maxMonthBytes = Math.max(
          ...growth.map((m) => Number(m.bytesAdded) || 0),
          1,
        );

        return (
          <div className="flex flex-col gap-5">
            {growth.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('analytics.noData')}
              </p>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox="0 0 600 170"
                  className="w-full min-w-[360px] h-44"
                  role="img"
                  aria-label={t('analytics.monthlyGrowthTitle')}
                >
                  <defs>
                    <linearGradient
                      id="fmkal-growth-bar"
                      x1="0"
                      y1="0"
                      x2="0"
                      y2="1"
                    >
                      <stop
                        offset="0%"
                        stopColor="var(--fmkal-glow-emerald)"
                        stopOpacity="0.95"
                      />
                      <stop
                        offset="100%"
                        stopColor="var(--fmkal-glow-teal)"
                        stopOpacity="0.35"
                      />
                    </linearGradient>
                  </defs>
                  {growth.map((entry, idx) => {
                    const bytes = Number(entry.bytesAdded) || 0;
                    const barMaxHeight = 108;
                    const barHeight = Math.max(
                      6,
                      Math.round((bytes / maxMonthBytes) * barMaxHeight),
                    );
                    const slotWidth = 600 / growth.length;
                    const barWidth = Math.min(44, slotWidth * 0.48);
                    const x = idx * slotWidth + (slotWidth - barWidth) / 2;
                    const y = 132 - barHeight;

                    return (
                      <g key={entry.month}>
                        <rect
                          x={x}
                          y={y}
                          width={barWidth}
                          height={barHeight}
                          rx={6}
                          fill="url(#fmkal-growth-bar)"
                        />
                        <text
                          x={x + barWidth / 2}
                          y={y - 6}
                          textAnchor="middle"
                          fontSize="10"
                          fill="var(--fmkal-text-secondary)"
                        >
                          {formatBytes(bytes)}
                        </text>
                        <text
                          x={x + barWidth / 2}
                          y={152}
                          textAnchor="middle"
                          fontSize="11"
                          fill="var(--fmkal-text-muted)"
                        >
                          {entry.month}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            {/* Admin-only User Storage Breakdown */}
            {byUser.length > 0 && (
              <div className="pt-3 border-t border-[var(--fmkal-surface-divider)]">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-muted)] mb-2">
                  {t('analytics.byUserTitle')}
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                      {byUser.map((u) => (
                        <tr key={u.userId}>
                          <td className="py-2 pr-3 font-medium text-[var(--fmkal-text-primary)]">
                            {u.displayName}{' '}
                            <span className="text-[var(--fmkal-text-muted)]">
                              (@{u.username})
                            </span>
                          </td>
                          <td className="py-2 text-right text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                            {formatBytes(u.usedBytes)} /{' '}
                            {u.quotaBytes === null
                              ? t('status.quotaUnlimited')
                              : formatBytes(u.quotaBytes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        );
      }

      case 'recent-files': {
        const recent = summary?.recentFiles ?? [];
        if (recent.length === 0) {
          return (
            <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
              {t('analytics.noData')}
            </p>
          );
        }
        return (
          <ul className="flex flex-col gap-1.5">
            {recent.slice(0, 6).map((file) => (
              <li key={file.id}>
                <button
                  type="button"
                  onClick={() => onNavigate('files', file.folderId)}
                  className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileIcon
                      size={15}
                      className="text-[var(--fmkal-glow-teal)] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate">
                      {file.name}
                    </span>
                  </div>
                  <span className="text-[11px] text-[var(--fmkal-text-muted)] whitespace-nowrap">
                    {formatBytes(file.sizeBytes)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        );
      }

      case 'favorites': {
        const favFolders = summary?.favoriteFolders ?? [];
        const favFiles = summary?.favoriteFiles ?? [];
        if (favFolders.length === 0 && favFiles.length === 0) {
          return (
            <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
              {t('analytics.noData')}
            </p>
          );
        }
        return (
          <ul className="flex flex-col gap-1.5">
            {favFolders.slice(0, 4).map((folder) => (
              <li key={`fav-folder-${folder.id}`}>
                <button
                  type="button"
                  onClick={() => onNavigate('files', folder.id)}
                  className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Folder
                      size={15}
                      style={{ color: resolveFolderToken(folder.colorHex) }}
                      fill="currentColor"
                      fillOpacity={0.22}
                      className="shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate">
                      {folder.name}
                    </span>
                  </div>
                  <Star
                    size={13}
                    className="text-[var(--fmkal-glow-amber)] shrink-0"
                    fill="currentColor"
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
            {favFiles.slice(0, 4).map((file) => (
              <li key={`fav-file-${file.id}`}>
                <button
                  type="button"
                  onClick={() => onNavigate('files', file.folderId)}
                  className="w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileIcon
                      size={15}
                      className="text-[var(--fmkal-glow-magenta)] shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-xs font-medium text-[var(--fmkal-text-primary)] truncate">
                      {file.name}
                    </span>
                  </div>
                  <Star
                    size={13}
                    className="text-[var(--fmkal-glow-amber)] shrink-0"
                    fill="currentColor"
                    aria-hidden="true"
                  />
                </button>
              </li>
            ))}
          </ul>
        );
      }

      case 'activity-feed': {
        const activities = summary?.recentActivities ?? [];
        if (activities.length === 0) {
          return (
            <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
              {t('activity.noActivity')}
            </p>
          );
        }
        return (
          <div className="flex flex-col gap-2">
            <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
              {activities.slice(0, 6).map((act) => (
                <li
                  key={act.id}
                  className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <span className="font-mono px-2 py-0.5 rounded-md bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)]">
                    {act.action}
                  </span>
                  <span className="text-[var(--fmkal-text-muted)]">
                    {formatDateTime(act.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end pt-1">
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => onNavigate('activity')}
                leftIcon={<Activity size={13} />}
              >
                {t('activity.title')}
              </GlassButton>
            </div>
          </div>
        );
      }

      case 'backup-status': {
        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
              <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span>{t('dashboard.serverHealth')}</span>
                <Activity
                  size={15}
                  className="text-[var(--fmkal-glow-emerald)]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 text-base font-semibold text-[var(--fmkal-text-primary)]">
                {statusText}
              </p>
            </div>

            <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
              <div className="flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span>{t('dashboard.backupStatus')}</span>
                <Database
                  size={15}
                  className="text-[var(--fmkal-glow-purple)]"
                  aria-hidden="true"
                />
              </div>
              <p className="mt-2 text-base font-semibold text-[var(--fmkal-text-primary)]">
                {health?.database === 'connected'
                  ? t('status.connected')
                  : t('status.disconnected')}
              </p>
            </div>
          </div>
        );
      }

      case 'quick-modules': {
        return (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {QUICK_MODULE_CARDS.map((card) => (
              <button
                key={card.id}
                type="button"
                onClick={() => onNavigate(card.id)}
                className="flex flex-col items-start gap-3 p-3.5 rounded-2xl bg-[var(--fmkal-surface-input)] hover:bg-[var(--fmkal-surface-glass-hover)] border border-[var(--fmkal-border-glass)] hover:border-[var(--fmkal-border-strong)] transition-all hover:-translate-y-0.5 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fmkal-accent-electric)]"
              >
                <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
                  {card.icon}
                </div>
                <span className="font-medium text-xs text-[var(--fmkal-text-primary)]">
                  {t(card.titleKey)}
                </span>
              </button>
            ))}
          </div>
        );
      }
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Header & Customize Controls */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex flex-col gap-1">
          <h1 className="text-2xl md:text-3xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
            {t('brand.cloud')} — {t('dashboard.title')}
          </h1>
          <p className="text-sm text-[var(--fmkal-text-secondary)]">
            {t('dashboard.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {customizeMode ? (
            <>
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={handleResetLayout}
                leftIcon={<RotateCcw size={14} />}
              >
                {t('widgets.resetLayout')}
              </GlassButton>
              <GlassButton
                variant="glass"
                size="sm"
                onClick={() => setCustomizeMode(false)}
              >
                {t('common.cancel')}
              </GlassButton>
              <GlassButton
                variant="emerald"
                size="sm"
                loading={savingLayout}
                onClick={() => void handleSaveLayout()}
                leftIcon={<Save size={14} />}
              >
                {t('widgets.saveLayout')}
              </GlassButton>
            </>
          ) : (
            <GlassButton
              variant="glass"
              size="sm"
              onClick={() => setCustomizeMode(true)}
              leftIcon={
                savedFeedback ? (
                  <Check size={14} className="text-[var(--fmkal-accent-emerald)]" />
                ) : (
                  <SlidersHorizontal size={14} />
                )
              }
            >
              {t('dashboard.customizeDashboard')}
            </GlassButton>
          )}
        </div>
      </section>

      {/* Customize Mode Hint */}
      {customizeMode && (
        <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-2xl border border-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)] text-xs font-medium text-[var(--fmkal-text-primary)]">
          <GripVertical
            size={15}
            className="text-[var(--fmkal-accent-electric)] shrink-0"
            aria-hidden="true"
          />
          <span>
            {t('widgets.customizeMode')} — {t('widgets.dragHint')}
          </span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <AlertTriangle
            size={16}
            className="text-[var(--fmkal-accent-danger)] shrink-0"
            aria-hidden="true"
          />
          <span>{error}</span>
        </div>
      )}

      {/* Loading State */}
      {loading ? (
        <GlassCardSkeletonGrid
          count={6}
          columnsClass="grid-cols-1 lg:grid-cols-2"
          cardHeightClass="h-44"
        />
      ) : (
        <>
          {/* v2 Distributed Storage Pool Summary Card */}
          {summary?.v2Pool && (
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]">
                    <Layers size={20} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <h2 className="text-sm sm:text-base font-semibold tracking-tight text-[var(--fmkal-text-primary)] truncate">
                      {t('dashboard.v2Pool.title')}
                    </h2>
                    <p className="text-xs text-[var(--fmkal-text-secondary)]">
                      {t('dashboard.v2Pool.subtitle')}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)]">
                    <span
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full ${
                        summary.v2Pool.onlineDevices > 0
                          ? 'bg-[var(--fmkal-accent-emerald)] shadow-[0_0_8px_var(--fmkal-accent-emerald)]'
                          : 'bg-[var(--fmkal-text-muted)]'
                      }`}
                    />
                    <div className="flex flex-col leading-tight">
                      <span className="text-[10px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                        {t('dashboard.v2Pool.onlineDevices')}
                      </span>
                      <span className="text-xs font-semibold font-mono text-[var(--fmkal-text-primary)]">
                        {summary.v2Pool.onlineDevices} /{' '}
                        {summary.v2Pool.totalDevices}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col px-3 py-1.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] leading-tight">
                    <span className="text-[10px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                      {t('dashboard.v2Pool.totalCapacity')}
                    </span>
                    <span className="text-xs font-semibold font-mono text-[var(--fmkal-text-primary)]">
                      {formatBytes(summary.v2Pool.totalBytes)}
                    </span>
                  </div>

                  <div className="flex flex-col px-3 py-1.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] leading-tight">
                    <span className="text-[10px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                      {t('dashboard.v2Pool.freeCapacity')}
                    </span>
                    <span className="text-xs font-semibold font-mono text-[var(--fmkal-accent-emerald)]">
                      {formatBytes(summary.v2Pool.freeBytes)}
                    </span>
                  </div>

                  {summary.v2Pool.pendingOpsCount > 0 && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-medium border border-[var(--fmkal-accent-warning)]/35 bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]">
                      {t('dashboard.v2Pool.pendingOps')}:{' '}
                      <strong className="font-mono">
                        {summary.v2Pool.pendingOpsCount}
                      </strong>
                    </span>
                  )}

                  <GlassButton
                    variant="primary"
                    size="sm"
                    onClick={() => onNavigate('devices')}
                    leftIcon={<Laptop size={14} aria-hidden="true" />}
                  >
                    {t('dashboard.v2Pool.openDevices')}
                  </GlassButton>
                </div>
              </div>
            </AmbientGlowCard>
          )}

          {/* 12-Column Responsive Glassy Widget Grid */}
          <section className="grid grid-cols-12 gap-4">
          {visibleWidgets.map((widget) => {
            const isDragging = draggedId === widget.id;
            const isDropTarget =
              dragOverId === widget.id && draggedId !== widget.id;

            return (
              <div
                key={widget.id}
                draggable={customizeMode}
                onDragStart={(event) => handleDragStart(event, widget.id)}
                onDragOver={(event) => handleDragOver(event, widget.id)}
                onDrop={(event) => handleDrop(event, widget.id)}
                onDragEnd={handleDragEnd}
                className={`${getWidgetSpanClass(widget.size)} transition-all ${
                  customizeMode ? 'cursor-grab active:cursor-grabbing' : ''
                } ${isDragging ? 'opacity-50 scale-[0.99]' : ''} ${
                  isDropTarget
                    ? 'ring-2 ring-[var(--fmkal-accent-electric)] rounded-3xl'
                    : ''
                } ${!widget.visible && customizeMode ? 'opacity-55' : ''}`}
              >
                <AmbientGlowCard
                  glow={WIDGET_GLOW_MAP[widget.id]}
                  glowIntensity="subtle"
                  padding="md"
                  className="h-full"
                >
                  <div className="flex flex-col gap-4 h-full">
                    <header className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {customizeMode && (
                          <GripVertical
                            size={15}
                            className="text-[var(--fmkal-text-muted)] shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-secondary)] truncate">
                          {t(WIDGET_TITLE_KEYS[widget.id])}
                        </h2>
                      </div>

                      {customizeMode ? (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCycleWidgetSize(widget.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)] hover:border-[var(--fmkal-border-strong)] cursor-pointer"
                            title={sizeLabel(widget.size)}
                          >
                            <Maximize2 size={11} aria-hidden="true" />
                            <span>{sizeLabel(widget.size)}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              handleToggleWidgetVisibility(widget.id)
                            }
                            aria-label={
                              widget.visible
                                ? t('widgets.hideWidget')
                                : t('widgets.showWidget')
                            }
                            title={
                              widget.visible
                                ? t('widgets.hideWidget')
                                : t('widgets.showWidget')
                            }
                            className="p-1.5 rounded-lg bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                          >
                            {widget.visible ? (
                              <Eye size={13} aria-hidden="true" />
                            ) : (
                              <EyeOff size={13} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      ) : widget.id === 'storage-overview' ? (
                        <HardDrive
                          size={16}
                          className="text-[var(--fmkal-glow-emerald)] shrink-0"
                          aria-hidden="true"
                        />
                      ) : widget.id === 'backup-status' ? (
                        <Shield
                          size={16}
                          className="text-[var(--fmkal-glow-emerald)] shrink-0"
                          aria-hidden="true"
                        />
                      ) : null}
                    </header>

                    <div className="flex-1">{renderWidgetBody(widget.id)}</div>
                  </div>
                </AmbientGlowCard>
              </div>
            );
          })}
          </section>
        </>
      )}
    </div>
  );
}
