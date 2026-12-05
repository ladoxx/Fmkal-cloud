import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Download,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import {
  createBrowserSubfolder,
  deleteBrowserEntry,
  downloadBrowserFile,
  ensureFolderPermission,
  isBrowserFolderApiSupported,
  listBrowserDirectory,
  listSavedBrowserFolders,
  pickAndSaveBrowserFolder,
  removeSavedBrowserFolder,
  writeBrowserFile,
  type BrowserFolderEntry,
  type SavedBrowserFolder,
} from './browserFolderStorage';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function BrowserFoldersPanel() {
  const { t } = useTranslation();
  const supported = isBrowserFolderApiSupported();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [folders, setFolders] = useState<SavedBrowserFolder[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  // Active browser modal
  const [activeFolder, setActiveFolder] = useState<SavedBrowserFolder | null>(
    null,
  );
  const [pathSegments, setPathSegments] = useState<string[]>([]);
  const [entries, setEntries] = useState<BrowserFolderEntry[]>([]);
  const [loadingEntries, setLoadingEntries] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');

  const loadFolders = useCallback(async () => {
    try {
      const saved = await listSavedBrowserFolders();
      setFolders(saved);
    } catch {
      // ignore IndexedDB errors
    }
  }, []);

  useEffect(() => {
    void loadFolders();
  }, [loadFolders]);

  const loadDirectory = useCallback(
    async (folder: SavedBrowserFolder, segments: string[]) => {
      setLoadingEntries(true);
      setError(null);
      try {
        const granted = await ensureFolderPermission(folder.handle, true);
        if (!granted) {
          setError(t('devices.browserFolder.permissionDenied'));
          return;
        }
        const list = await listBrowserDirectory(folder.handle, segments);
        setEntries(list);
      } catch {
        setError(t('devices.browserFolder.readError'));
      } finally {
        setLoadingEntries(false);
      }
    },
    [t],
  );

  const handleConnectFolder = async () => {
    setError(null);
    setBusy(true);
    try {
      const added = await pickAndSaveBrowserFolder();
      if (added) {
        await loadFolders();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(t('devices.browserFolder.unsupportedHint'));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenFolder = async (folder: SavedBrowserFolder) => {
    setActiveFolder(folder);
    setPathSegments([]);
    await loadDirectory(folder, []);
  };

  const handleRemoveFolder = async (id: string) => {
    await removeSavedBrowserFolder(id);
    await loadFolders();
  };

  const handleCreateSubfolder = async () => {
    if (!activeFolder || !newFolderName.trim()) return;
    setBusy(true);
    try {
      await createBrowserSubfolder(
        activeFolder.handle,
        pathSegments,
        newFolderName,
      );
      setNewFolderName('');
      await loadDirectory(activeFolder, pathSegments);
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | null) => {
    if (!activeFolder || !fileList || fileList.length === 0) return;
    setBusy(true);
    try {
      for (const file of Array.from(fileList)) {
        await writeBrowserFile(activeFolder.handle, pathSegments, file);
      }
      await loadDirectory(activeFolder, pathSegments);
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteEntry = async (name: string) => {
    if (!activeFolder) return;
    setBusy(true);
    try {
      await deleteBrowserEntry(activeFolder.handle, pathSegments, name);
      await loadDirectory(activeFolder, pathSegments);
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
            <Globe size={20} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                {t('devices.browserFolder.title')}
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                <ShieldCheck size={12} />
                {t('devices.browserFolder.zeroInstallBadge')}
              </span>
            </div>
            <p className="text-xs text-[var(--fmkal-text-secondary)] mt-1">
              {t('devices.browserFolder.subtitle')}
            </p>
          </div>
        </div>

        <GlassButton
          variant="emerald"
          size="sm"
          disabled={!supported || busy}
          loading={busy}
          leftIcon={<FolderPlus size={15} />}
          onClick={() => void handleConnectFolder()}
        >
          {t('devices.browserFolder.connectButton')}
        </GlassButton>
      </div>

      {!supported && (
        <div className="rounded-xl px-4 py-3 text-xs border border-[var(--fmkal-accent-warning)] bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-text-primary)]">
          {t('devices.browserFolder.unsupportedHint')}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-xl px-4 py-2.5 text-xs border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-text-primary)]"
        >
          {error}
        </div>
      )}

      {folders.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--fmkal-border-glass)] px-4 py-6 text-center text-xs text-[var(--fmkal-text-muted)]">
          {t('devices.browserFolder.emptyState')}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {folders.map((folder) => (
            <div
              key={folder.id}
              className="flex items-center justify-between gap-3 rounded-xl px-4 py-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Folder
                  size={18}
                  className="text-[var(--fmkal-accent-emerald)] shrink-0"
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                    {folder.name}
                  </div>
                  <div className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {t('devices.browserFolder.localSandboxNote')}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <GlassButton
                  size="sm"
                  variant="primary"
                  leftIcon={<FolderOpen size={13} />}
                  onClick={() => void handleOpenFolder(folder)}
                >
                  {t('devices.browserFolder.openButton')}
                </GlassButton>
                <button
                  type="button"
                  onClick={() => void handleRemoveFolder(folder.id)}
                  title={t('common.delete')}
                  className="p-1.5 rounded-lg text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Interactive Local Folder Browser Modal */}
      <CyberGlassModal
        open={activeFolder !== null}
        onClose={() => setActiveFolder(null)}
        maxWidth="lg"
        title={activeFolder ? activeFolder.name : ''}
        subtitle={
          pathSegments.length > 0 ? `/${pathSegments.join('/')}` : '/'
        }
        headerIcon={<FolderOpen size={18} />}
      >
        {activeFolder && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {pathSegments.length > 0 && (
                  <GlassButton
                    size="sm"
                    variant="glass"
                    leftIcon={<ArrowLeft size={13} />}
                    onClick={() => {
                      const next = pathSegments.slice(0, -1);
                      setPathSegments(next);
                      void loadDirectory(activeFolder, next);
                    }}
                  >
                    {t('common.back')}
                  </GlassButton>
                )}
                <GlassButton
                  size="sm"
                  variant="glass"
                  leftIcon={<RefreshCw size={13} />}
                  onClick={() => void loadDirectory(activeFolder, pathSegments)}
                >
                  {t('common.refresh')}
                </GlassButton>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={uploadInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadFiles(e.target.files);
                    e.target.value = '';
                  }}
                />
                <GlassButton
                  size="sm"
                  variant="emerald"
                  loading={busy}
                  leftIcon={<Upload size={13} />}
                  onClick={() => uploadInputRef.current?.click()}
                >
                  {t('files.upload')}
                </GlassButton>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex-1">
                <GlassInput
                  size="sm"
                  placeholder={t('files.newFolder')}
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                />
              </div>
              <GlassButton
                size="sm"
                variant="primary"
                disabled={!newFolderName.trim() || busy}
                leftIcon={<FolderPlus size={13} />}
                onClick={() => void handleCreateSubfolder()}
              >
                {t('common.create')}
              </GlassButton>
            </div>

            <div className="max-h-[360px] overflow-y-auto divide-y divide-[var(--fmkal-surface-divider)] rounded-xl border border-[var(--fmkal-border-glass)]">
              {loadingEntries ? (
                <div className="py-8 text-center text-xs text-[var(--fmkal-text-muted)]">
                  {t('common.loading')}
                </div>
              ) : entries.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--fmkal-text-muted)]">
                  {t('files.emptyFolder')}
                </div>
              ) : (
                entries.map((entry) => (
                  <div
                    key={entry.name}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-[var(--fmkal-surface-pill-hover)]"
                  >
                    <button
                      type="button"
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      onClick={() => {
                        if (entry.isDir) {
                          const next = [...pathSegments, entry.name];
                          setPathSegments(next);
                          void loadDirectory(activeFolder, next);
                        } else {
                          void downloadBrowserFile(
                            activeFolder.handle,
                            pathSegments,
                            entry.name,
                          );
                        }
                      }}
                    >
                      {entry.isDir ? (
                        <Folder
                          size={15}
                          className="text-[var(--fmkal-cyber-electric)] shrink-0"
                        />
                      ) : (
                        <FileIcon
                          size={15}
                          className="text-[var(--fmkal-text-muted)] shrink-0"
                        />
                      )}
                      <span className="truncate font-medium text-[var(--fmkal-text-primary)]">
                        {entry.name}
                      </span>
                    </button>

                    <div className="flex items-center gap-2 shrink-0">
                      {!entry.isDir && (
                        <>
                          <span className="text-[var(--fmkal-text-muted)]">
                            {formatBytes(entry.sizeBytes)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadBrowserFile(
                                activeFolder.handle,
                                pathSegments,
                                entry.name,
                              )
                            }
                            className="p-1 rounded hover:bg-[var(--fmkal-surface-input)] cursor-pointer"
                            title={t('files.download')}
                          >
                            <Download size={13} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteEntry(entry.name)}
                        className="p-1 rounded text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
                        title={t('common.delete')}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </CyberGlassModal>
    </AmbientGlowCard>
  );
}
