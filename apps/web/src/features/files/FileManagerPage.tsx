import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  ChangeEvent,
  CSSProperties,
  DragEvent,
  FormEvent,
  ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  FolderUp,
  HardDrive,
  History,
  Info,
  Layers,
  LayoutGrid,
  Link2,
  List,
  Loader2,
  MoreVertical,
  Palette,
  Pencil,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import { AclPermission, UserRole } from '@fmkal/shared';
import type {
  DirectoryBreadcrumb,
  FileItemDto,
  FileVersionDto,
  FolderItemDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassCardSkeletonGrid,
  GlassInput,
  useToast,
} from '../../design-system';
import type {
  AmbientGlowVariant,
  CyberGlassModalState,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { UnifiedDevicesFilesView } from '../devices/UnifiedDevicesFilesView';
import { fetchPhotoThumbnailUrl } from '../photos/photosApi';
import {
  createPublicLink,
  createShareAcl,
} from '../sharing/sharingApi';
import {
  copyFile,
  createFolder,
  createZip,
  deleteFile,
  deleteFolder,
  deleteTrashItem,
  emptyTrash,
  fetchFileBlob,
  listDirectory,
  listTrash,
  listVersions,
  restoreTrashItem,
  restoreVersion,
  unzipFile,
  updateFile,
  updateFolder,
  uploadFilesWithProgress,
} from './filesApi';
import type { TrashItemType } from './filesApi';

type StorageViewMode = 'unified' | 'classic';
type FileTab = 'all' | 'favorites' | 'trash';
type ViewMode = 'list' | 'grid';
type PreviewKind = 'image' | 'pdf' | 'text' | 'audio' | 'video' | 'unsupported';

interface FolderColorPreset {
  readonly id: AmbientGlowVariant;
  readonly hex: string;
  readonly tokenVar: string;
  readonly softTokenVar: string;
}

const FOLDER_COLOR_PRESETS: readonly FolderColorPreset[] = [
  {
    id: 'amber',
    hex: '#fbbf24',
    tokenVar: 'var(--fmkal-glow-amber)',
    softTokenVar: 'var(--fmkal-glow-amber-soft)',
  },
  {
    id: 'cyan',
    hex: '#22d3ee',
    tokenVar: 'var(--fmkal-glow-cyan)',
    softTokenVar: 'var(--fmkal-glow-cyan-soft)',
  },
  {
    id: 'blue',
    hex: '#3b82f6',
    tokenVar: 'var(--fmkal-glow-blue)',
    softTokenVar: 'var(--fmkal-glow-blue-soft)',
  },
  {
    id: 'purple',
    hex: '#a855f7',
    tokenVar: 'var(--fmkal-glow-purple)',
    softTokenVar: 'var(--fmkal-glow-purple-soft)',
  },
  {
    id: 'magenta',
    hex: '#e879f9',
    tokenVar: 'var(--fmkal-glow-magenta)',
    softTokenVar: 'var(--fmkal-glow-magenta-soft)',
  },
  {
    id: 'crimson',
    hex: '#f43f5e',
    tokenVar: 'var(--fmkal-glow-crimson)',
    softTokenVar: 'var(--fmkal-glow-crimson-soft)',
  },
  {
    id: 'emerald',
    hex: '#10b981',
    tokenVar: 'var(--fmkal-glow-emerald)',
    softTokenVar: 'var(--fmkal-glow-emerald-soft)',
  },
  {
    id: 'teal',
    hex: '#14b8a6',
    tokenVar: 'var(--fmkal-glow-teal)',
    softTokenVar: 'var(--fmkal-glow-teal-soft)',
  },
] as const;

interface FolderModalState {
  readonly mode: 'create' | 'edit';
  readonly folder: FolderItemDto | null;
  readonly name: string;
  readonly colorHex: string | null;
}

interface PreviewState {
  readonly file: FileItemDto;
  readonly kind: PreviewKind;
  readonly objectUrl: string | null;
  readonly textContent: string | null;
  readonly loading: boolean;
  readonly error: string | null;
}

const fileThumbCache = new Map<string, string>();

export function clearFileThumbCache(): void {
  for (const url of fileThumbCache.values()) {
    URL.revokeObjectURL(url);
  }
  fileThumbCache.clear();
}

function FileImageThumb({
  file,
  className,
  fallback,
}: {
  readonly file: FileItemDto;
  readonly className: string;
  readonly fallback: ReactNode;
}) {
  const [src, setSrc] = useState<string | null>(
    () => fileThumbCache.get(file.id) ?? null,
  );
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    const cached = fileThumbCache.get(file.id);
    if (cached) {
      setSrc(cached);
      setFailed(false);
      return;
    }
    let cancelled = false;
    setFailed(false);

    void fetchPhotoThumbnailUrl(file.id, 'sm')
      .catch(async () => {
        const { objectUrl } = await fetchFileBlob(file.id, true);
        return objectUrl;
      })
      .then((url) => {
        if (!cancelled) {
          fileThumbCache.set(file.id, url);
          setSrc(url);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [file.id]);

  if (failed || !src) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={src}
      alt={file.name}
      loading="lazy"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}

interface VersionsModalState {
  readonly file: FileItemDto;
  readonly versions: readonly FileVersionDto[];
  readonly loading: boolean;
  readonly restoringId: string | null;
  readonly error: string | null;
  readonly successMessage: string | null;
}

interface FileWithRelativePath extends File {
  readonly webkitRelativePath: string;
}

function findColorPreset(colorHex: string | null): FolderColorPreset {
  if (!colorHex) {
    return FOLDER_COLOR_PRESETS[0];
  }
  const normalized = colorHex.trim().toLowerCase();
  return (
    FOLDER_COLOR_PRESETS.find((preset) => preset.hex === normalized) ??
    FOLDER_COLOR_PRESETS[0]
  );
}

function resolveFolderGlow(colorHex: string | null): AmbientGlowVariant {
  return findColorPreset(colorHex).id;
}

function resolveFolderColorStyle(colorHex: string | null): CSSProperties {
  const preset = findColorPreset(colorHex);
  return { color: preset.tokenVar };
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

function isZipArchive(file: FileItemDto): boolean {
  const lowerName = file.name.toLowerCase();
  const lowerMime = file.mimeType.toLowerCase();
  return (
    lowerName.endsWith('.zip') ||
    lowerMime === 'application/zip' ||
    lowerMime === 'application/x-zip-compressed'
  );
}

function detectPreviewKind(mimeType: string, fileName: string): PreviewKind {
  const mime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();

  if (mime.startsWith('image/') && !mime.includes('svg')) {
    return 'image';
  }
  if (mime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return 'pdf';
  }
  if (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    lowerName.endsWith('.md') ||
    lowerName.endsWith('.txt') ||
    lowerName.endsWith('.json') ||
    lowerName.endsWith('.csv') ||
    lowerName.endsWith('.log')
  ) {
    return 'text';
  }
  if (mime.startsWith('audio/')) {
    return 'audio';
  }
  if (mime.startsWith('video/')) {
    return 'video';
  }
  return 'unsupported';
}

function renderFileTypeIcon(file: FileItemDto, size = 18): ReactNode {
  const mime = file.mimeType.toLowerCase();
  if (isZipArchive(file)) {
    return (
      <FileArchive
        size={size}
        className="text-[var(--fmkal-glow-amber)] shrink-0"
      />
    );
  }
  if (mime.startsWith('image/')) {
    return (
      <FileImage
        size={size}
        className="text-[var(--fmkal-glow-purple)] shrink-0"
      />
    );
  }
  if (mime.startsWith('video/')) {
    return (
      <FileVideo
        size={size}
        className="text-[var(--fmkal-glow-crimson)] shrink-0"
      />
    );
  }
  if (mime.startsWith('audio/')) {
    return (
      <FileAudio
        size={size}
        className="text-[var(--fmkal-glow-emerald)] shrink-0"
      />
    );
  }
  if (mime === 'application/pdf') {
    return (
      <FileText
        size={size}
        className="text-[var(--fmkal-glow-magenta)] shrink-0"
      />
    );
  }
  if (mime.startsWith('text/') || mime === 'application/json') {
    return (
      <FileCode
        size={size}
        className="text-[var(--fmkal-glow-cyan)] shrink-0"
      />
    );
  }
  return (
    <FileIcon size={size} className="text-[var(--fmkal-glow-blue)] shrink-0" />
  );
}

export interface FileManagerPageProps {
  readonly initialFolderId?: string | null;
  readonly onFolderChange?: (folderId: string | null) => void;
  readonly onOpenDevices?: () => void;
}

interface QuickShareTarget {
  readonly id: string;
  readonly type: 'folder' | 'file';
  readonly name: string;
}

interface MoveTarget {
  readonly id: string;
  readonly type: 'folder' | 'file';
  readonly name: string;
}

const SHARE_PERMISSIONS: readonly AclPermission[] = [
  AclPermission.READ,
  AclPermission.WRITE,
  AclPermission.EDIT,
  AclPermission.DELETE,
];

export function FileManagerPage({
  initialFolderId = null,
  onFolderChange,
  onOpenDevices,
}: FileManagerPageProps = {}) {
  const { t, i18n } = useTranslation();
  const { user, refreshProfile } = useAuth();
  const { showToast } = useToast();
  const isDemo = user?.role === UserRole.DEMO;

  // Top-level storage mode switcher (v2 Distributed Pool vs Classic Server Storage)
  const [storageViewMode, setStorageViewMode] = useState<StorageViewMode>(() =>
    isDemo || initialFolderId ? 'classic' : 'unified',
  );

  // Navigation & view state
  const [activeTab, setActiveTab] = useState<FileTab>('all');
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(
    initialFolderId,
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');

  // Sync external folder navigation (Ctrl+K search or URL hash back/forward)
  useEffect(() => {
    setCurrentFolderId(initialFolderId ?? null);
    if (initialFolderId) {
      setStorageViewMode('classic');
      setActiveTab('all');
    }
  }, [initialFolderId]);

  const navigateToFolder = useCallback(
    (nextId: string | null): void => {
      setCurrentFolderId(nextId);
      onFolderChange?.(nextId);
    },
    [onFolderChange],
  );

  // Listing state
  const [breadcrumbs, setBreadcrumbs] = useState<readonly DirectoryBreadcrumb[]>(
    [],
  );
  const [folders, setFolders] = useState<readonly FolderItemDto[]>([]);
  const [files, setFiles] = useState<readonly FileItemDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Selection state
  const [selectedFolderIds, setSelectedFolderIds] = useState<
    ReadonlySet<string>
  >(new Set());
  const [selectedFileIds, setSelectedFileIds] = useState<ReadonlySet<string>>(
    new Set(),
  );

  // Upload & Drag/Drop state
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [isDragOver, setIsDragOver] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  // Quick Share Modal state
  const [shareTarget, setShareTarget] = useState<QuickShareTarget | null>(null);
  const [shareIdentifier, setShareIdentifier] = useState<string>('');
  const [sharePerms, setSharePerms] = useState<readonly AclPermission[]>([
    AclPermission.READ,
  ]);
  const [shareBusy, setShareBusy] = useState<boolean>(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [quickLinkPassword, setQuickLinkPassword] = useState<string>('');
  const [quickLinkBusy, setQuickLinkBusy] = useState<boolean>(false);

  // Move Modal state
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null);
  const [moveDestFolderId, setMoveDestFolderId] = useState<string>('');
  const [moveOptions, setMoveOptions] = useState<readonly FolderItemDto[]>([]);
  const [moveBusy, setMoveBusy] = useState<boolean>(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  // Modals state
  const [folderModal, setFolderModal] = useState<FolderModalState | null>(null);
  const [folderModalBusy, setFolderModalBusy] = useState<boolean>(false);
  const [folderModalError, setFolderModalError] = useState<string | null>(null);

  const [renameFileTarget, setRenameFileTarget] =
    useState<FileItemDto | null>(null);
  const [renameFileValue, setRenameFileValue] = useState<string>('');
  const [renameFileBusy, setRenameFileBusy] = useState<boolean>(false);
  const [renameFileError, setRenameFileError] = useState<string | null>(null);

  const [zipModalOpen, setZipModalOpen] = useState<boolean>(false);
  const [zipArchiveName, setZipArchiveName] = useState<string>('');
  const [zipBusy, setZipBusy] = useState<boolean>(false);
  const [zipError, setZipError] = useState<string | null>(null);

  const [previewState, setPreviewState] = useState<PreviewState | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const [versionsModal, setVersionsModal] =
    useState<VersionsModalState | null>(null);

  const [emptyTrashModalOpen, setEmptyTrashModalOpen] =
    useState<boolean>(false);
  const [emptyTrashBusy, setEmptyTrashBusy] = useState<boolean>(false);

  // Nextcloud-style 3-dot Action Sheet, Details Modal & Bulk Operations
  const [actionMenuTarget, setActionMenuTarget] = useState<
    | { readonly type: 'folder'; readonly folder: FolderItemDto }
    | { readonly type: 'file'; readonly file: FileItemDto }
    | null
  >(null);
  const [detailsTarget, setDetailsTarget] = useState<
    | { readonly type: 'folder'; readonly folder: FolderItemDto }
    | { readonly type: 'file'; readonly file: FileItemDto }
    | null
  >(null);
  const [bulkBusy, setBulkBusy] = useState<boolean>(false);
  const [bulkMoveMode, setBulkMoveMode] = useState<'move' | 'copy' | null>(
    null,
  );

  // Enable webkitdirectory on folder input cleanly without any casts
  useEffect(() => {
    const input = folderInputRef.current;
    if (input) {
      input.setAttribute('webkitdirectory', '');
      input.setAttribute('directory', '');
    }
  }, [storageViewMode]);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 260);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  // Cleanup preview ObjectURL on unmount
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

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

  const formatDateTime = useCallback(
    (isoString: string | null): string => {
      if (!isoString) {
        return '—';
      }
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

  const clearSelection = useCallback((): void => {
    setSelectedFolderIds(new Set());
    setSelectedFileIds(new Set());
  }, []);

  const loadContent = useCallback(async (): Promise<void> => {
    setLoading(true);
    setBannerError(null);

    try {
      if (activeTab === 'trash') {
        const trashData = await listTrash();
        setBreadcrumbs([]);
        setFolders(trashData.folders);
        setFiles(trashData.files);
      } else {
        const listing = await listDirectory({
          folderId: activeTab === 'all' ? currentFolderId : null,
          search: debouncedSearch || undefined,
          favoritesOnly: activeTab === 'favorites' ? true : undefined,
        });
        setBreadcrumbs(listing.breadcrumbs);
        setFolders(listing.folders);
        setFiles(listing.files);
      }
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [activeTab, currentFolderId, debouncedSearch, resolveError]);

  useEffect(() => {
    if (storageViewMode !== 'classic') {
      return;
    }
    clearSelection();
    void loadContent();
  }, [storageViewMode, clearSelection, loadContent]);

  const totalSelectedCount = selectedFolderIds.size + selectedFileIds.size;

  const filteredTrashFolders = useMemo(() => {
    if (activeTab !== 'trash' || !debouncedSearch) {
      return folders;
    }
    const q = debouncedSearch.toLowerCase();
    return folders.filter((item) => item.name.toLowerCase().includes(q));
  }, [activeTab, debouncedSearch, folders]);

  const filteredTrashFiles = useMemo(() => {
    if (activeTab !== 'trash' || !debouncedSearch) {
      return files;
    }
    const q = debouncedSearch.toLowerCase();
    return files.filter((item) => item.name.toLowerCase().includes(q));
  }, [activeTab, debouncedSearch, files]);

  const displayedFolders =
    activeTab === 'trash' ? filteredTrashFolders : folders;
  const displayedFiles = activeTab === 'trash' ? filteredTrashFiles : files;

  // --- Selection helpers ---
  const toggleFolderSelection = (folderId: string): void => {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) {
        next.delete(folderId);
      } else {
        next.add(folderId);
      }
      return next;
    });
  };

  const toggleFileSelection = (fileId: string): void => {
    setSelectedFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        next.add(fileId);
      }
      return next;
    });
  };

  // --- Navigation ---
  const handleSelectTab = (tab: FileTab): void => {
    setActiveTab(tab);
    if (tab !== 'all') {
      navigateToFolder(null);
    }
  };

  const handleOpenFolder = (folderId: string): void => {
    if (activeTab === 'trash') {
      return;
    }
    setActiveTab('all');
    navigateToFolder(folderId);
  };

  const allItemsSelected =
    activeTab !== 'trash' &&
    displayedFolders.length + displayedFiles.length > 0 &&
    selectedFolderIds.size === displayedFolders.length &&
    selectedFileIds.size === displayedFiles.length;

  const toggleSelectAll = (): void => {
    if (allItemsSelected) {
      clearSelection();
    } else {
      setSelectedFolderIds(new Set(displayedFolders.map((f) => f.id)));
      setSelectedFileIds(new Set(displayedFiles.map((f) => f.id)));
    }
  };

  // --- Quick Share & Move handlers ---
  const openQuickShareModal = (target: QuickShareTarget): void => {
    if (isDemo) {
      showToast('info', t('sharing.demoSharingLocked'));
      return;
    }
    setShareTarget(target);
    setShareIdentifier('');
    setSharePerms([AclPermission.READ]);
    setShareError(null);
    setQuickLinkPassword('');
  };

  const handleSubmitQuickShare = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!shareTarget || !shareIdentifier.trim()) {
      return;
    }
    setShareBusy(true);
    setShareError(null);
    try {
      await createShareAcl({
        folderId: shareTarget.type === 'folder' ? shareTarget.id : undefined,
        fileId: shareTarget.type === 'file' ? shareTarget.id : undefined,
        targetIdentifier: shareIdentifier.trim(),
        permissions: [...sharePerms],
      });
      showToast('success', `${t('sharing.createShare')}: ${shareTarget.name}`);
      setShareTarget(null);
    } catch (error: unknown) {
      setShareError(resolveError(error));
    } finally {
      setShareBusy(false);
    }
  };

  const handleCreateQuickPublicLink = async (): Promise<void> => {
    if (!shareTarget) {
      return;
    }
    setQuickLinkBusy(true);
    setShareError(null);
    try {
      const link = await createPublicLink({
        folderId: shareTarget.type === 'folder' ? shareTarget.id : undefined,
        fileId: shareTarget.type === 'file' ? shareTarget.id : undefined,
        password: quickLinkPassword.trim() || undefined,
        allowDownload: true,
      });
      const url = `${window.location.origin}/#/public/${link.token}`;
      await navigator.clipboard.writeText(url).catch(() => undefined);
      showToast('success', t('sharing.linkCopied'));
      setShareTarget(null);
    } catch (error: unknown) {
      setShareError(resolveError(error));
    } finally {
      setQuickLinkBusy(false);
    }
  };

  const loadAllFoldersTree = useCallback(
    async (excludeIds: ReadonlySet<string>): Promise<FolderItemDto[]> => {
      const collected: FolderItemDto[] = [];
      const visited = new Set<string>();

      const walk = async (
        parentId: string | undefined,
        prefix: string,
        depth: number,
      ): Promise<void> => {
        if (depth > 4) {
          return;
        }
        const dir = await listDirectory({ folderId: parentId });
        for (const f of dir.folders) {
          if (visited.has(f.id) || excludeIds.has(f.id)) {
            continue;
          }
          visited.add(f.id);
          const displayName = prefix ? `${prefix} / ${f.name}` : f.name;
          collected.push({ ...f, name: displayName });
          await walk(f.id, displayName, depth + 1);
        }
      };

      await walk(undefined, '', 0);
      return collected;
    },
    [],
  );

  const openMoveModal = async (target: MoveTarget): Promise<void> => {
    setMoveTarget(target);
    setMoveDestFolderId('');
    setMoveError(null);
    const exclude = new Set<string>(target.type === 'folder' ? [target.id] : []);
    try {
      const tree = await loadAllFoldersTree(exclude);
      setMoveOptions(tree);
    } catch {
      setMoveOptions(folders.filter((f) => !exclude.has(f.id)));
    }
  };

  const handleSubmitMove = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!moveTarget && !bulkMoveMode) {
      return;
    }
    const destId = moveDestFolderId || null;
    setMoveBusy(true);
    setMoveError(null);
    try {
      if (bulkMoveMode === 'move') {
        const folderIds = Array.from(selectedFolderIds).filter(
          (id) => id !== destId,
        );
        const fileIds = Array.from(selectedFileIds);
        await Promise.all([
          ...folderIds.map((id) => updateFolder(id, { parentId: destId })),
          ...fileIds.map((id) => updateFile(id, { folderId: destId })),
        ]);
        const count = folderIds.length + fileIds.length;
        showToast('success', t('files.bulkMoved', { count }));
        clearSelection();
        setBulkMoveMode(null);
        await loadContent();
      } else if (bulkMoveMode === 'copy') {
        const fileIds = Array.from(selectedFileIds);
        await Promise.all(
          fileIds.map(async (id) => {
            const copied = await copyFile(id);
            if (destId !== currentFolderId) {
              await updateFile(copied.id, { folderId: destId });
            }
          }),
        );
        showToast('success', t('files.bulkCopied', { count: fileIds.length }));
        clearSelection();
        setBulkMoveMode(null);
        await loadContent();
        await refreshProfile();
      } else if (moveTarget) {
        if (moveTarget.type === 'folder') {
          await updateFolder(moveTarget.id, { parentId: destId });
        } else {
          await updateFile(moveTarget.id, { folderId: destId });
        }
        showToast('success', `${t('files.move')}: ${moveTarget.name}`);
        setMoveTarget(null);
        await loadContent();
      }
    } catch (error: unknown) {
      setMoveError(resolveError(error));
    } finally {
      setMoveBusy(false);
    }
  };

  const openBulkFolderPicker = async (mode: 'move' | 'copy'): Promise<void> => {
    setBulkMoveMode(mode);
    setMoveTarget(null);
    setMoveDestFolderId('');
    setMoveError(null);
    const exclude =
      mode === 'move' ? new Set<string>(selectedFolderIds) : new Set<string>();
    try {
      const tree = await loadAllFoldersTree(exclude);
      setMoveOptions(tree);
    } catch {
      setMoveOptions(folders.filter((f) => !exclude.has(f.id)));
    }
  };

  const handleBulkFavorite = async (): Promise<void> => {
    const folderIds = Array.from(selectedFolderIds);
    const fileIds = Array.from(selectedFileIds);
    const count = folderIds.length + fileIds.length;
    if (count === 0) {
      return;
    }
    setBulkBusy(true);
    try {
      await Promise.all([
        ...folderIds.map((id) => updateFolder(id, { isFavorite: true })),
        ...fileIds.map((id) => updateFile(id, { isFavorite: true })),
      ]);
      showToast('success', t('files.bulkFavorited', { count }));
      clearSelection();
      await loadContent();
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkDelete = async (): Promise<void> => {
    const folderIds = Array.from(selectedFolderIds);
    const fileIds = Array.from(selectedFileIds);
    const count = folderIds.length + fileIds.length;
    if (count === 0) {
      return;
    }
    setBulkBusy(true);
    try {
      await Promise.all([
        ...folderIds.map((id) => deleteFolder(id)),
        ...fileIds.map((id) => deleteFile(id)),
      ]);
      showToast('info', t('files.bulkDeleted', { count }));
      clearSelection();
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setBulkBusy(false);
    }
  };

  const handleDownloadFolderAsZip = async (
    folder: FolderItemDto,
  ): Promise<void> => {
    setZipBusy(true);
    try {
      const zipFile = await createZip({
        folderIds: [folder.id],
        fileIds: [],
        archiveName: `${folder.name}.zip`,
        targetFolderId: currentFolderId ?? undefined,
      });
      await handleDownloadFile(zipFile);
      // Clean up temporary zip file so it does not clutter storage or quota
      await deleteFile(zipFile.id).catch(() => undefined);
      await deleteTrashItem('file', zipFile.id).catch(() => undefined);
      await loadContent();
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setZipBusy(false);
    }
  };

  // --- Upload handlers ---
  const performUpload = useCallback(
    async (incomingFiles: FileList | readonly File[]): Promise<void> => {
      const fileList = Array.from(incomingFiles);
      if (fileList.length === 0 || activeTab === 'trash') {
        return;
      }

      setIsUploading(true);
      setUploadProgress(0);
      setBannerError(null);

      const relativePaths = fileList.map((file) => {
        const withPath = file as FileWithRelativePath;
        return withPath.webkitRelativePath || file.name;
      });
      const hasNestedPaths = relativePaths.some((p) => p.includes('/'));

      try {
        await uploadFilesWithProgress(
          fileList,
          activeTab === 'all' ? currentFolderId : null,
          (pct) => setUploadProgress(pct),
          hasNestedPaths ? relativePaths : undefined,
        );
        showToast('success', `${t('files.uploadFiles')} (${fileList.length})`);
        await loadContent();
        await refreshProfile();
      } catch (error: unknown) {
        const msg = resolveError(error);
        setBannerError(msg);
        showToast('error', msg);
      } finally {
        setIsUploading(false);
        setUploadProgress(0);
      }
    },
    [
      activeTab,
      currentFolderId,
      loadContent,
      refreshProfile,
      resolveError,
      showToast,
      t,
    ],
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const selected = event.target.files;
    if (selected && selected.length > 0) {
      void performUpload(selected);
    }
    event.target.value = '';
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    if (activeTab === 'trash') {
      return;
    }
    dragDepthRef.current += 1;
    setIsDragOver(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragOver(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = 0;
    setIsDragOver(false);

    if (activeTab === 'trash') {
      return;
    }
    const droppedFiles = event.dataTransfer.files;
    if (droppedFiles.length > 0) {
      void performUpload(droppedFiles);
    }
  };

  // --- Folder create / edit modal ---
  const openCreateFolderModal = (): void => {
    setFolderModalError(null);
    setFolderModal({
      mode: 'create',
      folder: null,
      name: '',
      colorHex: FOLDER_COLOR_PRESETS[0].hex,
    });
  };

  const openEditFolderModal = (folder: FolderItemDto): void => {
    setFolderModalError(null);
    setFolderModal({
      mode: 'edit',
      folder,
      name: folder.name,
      colorHex: folder.colorHex ?? FOLDER_COLOR_PRESETS[0].hex,
    });
  };

  const handleSubmitFolderModal = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!folderModal) {
      return;
    }
    const trimmedName = folderModal.name.trim();
    if (!trimmedName) {
      return;
    }

    setFolderModalBusy(true);
    setFolderModalError(null);

    try {
      if (folderModal.mode === 'create') {
        await createFolder({
          parentId: activeTab === 'all' ? currentFolderId : null,
          name: trimmedName,
          colorHex: folderModal.colorHex,
        });
      } else if (folderModal.folder) {
        await updateFolder(folderModal.folder.id, {
          name: trimmedName,
          colorHex: folderModal.colorHex,
        });
      }
      setFolderModal(null);
      await loadContent();
    } catch (error: unknown) {
      setFolderModalError(resolveError(error));
    } finally {
      setFolderModalBusy(false);
    }
  };

  // --- Folder & File quick actions ---
  const handleToggleFolderFavorite = async (
    folder: FolderItemDto,
  ): Promise<void> => {
    setBusyActionId(folder.id);
    setBannerError(null);
    try {
      await updateFolder(folder.id, { isFavorite: !folder.isFavorite });
      await loadContent();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDeleteFolder = async (folder: FolderItemDto): Promise<void> => {
    setBusyActionId(folder.id);
    setBannerError(null);
    try {
      await deleteFolder(folder.id);
      await loadContent();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleToggleFileFavorite = async (file: FileItemDto): Promise<void> => {
    setBusyActionId(file.id);
    setBannerError(null);
    try {
      await updateFile(file.id, { isFavorite: !file.isFavorite });
      await loadContent();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleCopyFile = async (file: FileItemDto): Promise<void> => {
    setBusyActionId(file.id);
    setBannerError(null);
    try {
      await copyFile(file.id);
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDeleteFile = async (file: FileItemDto): Promise<void> => {
    setBusyActionId(file.id);
    setBannerError(null);
    try {
      await deleteFile(file.id);
      await loadContent();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDownloadFile = async (file: FileItemDto): Promise<void> => {
    setBusyActionId(file.id);
    setBannerError(null);
    try {
      const { objectUrl } = await fetchFileBlob(file.id, false);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = file.name;
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, 1500);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleUnzipFile = async (file: FileItemDto): Promise<void> => {
    setBusyActionId(file.id);
    setBannerError(null);
    try {
      await unzipFile(file.id);
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  // --- Rename file modal ---
  const openRenameFileModal = (file: FileItemDto): void => {
    setRenameFileError(null);
    setRenameFileTarget(file);
    setRenameFileValue(file.name);
  };

  const handleSubmitRenameFile = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!renameFileTarget) {
      return;
    }
    const trimmed = renameFileValue.trim();
    if (!trimmed) {
      return;
    }

    setRenameFileBusy(true);
    setRenameFileError(null);
    try {
      await updateFile(renameFileTarget.id, { name: trimmed });
      setRenameFileTarget(null);
      await loadContent();
    } catch (error: unknown) {
      setRenameFileError(resolveError(error));
    } finally {
      setRenameFileBusy(false);
    }
  };

  // --- Zip selected modal ---
  const openZipModal = (): void => {
    setZipError(null);
    setZipArchiveName('');
    setZipModalOpen(true);
  };

  const handleSubmitZip = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (totalSelectedCount === 0) {
      return;
    }

    setZipBusy(true);
    setZipError(null);
    try {
      await createZip({
        folderIds: Array.from(selectedFolderIds),
        fileIds: Array.from(selectedFileIds),
        archiveName: zipArchiveName.trim() || undefined,
        targetFolderId: activeTab === 'all' ? currentFolderId : null,
      });
      setZipModalOpen(false);
      clearSelection();
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      setZipError(resolveError(error));
    } finally {
      setZipBusy(false);
    }
  };

  // Protect active upload from accidental browser refresh/navigation
  useEffect(() => {
    if (!isUploading) {
      return;
    }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [isUploading]);

  // --- Preview modal ---
  const closePreviewModal = useCallback((): void => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewState(null);
  }, []);

  const openPreviewModal = useCallback(
    async (file: FileItemDto): Promise<void> => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }

      const kind = detectPreviewKind(file.mimeType, file.name);
      if (kind === 'unsupported') {
        setPreviewState({
          file,
          kind,
          objectUrl: null,
          textContent: null,
          loading: false,
          error: null,
        });
        return;
      }

      setPreviewState({
        file,
        kind,
        objectUrl: null,
        textContent: null,
        loading: true,
        error: null,
      });

      try {
        const { blob, objectUrl } = await fetchFileBlob(file.id, true);
        previewUrlRef.current = objectUrl;

        let textContent: string | null = null;
        if (kind === 'text') {
          textContent = await blob.text();
        }

        setPreviewState({
          file,
          kind,
          objectUrl,
          textContent,
          loading: false,
          error: null,
        });
      } catch (error: unknown) {
        setPreviewState({
          file,
          kind,
          objectUrl: null,
          textContent: null,
          loading: false,
          error: resolveError(error),
        });
      }
    },
    [resolveError],
  );

  // Preview Prev / Next navigation across current folder files
  const previewableFiles = useMemo(() => {
    if (!previewState) {
      return [];
    }
    if (previewState.kind === 'image') {
      const images = displayedFiles.filter(
        (f) => detectPreviewKind(f.mimeType, f.name) === 'image',
      );
      return images.length > 0 ? images : displayedFiles;
    }
    return displayedFiles;
  }, [displayedFiles, previewState]);

  const currentPreviewIndex = useMemo(() => {
    if (!previewState) {
      return -1;
    }
    return previewableFiles.findIndex((f) => f.id === previewState.file.id);
  }, [previewState, previewableFiles]);

  const handlePreviewStep = useCallback(
    (delta: -1 | 1): void => {
      if (previewableFiles.length <= 1 || currentPreviewIndex < 0) {
        return;
      }
      const nextIndex =
        (currentPreviewIndex + delta + previewableFiles.length) %
        previewableFiles.length;
      const nextFile = previewableFiles[nextIndex];
      if (nextFile) {
        void openPreviewModal(nextFile);
      }
    },
    [currentPreviewIndex, openPreviewModal, previewableFiles],
  );

  const touchStartXRef = useRef<number | null>(null);

  useEffect(() => {
    if (!previewState || previewableFiles.length <= 1) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        handlePreviewStep(-1);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        handlePreviewStep(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [handlePreviewStep, previewState, previewableFiles.length]);

  // --- Version History modal ---
  const openVersionsModal = async (file: FileItemDto): Promise<void> => {
    setVersionsModal({
      file,
      versions: [],
      loading: true,
      restoringId: null,
      error: null,
      successMessage: null,
    });

    try {
      const versions = await listVersions(file.id);
      setVersionsModal((prev) =>
        prev
          ? {
              ...prev,
              versions,
              loading: false,
            }
          : null,
      );
    } catch (error: unknown) {
      setVersionsModal((prev) =>
        prev
          ? {
              ...prev,
              loading: false,
              error: resolveError(error),
            }
          : null,
      );
    }
  };

  const handleRestoreVersion = async (versionId: string): Promise<void> => {
    if (!versionsModal) {
      return;
    }

    setVersionsModal((prev) =>
      prev
        ? {
            ...prev,
            restoringId: versionId,
            error: null,
            successMessage: null,
          }
        : null,
    );

    try {
      await restoreVersion(versionId);
      const updatedVersions = await listVersions(versionsModal.file.id);
      setVersionsModal((prev) =>
        prev
          ? {
              ...prev,
              versions: updatedVersions,
              restoringId: null,
              successMessage: t('versions.restoredSuccess'),
            }
          : null,
      );
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      setVersionsModal((prev) =>
        prev
          ? {
              ...prev,
              restoringId: null,
              error: resolveError(error),
            }
          : null,
      );
    }
  };

  // --- Trash actions ---
  const handleRestoreTrashItem = async (
    type: TrashItemType,
    id: string,
  ): Promise<void> => {
    setBusyActionId(id);
    setBannerError(null);
    try {
      await restoreTrashItem(type, id);
      await loadContent();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDeleteTrashItemForever = async (
    type: TrashItemType,
    id: string,
  ): Promise<void> => {
    setBusyActionId(id);
    setBannerError(null);
    try {
      await deleteTrashItem(type, id);
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmEmptyTrash = async (): Promise<void> => {
    setEmptyTrashBusy(true);
    setBannerError(null);
    try {
      await emptyTrash();
      setEmptyTrashModalOpen(false);
      await loadContent();
      await refreshProfile();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setEmptyTrashBusy(false);
    }
  };

  const folderModalCyberState: CyberGlassModalState = folderModalError
    ? 'error'
    : folderModalBusy
      ? 'verifying'
      : 'default';

  const versionsModalCyberState: CyberGlassModalState = versionsModal?.error
    ? 'error'
    : versionsModal?.successMessage
      ? 'verified'
      : versionsModal?.restoringId
        ? 'verifying'
        : 'default';

  const isEmptyListing =
    !loading && displayedFolders.length === 0 && displayedFiles.length === 0;

  const modeSwitcherBar = (
    <div className="flex flex-wrap items-center justify-between gap-3 px-1">
      <div
        role="tablist"
        aria-label={t('files.title')}
        className="inline-flex items-center gap-1 p-1 rounded-2xl bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-glass)] backdrop-blur-xl overflow-x-auto max-w-full"
      >
        <button
          type="button"
          role="tab"
          aria-selected={storageViewMode === 'unified'}
          onClick={() => setStorageViewMode('unified')}
          className={`relative inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium transition-colors cursor-pointer shrink-0 ${
            storageViewMode === 'unified'
              ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)] shadow-sm'
              : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
          }`}
        >
          <Layers size={15} aria-hidden="true" />
          <span>{t('files.tabUnifiedDevices')}</span>
          {storageViewMode === 'unified' && (
            <span
              aria-hidden="true"
              className="absolute bottom-0.5 left-3 right-3 h-0.5 rounded-full bg-[var(--fmkal-accent-electric)]"
            />
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={storageViewMode === 'classic'}
          onClick={() => setStorageViewMode('classic')}
          className={`relative inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-medium transition-colors cursor-pointer shrink-0 ${
            storageViewMode === 'classic'
              ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)] shadow-sm'
              : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
          }`}
        >
          <HardDrive size={15} aria-hidden="true" />
          <span>{t('files.tabClassicStorage')}</span>
          {storageViewMode === 'classic' && (
            <span
              aria-hidden="true"
              className="absolute bottom-0.5 left-3 right-3 h-0.5 rounded-full bg-[var(--fmkal-accent-electric)]"
            />
          )}
        </button>
      </div>
    </div>
  );

  if (storageViewMode === 'unified') {
    return (
      <div className="flex flex-col gap-5">
        {modeSwitcherBar}
        <UnifiedDevicesFilesView onOpenDevices={onOpenDevices} />
      </div>
    );
  }

  return (
    <div
      className="flex flex-col gap-5"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {modeSwitcherBar}

      {/* Hidden native inputs for file & folder uploads */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileInputChange}
        aria-hidden="true"
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileInputChange}
        aria-hidden="true"
      />

      {/* Page Title & Primary Actions */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <FolderOpen
              size={20}
              className="text-[var(--fmkal-glow-amber)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {activeTab === 'trash' ? t('trash.title') : t('files.title')}
            </h1>
            {activeTab !== 'trash' && (
              <p className="text-xs text-[var(--fmkal-text-muted)]">
                {t('files.dragDropHint')}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeTab === 'trash' ? (
            <GlassButton
              variant="danger"
              size="sm"
              disabled={displayedFolders.length === 0 && displayedFiles.length === 0}
              onClick={() => setEmptyTrashModalOpen(true)}
              leftIcon={<Trash2 size={15} />}
            >
              {t('trash.emptyTrash')}
            </GlassButton>
          ) : (
            <>
              {totalSelectedCount > 0 && (
                <GlassButton
                  variant="emerald"
                  size="sm"
                  onClick={openZipModal}
                  leftIcon={<Archive size={15} />}
                >
                  {t('files.zipSelected')} ({totalSelectedCount})
                </GlassButton>
              )}

              <GlassButton
                variant="glass"
                size="sm"
                onClick={openCreateFolderModal}
                leftIcon={<FolderPlus size={15} />}
              >
                {t('files.newFolder')}
              </GlassButton>

              <GlassButton
                variant="glass"
                size="sm"
                loading={isUploading}
                onClick={() => folderInputRef.current?.click()}
                leftIcon={<FolderUp size={15} />}
              >
                {t('files.uploadFolder')}
              </GlassButton>

              <GlassButton
                variant="primary"
                size="sm"
                loading={isUploading}
                onClick={() => fileInputRef.current?.click()}
                leftIcon={<Upload size={15} />}
              >
                {isUploading ? t('files.uploading') : t('files.uploadFiles')}
              </GlassButton>
            </>
          )}
        </div>
      </section>

      {/* Toolbar: Tabs, Search, View Switcher, Breadcrumbs */}
      <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="sm">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Tabs: All / Favorites / Trash */}
            <div
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
              role="tablist"
              aria-label={t('files.title')}
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'all'}
                onClick={() => handleSelectTab('all')}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'all'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {t('files.allItems')}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'favorites'}
                onClick={() => handleSelectTab('favorites')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'favorites'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <Star size={13} aria-hidden="true" />
                {t('files.favoritesOnly')}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'trash'}
                onClick={() => handleSelectTab('trash')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'trash'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <Trash2 size={13} aria-hidden="true" />
                {t('files.trashTab')}
              </button>
            </div>

            {/* Search & View Mode */}
            <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[220px]">
              <div className="w-full sm:w-64 md:w-80">
                <GlassInput
                  size="sm"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={t('files.searchPlaceholder')}
                  leftIcon={<Search size={15} />}
                  aria-label={t('files.searchPlaceholder')}
                />
              </div>

              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label={t('files.viewList')}
                  title={t('files.viewList')}
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    viewMode === 'list'
                      ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                      : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                  }`}
                >
                  <List size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label={t('files.viewGrid')}
                  title={t('files.viewGrid')}
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                    viewMode === 'grid'
                      ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                      : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                  }`}
                >
                  <LayoutGrid size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          {/* Breadcrumbs */}
          {activeTab === 'all' && (
            <nav
              aria-label={t('files.rootBreadcrumb')}
              className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--fmkal-surface-divider)] text-xs"
            >
              <button
                type="button"
                onClick={() => navigateToFolder(null)}
                className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                  currentFolderId === null
                    ? 'font-semibold text-[var(--fmkal-text-primary)] bg-[var(--fmkal-surface-pill-hover)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                {t('files.rootBreadcrumb')}
              </button>

              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <div key={crumb.id} className="inline-flex items-center gap-1.5">
                    <ChevronRight
                      size={13}
                      className="text-[var(--fmkal-text-muted)]"
                      aria-hidden="true"
                    />
                    <button
                      type="button"
                      onClick={() => navigateToFolder(crumb.id)}
                      className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
                        isLast
                          ? 'font-semibold text-[var(--fmkal-text-primary)] bg-[var(--fmkal-surface-pill-hover)]'
                          : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                      }`}
                    >
                      {crumb.name}
                    </button>
                  </div>
                );
              })}

              {displayedFolders.length + displayedFiles.length > 0 && (
                <button
                    type="button"
                    onClick={toggleSelectAll}
                    className="ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer transition-colors"
                  >
                    <CheckSquare size={13} aria-hidden="true" />
                    <span>
                      {allItemsSelected
                        ? t('files.clearSelection')
                        : t('files.selectAll')}
                    </span>
                  </button>
                )}
            </nav>
          )}

          {/* Favorites-tab Select All shortcut when breadcrumbs are hidden */}
          {activeTab === 'favorites' &&
            displayedFolders.length + displayedFiles.length > 0 && (
              <div className="flex items-center justify-end pt-2 border-t border-[var(--fmkal-surface-divider)] text-xs">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer transition-colors"
                >
                  <CheckSquare size={13} aria-hidden="true" />
                  <span>
                    {allItemsSelected
                      ? t('files.clearSelection')
                      : t('files.selectAll')}
                  </span>
                </button>
              </div>
            )}

          {/* Dedicated Bulk Operations Bar */}
          {activeTab !== 'trash' && totalSelectedCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--fmkal-surface-divider)]">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                  {t('files.selectedCount')}: {totalSelectedCount}
                </span>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="text-xs text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                >
                  {t('files.clearSelection')}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <GlassButton
                  variant="glass"
                  size="sm"
                  disabled={bulkBusy}
                  onClick={() => void openBulkFolderPicker('move')}
                  leftIcon={<FolderInput size={13} />}
                >
                  {t('files.bulkMove')}
                </GlassButton>
                {selectedFileIds.size > 0 && (
                  <GlassButton
                    variant="glass"
                    size="sm"
                    disabled={bulkBusy}
                    onClick={() => void openBulkFolderPicker('copy')}
                    leftIcon={<Copy size={13} />}
                  >
                    {t('files.bulkCopy')}
                  </GlassButton>
                )}
                <GlassButton
                  variant="glass"
                  size="sm"
                  loading={bulkBusy}
                  onClick={() => void handleBulkFavorite()}
                  leftIcon={<Star size={13} />}
                >
                  {t('files.bulkFavorite')}
                </GlassButton>
                <GlassButton
                  variant="glass"
                  size="sm"
                  loading={zipBusy}
                  onClick={openZipModal}
                  leftIcon={<Archive size={13} />}
                >
                  ZIP
                </GlassButton>
                <GlassButton
                  variant="danger"
                  size="sm"
                  loading={bulkBusy}
                  onClick={() => void handleBulkDelete()}
                  leftIcon={<Trash2 size={13} />}
                >
                  {t('files.bulkDelete')}
                </GlassButton>
              </div>
            </div>
          )}
        </div>
      </AmbientGlowCard>

      {/* Live Upload Progress Bar */}
      {isUploading && (
        <div className="flex flex-col gap-2 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)]">
          <div className="flex items-center justify-between text-xs font-medium text-[var(--fmkal-text-primary)]">
            <span className="inline-flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              {t('files.uploading')}
            </span>
            <span className="font-mono">{uploadProgress}%</span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[var(--fmkal-surface-input)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all"
              style={{
                width: `${uploadProgress}%`,
                backgroundColor: 'var(--fmkal-accent-electric)',
              }}
            />
          </div>
        </div>
      )}

      {/* Error Banner */}
      {bannerError && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <AlertTriangle
            size={16}
            className="text-[var(--fmkal-accent-danger)] shrink-0"
            aria-hidden="true"
          />
          <span>{bannerError}</span>
        </div>
      )}

      {/* Drag-and-Drop Overlay Container */}
      <div
        className={`relative rounded-3xl transition-all ${
          isDragOver
            ? 'ring-2 ring-[var(--fmkal-accent-electric)] bg-[var(--fmkal-accent-electric-soft)] p-3'
            : ''
        }`}
      >
        {isDragOver && (
          <div className="mb-3 flex items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--fmkal-accent-electric)] bg-[var(--fmkal-surface-glass-strong)] px-4 py-4 text-sm font-medium text-[var(--fmkal-accent-electric)]">
            <Upload size={18} aria-hidden="true" />
            <span>{t('files.dragDropHint')}</span>
          </div>
        )}

        {/* Loading State */}
        {loading ? (
          <GlassCardSkeletonGrid
            count={8}
            columnsClass="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4"
            cardHeightClass="h-32"
          />
        ) : isEmptyListing ? (
          /* Empty State */
          <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="lg">
            <div className="flex flex-col items-center justify-center gap-4 py-12 text-center">
              <div className="w-14 h-14 rounded-2xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
                {activeTab === 'trash' ? (
                  <Trash2
                    size={26}
                    className="text-[var(--fmkal-text-muted)]"
                    aria-hidden="true"
                  />
                ) : (
                  <FolderOpen
                    size={26}
                    className="text-[var(--fmkal-glow-amber)]"
                    aria-hidden="true"
                  />
                )}
              </div>
              <p className="max-w-md text-sm text-[var(--fmkal-text-secondary)]">
                {activeTab === 'trash'
                  ? t('trash.emptyState')
                  : t('files.emptyFolder')}
              </p>
              {activeTab !== 'trash' && (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <GlassButton
                    variant="glass"
                    size="sm"
                    onClick={openCreateFolderModal}
                    leftIcon={<FolderPlus size={15} />}
                  >
                    {t('files.newFolder')}
                  </GlassButton>
                  <GlassButton
                    variant="primary"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    leftIcon={<Upload size={15} />}
                  >
                    {t('files.uploadFiles')}
                  </GlassButton>
                </div>
              )}
            </div>
          </AmbientGlowCard>
        ) : viewMode === 'list' ? (
          /* LIST VIEW */
          <AmbientGlowCard glow="silver" glowIntensity="subtle" padding="none">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--fmkal-surface-divider)] text-xs uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                    {activeTab !== 'trash' && (
                      <th className="py-3 pl-4 pr-2 w-10">
                        <input
                          type="checkbox"
                          checked={allItemsSelected}
                          onChange={toggleSelectAll}
                          aria-label={t('files.allItems')}
                          className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)] cursor-pointer"
                        />
                      </th>
                    )}
                    <th className="py-3 px-4 font-medium">
                      {t('files.nameColumn')}
                    </th>
                    <th className="hidden md:table-cell py-3 px-4 font-medium whitespace-nowrap">
                      {t('files.sizeColumn')}
                    </th>
                    <th className="hidden md:table-cell py-3 px-4 font-medium whitespace-nowrap">
                      {activeTab === 'trash'
                        ? t('trash.trashedAt')
                        : t('files.updatedColumn')}
                    </th>
                    <th className="py-3 px-4 text-right font-medium">
                      {t('files.actionsColumn')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fmkal-surface-divider)] text-sm">
                  {/* Folders */}
                  {displayedFolders.map((folder) => {
                    const isSelected = selectedFolderIds.has(folder.id);
                    const isBusy = busyActionId === folder.id;
                    return (
                      <tr
                        key={`folder-${folder.id}`}
                        className="hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors"
                      >
                        {activeTab !== 'trash' && (
                          <td className="py-3 pl-4 pr-2">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleFolderSelection(folder.id)}
                              aria-label={folder.name}
                              className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)] cursor-pointer"
                            />
                          </td>
                        )}

                        <td className="py-3 px-4">
                          <button
                            type="button"
                            disabled={activeTab === 'trash'}
                            onClick={() => handleOpenFolder(folder.id)}
                            className="inline-flex items-center gap-3 font-medium text-[var(--fmkal-text-primary)] hover:text-[var(--fmkal-accent-electric)] transition-colors disabled:cursor-default disabled:hover:text-[var(--fmkal-text-primary)] cursor-pointer text-left"
                          >
                            <Folder
                              size={18}
                              style={resolveFolderColorStyle(folder.colorHex)}
                              fill="currentColor"
                              fillOpacity={0.22}
                              className="shrink-0"
                              aria-hidden="true"
                            />
                            <span className="truncate max-w-[260px] sm:max-w-md">
                              {folder.name}
                            </span>
                          </button>
                        </td>

                        <td className="hidden md:table-cell py-3 px-4 text-[var(--fmkal-text-muted)]">
                          —
                        </td>

                        <td className="hidden md:table-cell py-3 px-4 text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap tabular-nums">
                          {formatDateTime(
                            activeTab === 'trash'
                              ? folder.trashedAt
                              : folder.updatedAt,
                          )}
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-1">
                            {activeTab === 'trash' ? (
                              <>
                                <GlassButton
                                  variant="ghost"
                                  size="sm"
                                  loading={isBusy}
                                  onClick={() =>
                                    void handleRestoreTrashItem(
                                      'folder',
                                      folder.id,
                                    )
                                  }
                                  leftIcon={<RotateCcw size={14} />}
                                >
                                  {t('trash.restore')}
                                </GlassButton>
                                <GlassButton
                                  variant="danger"
                                  size="sm"
                                  loading={isBusy}
                                  onClick={() =>
                                    void handleDeleteTrashItemForever(
                                      'folder',
                                      folder.id,
                                    )
                                  }
                                  leftIcon={<Trash2 size={14} />}
                                >
                                  {t('trash.deleteForever')}
                                </GlassButton>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleToggleFolderFavorite(folder)
                                  }
                                  title={
                                    folder.isFavorite
                                      ? t('files.unfavorite')
                                      : t('files.favorite')
                                  }
                                  aria-label={
                                    folder.isFavorite
                                      ? t('files.unfavorite')
                                      : t('files.favorite')
                                  }
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-glow-amber)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <Star
                                    size={15}
                                    className={
                                      folder.isFavorite
                                        ? 'text-[var(--fmkal-glow-amber)]'
                                        : ''
                                    }
                                    fill={
                                      folder.isFavorite
                                        ? 'currentColor'
                                        : 'none'
                                    }
                                  />
                                </button>

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => openEditFolderModal(folder)}
                                  title={t('files.rename')}
                                  aria-label={t('files.rename')}
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <Palette size={15} />
                                </button>

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void openMoveModal({
                                      id: folder.id,
                                      type: 'folder',
                                      name: folder.name,
                                    })
                                  }
                                  title={t('files.move')}
                                  aria-label={t('files.move')}
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <FolderInput size={15} />
                                </button>

                                {!isDemo && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      openQuickShareModal({
                                        id: folder.id,
                                        type: 'folder',
                                        name: folder.name,
                                      })
                                    }
                                    title={t('sharing.createShare')}
                                    aria-label={t('sharing.createShare')}
                                    className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                  >
                                    <Share2 size={15} />
                                  </button>
                                )}

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setActionMenuTarget({
                                      type: 'folder',
                                      folder,
                                    })
                                  }
                                  title={t('files.moreActions')}
                                  aria-label={t('files.moreActions')}
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <MoreVertical size={15} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}

                  {/* Files */}
                  {displayedFiles.map((file) => {
                    const isSelected = selectedFileIds.has(file.id);
                    const isBusy = busyActionId === file.id;

                    return (
                      <tr
                        key={`file-${file.id}`}
                        className="hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors"
                      >
                        {activeTab !== 'trash' && (
                          <td className="py-3 pl-4 pr-2">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleFileSelection(file.id)}
                              aria-label={file.name}
                              className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)] cursor-pointer"
                            />
                          </td>
                        )}

                        <td className="py-3 px-4">
                          <button
                            type="button"
                            disabled={activeTab === 'trash'}
                            onClick={() => void openPreviewModal(file)}
                            className="inline-flex items-center gap-3 font-medium text-[var(--fmkal-text-primary)] hover:text-[var(--fmkal-accent-electric)] transition-colors disabled:cursor-default disabled:hover:text-[var(--fmkal-text-primary)] cursor-pointer text-left"
                          >
                            {detectPreviewKind(file.mimeType, file.name) ===
                            'image' ? (
                              <FileImageThumb
                                file={file}
                                className="w-9 h-9 rounded-lg object-cover border border-[var(--fmkal-border-glass)] shrink-0"
                                fallback={renderFileTypeIcon(file, 18)}
                              />
                            ) : (
                              renderFileTypeIcon(file, 18)
                            )}
                            <span className="flex flex-col min-w-0">
                              <span className="truncate max-w-[200px] sm:max-w-md">
                                {file.name}
                              </span>
                              <span className="md:hidden text-[11px] font-normal text-[var(--fmkal-text-muted)] tabular-nums">
                                {formatBytes(file.sizeBytes)}
                              </span>
                            </span>
                          </button>
                        </td>

                        <td className="hidden md:table-cell py-3 px-4 text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap tabular-nums">
                          {formatBytes(file.sizeBytes)}
                        </td>

                        <td className="hidden md:table-cell py-3 px-4 text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap tabular-nums">
                          {formatDateTime(
                            activeTab === 'trash'
                              ? file.trashedAt
                              : file.updatedAt,
                          )}
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-1">
                            {activeTab === 'trash' ? (
                              <>
                                <GlassButton
                                  variant="ghost"
                                  size="sm"
                                  loading={isBusy}
                                  onClick={() =>
                                    void handleRestoreTrashItem('file', file.id)
                                  }
                                  leftIcon={<RotateCcw size={14} />}
                                >
                                  {t('trash.restore')}
                                </GlassButton>
                                <GlassButton
                                  variant="danger"
                                  size="sm"
                                  loading={isBusy}
                                  onClick={() =>
                                    void handleDeleteTrashItemForever(
                                      'file',
                                      file.id,
                                    )
                                  }
                                  leftIcon={<Trash2 size={14} />}
                                >
                                  {t('trash.deleteForever')}
                                </GlassButton>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    void handleToggleFileFavorite(file)
                                  }
                                  title={
                                    file.isFavorite
                                      ? t('files.unfavorite')
                                      : t('files.favorite')
                                  }
                                  aria-label={
                                    file.isFavorite
                                      ? t('files.unfavorite')
                                      : t('files.favorite')
                                  }
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-glow-amber)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <Star
                                    size={15}
                                    className={
                                      file.isFavorite
                                        ? 'text-[var(--fmkal-glow-amber)]'
                                        : ''
                                    }
                                    fill={
                                      file.isFavorite ? 'currentColor' : 'none'
                                    }
                                  />
                                </button>

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void openPreviewModal(file)}
                                  title={t('files.preview')}
                                  aria-label={t('files.preview')}
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <Eye size={15} />
                                </button>

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDownloadFile(file)}
                                  title={t('files.download')}
                                  aria-label={t('files.download')}
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <Download size={15} />
                                </button>

                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setActionMenuTarget({ type: 'file', file })
                                  }
                                  title={t('files.moreActions')}
                                  aria-label={t('files.moreActions')}
                                  className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                                >
                                  <MoreVertical size={15} />
                                </button>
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
          </AmbientGlowCard>
        ) : (
          /* GRID VIEW */
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {/* Folder Cards */}
            {displayedFolders.map((folder) => {
              const isSelected = selectedFolderIds.has(folder.id);
              const isBusy = busyActionId === folder.id;
              return (
                <AmbientGlowCard
                  key={`grid-folder-${folder.id}`}
                  glow={resolveFolderGlow(folder.colorHex)}
                  glowIntensity="subtle"
                  interactive={activeTab !== 'trash'}
                  padding="md"
                >
                  <div className="flex flex-col gap-4">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        disabled={activeTab === 'trash'}
                        onClick={() => handleOpenFolder(folder.id)}
                        className="w-11 h-11 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)] cursor-pointer disabled:cursor-default"
                      >
                        <Folder
                          size={22}
                          style={resolveFolderColorStyle(folder.colorHex)}
                          fill="currentColor"
                          fillOpacity={0.24}
                        />
                      </button>

                      <div className="flex items-center gap-1.5">
                        {activeTab !== 'trash' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setActionMenuTarget({ type: 'folder', folder })
                              }
                              title={t('files.moreActions')}
                              aria-label={t('files.moreActions')}
                              className="p-1 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                            >
                              <MoreVertical size={15} />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleToggleFolderFavorite(folder)
                              }
                              aria-label={
                                folder.isFavorite
                                  ? t('files.unfavorite')
                                  : t('files.favorite')
                              }
                              className="p-1 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-glow-amber)] cursor-pointer"
                            >
                              <Star
                                size={15}
                                className={
                                  folder.isFavorite
                                    ? 'text-[var(--fmkal-glow-amber)]'
                                    : ''
                                }
                                fill={
                                  folder.isFavorite ? 'currentColor' : 'none'
                                }
                              />
                            </button>
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleFolderSelection(folder.id)}
                              aria-label={folder.name}
                              className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)] cursor-pointer"
                            />
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={activeTab === 'trash'}
                      onClick={() => handleOpenFolder(folder.id)}
                      className="text-left cursor-pointer disabled:cursor-default"
                    >
                      <p className="font-medium text-sm text-[var(--fmkal-text-primary)] truncate">
                        {folder.name}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--fmkal-text-muted)]">
                        {formatDateTime(
                          activeTab === 'trash'
                            ? folder.trashedAt
                            : folder.updatedAt,
                        )}
                      </p>
                    </button>

                    <div className="flex items-center justify-end gap-1 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                      {activeTab === 'trash' ? (
                        <>
                          <GlassButton
                            variant="ghost"
                            size="sm"
                            loading={isBusy}
                            onClick={() =>
                              void handleRestoreTrashItem('folder', folder.id)
                            }
                            leftIcon={<RotateCcw size={13} />}
                          >
                            {t('trash.restore')}
                          </GlassButton>
                          <GlassButton
                            variant="danger"
                            size="sm"
                            loading={isBusy}
                            onClick={() =>
                              void handleDeleteTrashItemForever(
                                'folder',
                                folder.id,
                              )
                            }
                            leftIcon={<Trash2 size={13} />}
                          >
                            {t('trash.deleteForever')}
                          </GlassButton>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openEditFolderModal(folder)}
                            title={t('files.rename')}
                            aria-label={t('files.rename')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                          >
                            <Palette size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteFolder(folder)}
                            title={t('files.deleteToTrash')}
                            aria-label={t('files.deleteToTrash')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </AmbientGlowCard>
              );
            })}

            {/* File Cards */}
            {displayedFiles.map((file) => {
              const isSelected = selectedFileIds.has(file.id);
              const isBusy = busyActionId === file.id;
              const isZip = isZipArchive(file);

              return (
                <AmbientGlowCard
                  key={`grid-file-${file.id}`}
                  glow="cyan"
                  glowIntensity="subtle"
                  interactive={activeTab !== 'trash'}
                  padding="md"
                >
                  <div className="flex flex-col gap-3">
                    {detectPreviewKind(file.mimeType, file.name) === 'image' && (
                      <button
                        type="button"
                        disabled={activeTab === 'trash'}
                        onClick={() => void openPreviewModal(file)}
                        className="relative w-full h-36 rounded-xl overflow-hidden bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] flex items-center justify-center cursor-pointer disabled:cursor-default"
                      >
                        <FileImageThumb
                          file={file}
                          className="w-full h-full object-cover transition-transform duration-300 hover:scale-105"
                          fallback={renderFileTypeIcon(file, 28)}
                        />
                      </button>
                    )}

                    <div className="flex items-start justify-between gap-2">
                      {detectPreviewKind(file.mimeType, file.name) !== 'image' ? (
                        <button
                          type="button"
                          disabled={activeTab === 'trash'}
                          onClick={() => void openPreviewModal(file)}
                          className="w-11 h-11 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)] cursor-pointer disabled:cursor-default"
                        >
                          {renderFileTypeIcon(file, 22)}
                        </button>
                      ) : (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-[var(--fmkal-surface-glass-strong)] text-[var(--fmkal-text-secondary)]">
                          IMG
                        </span>
                      )}

                      <div className="flex items-center gap-1.5">
                        {activeTab !== 'trash' && (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setActionMenuTarget({ type: 'file', file })
                              }
                              title={t('files.moreActions')}
                              aria-label={t('files.moreActions')}
                              className="p-1 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                            >
                              <MoreVertical size={15} />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleToggleFileFavorite(file)
                              }
                              aria-label={
                                file.isFavorite
                                  ? t('files.unfavorite')
                                  : t('files.favorite')
                              }
                              className="p-1 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-glow-amber)] cursor-pointer"
                            >
                              <Star
                                size={15}
                                className={
                                  file.isFavorite
                                    ? 'text-[var(--fmkal-glow-amber)]'
                                    : ''
                                }
                                fill={file.isFavorite ? 'currentColor' : 'none'}
                              />
                            </button>
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleFileSelection(file.id)}
                              aria-label={file.name}
                              className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)] cursor-pointer"
                            />
                          </>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={activeTab === 'trash'}
                      onClick={() => void openPreviewModal(file)}
                      className="text-left cursor-pointer disabled:cursor-default"
                    >
                      <p className="font-medium text-sm text-[var(--fmkal-text-primary)] truncate">
                        {file.name}
                      </p>
                      <p className="mt-0.5 text-xs text-[var(--fmkal-text-muted)]">
                        {formatBytes(file.sizeBytes)} ·{' '}
                        {formatDateTime(
                          activeTab === 'trash'
                            ? file.trashedAt
                            : file.updatedAt,
                        )}
                      </p>
                    </button>

                    <div className="flex flex-wrap items-center justify-end gap-1 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                      {activeTab === 'trash' ? (
                        <>
                          <GlassButton
                            variant="ghost"
                            size="sm"
                            loading={isBusy}
                            onClick={() =>
                              void handleRestoreTrashItem('file', file.id)
                            }
                            leftIcon={<RotateCcw size={13} />}
                          >
                            {t('trash.restore')}
                          </GlassButton>
                          <GlassButton
                            variant="danger"
                            size="sm"
                            loading={isBusy}
                            onClick={() =>
                              void handleDeleteTrashItemForever('file', file.id)
                            }
                            leftIcon={<Trash2 size={13} />}
                          >
                            {t('trash.deleteForever')}
                          </GlassButton>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void openPreviewModal(file)}
                            title={t('files.preview')}
                            aria-label={t('files.preview')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                          >
                            <Eye size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDownloadFile(file)}
                            title={t('files.download')}
                            aria-label={t('files.download')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                          >
                            <Download size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openRenameFileModal(file)}
                            title={t('files.rename')}
                            aria-label={t('files.rename')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                          >
                            <Pencil size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleCopyFile(file)}
                            title={t('files.copy')}
                            aria-label={t('files.copy')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                          >
                            <Copy size={14} />
                          </button>
                          {isZip && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleUnzipFile(file)}
                              title={t('files.unzip')}
                              aria-label={t('files.unzip')}
                              className="p-1.5 rounded-lg text-[var(--fmkal-glow-amber)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                            >
                              <FileArchive size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void openVersionsModal(file)}
                            title={t('files.versionHistory')}
                            aria-label={t('files.versionHistory')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-surface-pill-hover)] cursor-pointer"
                          >
                            <History size={14} />
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteFile(file)}
                            title={t('files.deleteToTrash')}
                            aria-label={t('files.deleteToTrash')}
                            className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
                          >
                            <Trash2 size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </AmbientGlowCard>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Folder & Color Picker Modal */}
      <CyberGlassModal
        open={folderModal !== null}
        onClose={() => setFolderModal(null)}
        closeAriaLabel={t('common.close')}
        state={folderModalCyberState}
        maxWidth="sm"
        headerIcon={<FolderPlus size={20} />}
        title={
          folderModal?.mode === 'edit'
            ? t('files.rename')
            : t('files.createFolder')
        }
      >
        {folderModal && (
          <form
            onSubmit={(event) => void handleSubmitFolderModal(event)}
            className="flex flex-col gap-4"
          >
            <GlassInput
              label={t('files.folderName')}
              value={folderModal.name}
              onChange={(event) =>
                setFolderModal((prev) =>
                  prev ? { ...prev, name: event.target.value } : null,
                )
              }
              errorText={folderModalError ?? undefined}
              required
              autoFocus
            />

            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                {t('files.folderColor')}
              </span>
              <div className="flex flex-wrap items-center gap-2.5">
                {FOLDER_COLOR_PRESETS.map((preset) => {
                  const isActive =
                    (folderModal.colorHex ?? FOLDER_COLOR_PRESETS[0].hex)
                      .toLowerCase() === preset.hex;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() =>
                        setFolderModal((prev) =>
                          prev ? { ...prev, colorHex: preset.hex } : null,
                        )
                      }
                      aria-label={preset.id}
                      aria-pressed={isActive}
                      style={{
                        backgroundColor: preset.tokenVar,
                        boxShadow: isActive
                          ? `0 0 0 2px var(--fmkal-bg-canvas), 0 0 0 4px ${preset.tokenVar}`
                          : `0 0 12px ${preset.softTokenVar}`,
                      }}
                      className="w-7 h-7 rounded-full flex items-center justify-center transition-transform hover:scale-110 cursor-pointer"
                    >
                      {isActive && (
                        <Check
                          size={14}
                          className="text-[var(--fmkal-text-inverse)]"
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => setFolderModal(null)}
              >
                {t('common.cancel')}
              </GlassButton>
              <GlassButton
                type="submit"
                variant="primary"
                size="sm"
                loading={folderModalBusy}
              >
                {folderModal.mode === 'edit'
                  ? t('common.save')
                  : t('files.createFolder')}
              </GlassButton>
            </div>
          </form>
        )}
      </CyberGlassModal>

      {/* Rename File Modal */}
      <CyberGlassModal
        open={renameFileTarget !== null}
        onClose={() => setRenameFileTarget(null)}
        closeAriaLabel={t('common.close')}
        state={renameFileError ? 'error' : renameFileBusy ? 'verifying' : 'default'}
        maxWidth="sm"
        headerIcon={<Pencil size={18} />}
        title={t('files.rename')}
      >
        <form
          onSubmit={(event) => void handleSubmitRenameFile(event)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            label={t('files.nameColumn')}
            value={renameFileValue}
            onChange={(event) => setRenameFileValue(event.target.value)}
            errorText={renameFileError ?? undefined}
            required
            autoFocus
          />

          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setRenameFileTarget(null)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={renameFileBusy}
            >
              {t('common.save')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Zip Selected Modal */}
      <CyberGlassModal
        open={zipModalOpen}
        onClose={() => setZipModalOpen(false)}
        closeAriaLabel={t('common.close')}
        state={zipError ? 'error' : zipBusy ? 'verifying' : 'default'}
        maxWidth="sm"
        headerIcon={<Archive size={18} />}
        title={t('files.zipSelected')}
      >
        <form
          onSubmit={(event) => void handleSubmitZip(event)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            label={t('files.nameColumn')}
            placeholder={t('files.zipNamePlaceholder')}
            value={zipArchiveName}
            onChange={(event) => setZipArchiveName(event.target.value)}
            errorText={zipError ?? undefined}
            autoFocus
          />

          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setZipModalOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="emerald"
              size="sm"
              loading={zipBusy}
            >
              {t('files.zipSelected')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* File Preview Modal (Secure Blob URL) */}
      <CyberGlassModal
        open={previewState !== null}
        onClose={closePreviewModal}
        closeAriaLabel={t('common.close')}
        state={previewState?.error ? 'error' : 'default'}
        maxWidth="lg"
        headerIcon={<Eye size={18} />}
        title={previewState?.file.name}
        subtitle={
          previewState
            ? `${formatBytes(previewState.file.sizeBytes)} · ${previewState.file.mimeType}`
            : undefined
        }
        footer={
          previewState && (
            <div className="flex flex-wrap items-center justify-between gap-2 w-full">
              {previewableFiles.length > 1 && currentPreviewIndex >= 0 ? (
                <div className="flex items-center gap-1.5">
                  <GlassButton
                    variant="glass"
                    size="sm"
                    onClick={() => handlePreviewStep(-1)}
                    leftIcon={<ChevronLeft size={14} />}
                    aria-label={t('common.back')}
                  >
                    {t('common.back')}
                  </GlassButton>
                  <span className="px-2 text-xs font-medium text-[var(--fmkal-text-secondary)] tabular-nums">
                    {currentPreviewIndex + 1} / {previewableFiles.length}
                  </span>
                  <GlassButton
                    variant="glass"
                    size="sm"
                    onClick={() => handlePreviewStep(1)}
                    rightIcon={<ChevronRight size={14} />}
                    aria-label={t('common.next')}
                  >
                    {t('common.next')}
                  </GlassButton>
                </div>
              ) : (
                <span />
              )}

              <div className="flex items-center gap-2">
                <GlassButton
                  variant="glass"
                  size="sm"
                  onClick={() => void handleDownloadFile(previewState.file)}
                  leftIcon={<Download size={14} />}
                >
                  {t('files.download')}
                </GlassButton>
                <GlassButton
                  variant="primary"
                  size="sm"
                  onClick={closePreviewModal}
                >
                  {t('common.close')}
                </GlassButton>
              </div>
            </div>
          )
        }
      >
        {previewState && (
          <div
            className="relative flex flex-col items-center justify-center min-h-[200px]"
            onTouchStart={(e) => {
              touchStartXRef.current = e.touches[0]?.clientX ?? null;
            }}
            onTouchEnd={(e) => {
              const startX = touchStartXRef.current;
              const endX = e.changedTouches[0]?.clientX ?? null;
              touchStartXRef.current = null;
              if (startX !== null && endX !== null) {
                const diff = endX - startX;
                if (diff > 45) {
                  handlePreviewStep(-1);
                } else if (diff < -45) {
                  handlePreviewStep(1);
                }
              }
            }}
          >
            {previewableFiles.length > 1 && currentPreviewIndex >= 0 && (
              <>
                <button
                  type="button"
                  onClick={() => handlePreviewStep(-1)}
                  aria-label={t('common.back')}
                  className="hidden sm:flex absolute left-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full items-center justify-center bg-[var(--fmkal-surface-modal)]/85 border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] hover:border-[var(--fmkal-accent-electric)] cursor-pointer shadow-lg"
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  type="button"
                  onClick={() => handlePreviewStep(1)}
                  aria-label={t('common.next')}
                  className="hidden sm:flex absolute right-2 top-1/2 -translate-y-1/2 z-10 w-9 h-9 rounded-full items-center justify-center bg-[var(--fmkal-surface-modal)]/85 border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] hover:border-[var(--fmkal-accent-electric)] cursor-pointer shadow-lg"
                >
                  <ChevronRight size={18} />
                </button>
              </>
            )}
            {previewState.loading ? (
              <div className="flex items-center gap-2 py-12 text-sm text-[var(--fmkal-text-secondary)]">
                <Loader2 size={18} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : previewState.error ? (
              <p className="py-8 text-sm text-[var(--fmkal-accent-danger)]">
                {previewState.error}
              </p>
            ) : previewState.kind === 'image' && previewState.objectUrl ? (
              <img
                src={previewState.objectUrl}
                alt={previewState.file.name}
                className="max-h-[60vh] max-w-full rounded-xl object-contain border border-[var(--fmkal-border-glass)]"
              />
            ) : previewState.kind === 'pdf' && previewState.objectUrl ? (
              <iframe
                src={previewState.objectUrl}
                title={previewState.file.name}
                className="w-full h-[60vh] rounded-xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
              />
            ) : previewState.kind === 'text' &&
              previewState.textContent !== null ? (
              <pre className="w-full max-h-[60vh] overflow-auto rounded-xl p-4 text-xs leading-relaxed bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] whitespace-pre-wrap break-words">
                {previewState.textContent}
              </pre>
            ) : previewState.kind === 'audio' && previewState.objectUrl ? (
              <audio
                controls
                src={previewState.objectUrl}
                className="w-full my-6"
              />
            ) : previewState.kind === 'video' && previewState.objectUrl ? (
              <video
                controls
                src={previewState.objectUrl}
                className="max-h-[60vh] max-w-full rounded-xl border border-[var(--fmkal-border-glass)]"
              />
            ) : (
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                {renderFileTypeIcon(previewState.file, 36)}
                <p className="max-w-md text-sm text-[var(--fmkal-text-secondary)]">
                  {t('files.previewUnsupported')}
                </p>
              </div>
            )}
          </div>
        )}
      </CyberGlassModal>

      {/* Version History Modal */}
      <CyberGlassModal
        open={versionsModal !== null}
        onClose={() => setVersionsModal(null)}
        closeAriaLabel={t('common.close')}
        state={versionsModalCyberState}
        maxWidth="md"
        headerIcon={<History size={18} />}
        title={t('versions.title')}
        subtitle={versionsModal?.file.name}
      >
        {versionsModal && (
          <div className="flex flex-col gap-3">
            {versionsModal.error && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]"
              >
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{versionsModal.error}</span>
              </div>
            )}

            {versionsModal.successMessage && (
              <div className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>{versionsModal.successMessage}</span>
              </div>
            )}

            {versionsModal.loading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-sm text-[var(--fmkal-text-secondary)]">
                <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : versionsModal.versions.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('versions.noVersions')}
              </p>
            ) : (
              <ul className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-1">
                {versionsModal.versions.map((version) => (
                  <li
                    key={version.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
                  >
                    <div className="flex flex-col">
                      <span className="text-sm font-medium text-[var(--fmkal-text-primary)]">
                        {t('versions.versionLabel')} #{version.versionNumber}
                      </span>
                      <span className="text-xs text-[var(--fmkal-text-muted)]">
                        {formatBytes(version.sizeBytes)} ·{' '}
                        {formatDateTime(version.createdAt)}
                      </span>
                    </div>

                    <GlassButton
                      variant="glass"
                      size="sm"
                      loading={versionsModal.restoringId === version.id}
                      onClick={() => void handleRestoreVersion(version.id)}
                      leftIcon={<RotateCcw size={13} />}
                    >
                      {t('versions.restoreVersion')}
                    </GlassButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </CyberGlassModal>

      {/* Quick Share Modal */}
      <CyberGlassModal
        open={shareTarget !== null}
        onClose={() => setShareTarget(null)}
        closeAriaLabel={t('common.close')}
        state={shareError ? 'error' : shareBusy ? 'verifying' : 'default'}
        maxWidth="md"
        headerIcon={<Share2 size={18} />}
        title={t('sharing.createShare')}
        subtitle={shareTarget?.name}
      >
        {shareTarget && (
          <div className="flex flex-col gap-4">
            <form
              onSubmit={(e) => void handleSubmitQuickShare(e)}
              className="flex flex-col gap-3"
            >
              <GlassInput
                size="sm"
                label={t('sharing.targetIdentifierLabel')}
                placeholder={t('sharing.targetIdentifierPlaceholder')}
                value={shareIdentifier}
                onChange={(e) => setShareIdentifier(e.target.value)}
                errorText={shareError ?? undefined}
                required
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {SHARE_PERMISSIONS.map((perm) => {
                  const active = sharePerms.includes(perm);
                  return (
                    <button
                      key={perm}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setSharePerms((prev) => {
                          if (prev.includes(perm)) {
                            const next = prev.filter((p) => p !== perm);
                            return next.length > 0 ? next : [AclPermission.READ];
                          }
                          return [...prev, perm];
                        })
                      }
                      className={`px-2.5 py-1 rounded-lg text-xs border cursor-pointer ${
                        active
                          ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-accent-electric)]'
                          : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]'
                      }`}
                    >
                      {perm}
                    </button>
                  );
                })}
              </div>
              <div className="flex justify-end">
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={shareBusy}
                  leftIcon={<Share2 size={13} />}
                >
                  {t('sharing.createShare')}
                </GlassButton>
              </div>
            </form>

            <div className="pt-3 border-t border-[var(--fmkal-surface-divider)] flex flex-col gap-2">
              <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                {t('sharing.createPublicLink')}
              </span>
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <GlassInput
                    size="sm"
                    type="password"
                    placeholder={t('sharing.linkPasswordOptional')}
                    value={quickLinkPassword}
                    onChange={(e) => setQuickLinkPassword(e.target.value)}
                  />
                </div>
                <GlassButton
                  variant="emerald"
                  size="sm"
                  loading={quickLinkBusy}
                  onClick={() => void handleCreateQuickPublicLink()}
                  leftIcon={<Link2 size={13} />}
                >
                  {t('sharing.copyLink')}
                </GlassButton>
              </div>
            </div>
          </div>
        )}
      </CyberGlassModal>

      {/* Move / Bulk Move-Copy File & Folder Modal */}
      <CyberGlassModal
        open={moveTarget !== null || bulkMoveMode !== null}
        onClose={() => {
          setMoveTarget(null);
          setBulkMoveMode(null);
        }}
        closeAriaLabel={t('common.close')}
        state={moveError ? 'error' : moveBusy ? 'verifying' : 'default'}
        maxWidth="sm"
        headerIcon={
          bulkMoveMode === 'copy' ? (
            <Copy size={18} />
          ) : (
            <FolderInput size={18} />
          )
        }
        title={
          bulkMoveMode === 'copy'
            ? `${t('files.bulkCopy')} (${selectedFileIds.size})`
            : bulkMoveMode === 'move'
              ? `${t('files.bulkMove')} (${totalSelectedCount})`
              : t('files.move')
        }
        subtitle={moveTarget?.name}
      >
        <form
          onSubmit={(e) => void handleSubmitMove(e)}
          className="flex flex-col gap-4"
        >
          {moveError && (
            <p className="text-xs text-[var(--fmkal-accent-danger)]">
              {moveError}
            </p>
          )}
          <select
            value={moveDestFolderId}
            onChange={(e) => setMoveDestFolderId(e.target.value)}
            className="w-full rounded-xl px-3 py-2.5 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
          >
            <option value="">{t('files.rootBreadcrumb')}</option>
            {moveOptions.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
          <div className="flex items-center justify-end gap-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => {
                setMoveTarget(null);
                setBulkMoveMode(null);
              }}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={moveBusy}
            >
              {bulkMoveMode === 'copy' ? t('files.bulkCopy') : t('files.move')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Nextcloud-style Item Action Sheet Modal */}
      <CyberGlassModal
        open={actionMenuTarget !== null}
        onClose={() => setActionMenuTarget(null)}
        closeAriaLabel={t('common.close')}
        maxWidth="sm"
        headerIcon={
          actionMenuTarget?.type === 'folder' ? (
            <Folder size={18} />
          ) : (
            <FileIcon size={18} />
          )
        }
        title={
          actionMenuTarget?.type === 'folder'
            ? actionMenuTarget.folder.name
            : actionMenuTarget?.file.name ?? ''
        }
        subtitle={
          actionMenuTarget?.type === 'file'
            ? formatBytes(actionMenuTarget.file.sizeBytes)
            : t('files.folderTypeLabel')
        }
      >
        {actionMenuTarget && (
          <div className="flex flex-col gap-1">
            {actionMenuTarget.type === 'folder' ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.folder;
                    setActionMenuTarget(null);
                    void handleToggleFolderFavorite(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Star
                    size={16}
                    className={
                      actionMenuTarget.folder.isFavorite
                        ? 'text-[var(--fmkal-glow-amber)]'
                        : 'text-[var(--fmkal-text-secondary)]'
                    }
                    fill={
                      actionMenuTarget.folder.isFavorite
                        ? 'currentColor'
                        : 'none'
                    }
                  />
                  <span>
                    {actionMenuTarget.folder.isFavorite
                      ? t('files.unfavorite')
                      : t('files.favorite')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.folder;
                    setActionMenuTarget(null);
                    setDetailsTarget({ type: 'folder', folder: f });
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Info size={16} className="text-[var(--fmkal-text-secondary)]" />
                  <span>{t('files.details')}</span>
                </button>
                {!isDemo && (
                  <button
                    type="button"
                    onClick={() => {
                      const f = actionMenuTarget.folder;
                      setActionMenuTarget(null);
                      openQuickShareModal({
                        id: f.id,
                        type: 'folder',
                        name: f.name,
                      });
                    }}
                    className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                  >
                    <Share2
                      size={16}
                      className="text-[var(--fmkal-text-secondary)]"
                    />
                    <span>{t('files.sharingOptions')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.folder;
                    setActionMenuTarget(null);
                    openEditFolderModal(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Pencil
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.rename')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.folder;
                    setActionMenuTarget(null);
                    void openMoveModal({
                      id: f.id,
                      type: 'folder',
                      name: f.name,
                    });
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <FolderInput
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.move')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.folder;
                    setActionMenuTarget(null);
                    void handleDownloadFolderAsZip(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Download
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.downloadAsZip')}</span>
                </button>
                <div className="my-1 border-t border-[var(--fmkal-surface-divider)]" />
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.folder;
                    setActionMenuTarget(null);
                    void handleDeleteFolder(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] transition-colors cursor-pointer text-left"
                >
                  <Trash2 size={16} />
                  <span>{t('files.deleteToTrash')}</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void handleToggleFileFavorite(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Star
                    size={16}
                    className={
                      actionMenuTarget.file.isFavorite
                        ? 'text-[var(--fmkal-glow-amber)]'
                        : 'text-[var(--fmkal-text-secondary)]'
                    }
                    fill={
                      actionMenuTarget.file.isFavorite ? 'currentColor' : 'none'
                    }
                  />
                  <span>
                    {actionMenuTarget.file.isFavorite
                      ? t('files.unfavorite')
                      : t('files.favorite')}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    setDetailsTarget({ type: 'file', file: f });
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Info size={16} className="text-[var(--fmkal-text-secondary)]" />
                  <span>{t('files.details')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void openPreviewModal(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Eye size={16} className="text-[var(--fmkal-text-secondary)]" />
                  <span>{t('files.preview')}</span>
                </button>
                {!isDemo && (
                  <button
                    type="button"
                    onClick={() => {
                      const f = actionMenuTarget.file;
                      setActionMenuTarget(null);
                      openQuickShareModal({
                        id: f.id,
                        type: 'file',
                        name: f.name,
                      });
                    }}
                    className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                  >
                    <Share2
                      size={16}
                      className="text-[var(--fmkal-text-secondary)]"
                    />
                    <span>{t('files.sharingOptions')}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    openRenameFileModal(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Pencil
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.rename')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void openMoveModal({
                      id: f.id,
                      type: 'file',
                      name: f.name,
                    });
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <FolderInput
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.move')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void handleCopyFile(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Copy
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.copy')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void openVersionsModal(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <History
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('versions.title')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void handleDownloadFile(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                >
                  <Download
                    size={16}
                    className="text-[var(--fmkal-text-secondary)]"
                  />
                  <span>{t('files.download')}</span>
                </button>
                {isZipArchive(actionMenuTarget.file) && (
                  <button
                    type="button"
                    onClick={() => {
                      const f = actionMenuTarget.file;
                      setActionMenuTarget(null);
                      void handleUnzipFile(f);
                    }}
                    className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer text-left"
                  >
                    <Archive
                      size={16}
                      className="text-[var(--fmkal-text-secondary)]"
                    />
                    <span>{t('files.unzip')}</span>
                  </button>
                )}
                <div className="my-1 border-t border-[var(--fmkal-surface-divider)]" />
                <button
                  type="button"
                  onClick={() => {
                    const f = actionMenuTarget.file;
                    setActionMenuTarget(null);
                    void handleDeleteFile(f);
                  }}
                  className="flex items-center gap-3 w-full px-3 py-2.5 rounded-xl text-sm text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] transition-colors cursor-pointer text-left"
                >
                  <Trash2 size={16} />
                  <span>{t('files.deleteToTrash')}</span>
                </button>
              </>
            )}
          </div>
        )}
      </CyberGlassModal>

      {/* Item Details Modal */}
      <CyberGlassModal
        open={detailsTarget !== null}
        onClose={() => setDetailsTarget(null)}
        closeAriaLabel={t('common.close')}
        maxWidth="sm"
        headerIcon={<Info size={18} />}
        title={t('files.details')}
        subtitle={
          detailsTarget?.type === 'folder'
            ? detailsTarget.folder.name
            : detailsTarget?.file.name
        }
      >
        {detailsTarget && (
          <div className="flex flex-col gap-3 text-xs">
            {detailsTarget.type === 'file' ? (
              <>
                <div className="flex items-center justify-between py-2 border-b border-[var(--fmkal-surface-divider)]">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.sizeColumn')}
                  </span>
                  <span className="font-medium text-[var(--fmkal-text-primary)]">
                    {formatBytes(detailsTarget.file.sizeBytes)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 border-b border-[var(--fmkal-surface-divider)]">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.mimeTypeLabel')}
                  </span>
                  <span className="font-mono text-[var(--fmkal-text-primary)]">
                    {detailsTarget.file.mimeType}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 border-b border-[var(--fmkal-surface-divider)]">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.createdColumn')}
                  </span>
                  <span className="text-[var(--fmkal-text-primary)]">
                    {formatDateTime(detailsTarget.file.createdAt)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.updatedColumn')}
                  </span>
                  <span className="text-[var(--fmkal-text-primary)]">
                    {formatDateTime(detailsTarget.file.updatedAt)}
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between py-2 border-b border-[var(--fmkal-surface-divider)]">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.mimeTypeLabel')}
                  </span>
                  <span className="font-medium text-[var(--fmkal-text-primary)]">
                    {t('files.folderTypeLabel')}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2 border-b border-[var(--fmkal-surface-divider)]">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.createdColumn')}
                  </span>
                  <span className="text-[var(--fmkal-text-primary)]">
                    {formatDateTime(detailsTarget.folder.createdAt)}
                  </span>
                </div>
                <div className="flex items-center justify-between py-2">
                  <span className="text-[var(--fmkal-text-muted)]">
                    {t('files.updatedColumn')}
                  </span>
                  <span className="text-[var(--fmkal-text-primary)]">
                    {formatDateTime(detailsTarget.folder.updatedAt)}
                  </span>
                </div>
              </>
            )}
          </div>
        )}
      </CyberGlassModal>

      {/* Empty Trash Confirmation Modal */}
      <CyberGlassModal
        open={emptyTrashModalOpen}
        onClose={() => setEmptyTrashModalOpen(false)}
        closeAriaLabel={t('common.close')}
        state="error"
        maxWidth="sm"
        headerIcon={<Trash2 size={18} />}
        title={t('trash.emptyTrash')}
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-[var(--fmkal-text-secondary)]">
            {t('trash.emptyTrashConfirm')}
          </p>
          <div className="flex items-center justify-end gap-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setEmptyTrashModalOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              variant="danger"
              size="sm"
              loading={emptyTrashBusy}
              onClick={() => void handleConfirmEmptyTrash()}
            >
              {t('common.confirm')}
            </GlassButton>
          </div>
        </div>
      </CyberGlassModal>
    </div>
  );
}
