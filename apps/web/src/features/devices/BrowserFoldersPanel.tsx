import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  Image as ImageIcon,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Upload,
  X,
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
  getBrowserFile,
  isBrowserFolderApiSupported,
  isBrowserImageFileName,
  listBrowserDirectory,
  listSavedBrowserFolders,
  pickAndSaveBrowserFolder,
  removeSavedBrowserFolder,
  writeBrowserFile,
  type BrowserFolderEntry,
  type SavedBrowserFolder,
} from './browserFolderStorage';

interface FallbackBrowserFolder {
  readonly id: string;
  readonly name: string;
  readonly files: readonly {
    readonly relativePath: string;
    readonly file: File;
  }[];
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function BrowserFoldersPanel() {
  const { t } = useTranslation();
  const isSecure = typeof window !== 'undefined' && window.isSecureContext;
  const nativeSupported = isBrowserFolderApiSupported();
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const fallbackDirInputRef = useRef<HTMLInputElement | null>(null);

  const [folders, setFolders] = useState<SavedBrowserFolder[]>([]);
  const [fallbackFolders, setFallbackFolders] = useState<
    FallbackBrowserFolder[]
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  // Active native browser modal
  const [activeFolder, setActiveFolder] = useState<SavedBrowserFolder | null>(
    null,
  );
  // Active fallback (HTTP / webkitdirectory) modal
  const [activeFallback, setActiveFallback] =
    useState<FallbackBrowserFolder | null>(null);

  const [pathSegments, setPathSegments] = useState<string[]>([]);
  const [entries, setEntries] = useState<BrowserFolderEntry[]>([]);
  const [loadingEntries, setLoadingEntries] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [previewImage, setPreviewImage] = useState<{
    readonly name: string;
    readonly url: string;
  } | null>(null);

  const closePreviewImage = useCallback(() => {
    setPreviewImage((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      if (previewImage) {
        URL.revokeObjectURL(previewImage.url);
      }
    };
  }, [previewImage]);

  const handlePreviewBrowserImage = async (name: string) => {
    try {
      let file: File | null = null;
      if (activeFolder) {
        file = await getBrowserFile(activeFolder.handle, pathSegments, name);
      } else if (activeFallback) {
        const targetRel =
          pathSegments.length > 0 ? `${pathSegments.join('/')}/${name}` : name;
        file =
          activeFallback.files.find((f) => f.relativePath === targetRel)?.file ??
          null;
      }
      if (!file) return;
      const url = URL.createObjectURL(file);
      setPreviewImage((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { name, url };
      });
    } catch {
      setError(t('devices.browserFolder.readError'));
    }
  };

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

  const computeFallbackEntries = useCallback(
    (folder: FallbackBrowserFolder, segments: string[]): BrowserFolderEntry[] => {
      const prefix = segments.length > 0 ? `${segments.join('/')}/` : '';
      const dirSet = new Set<string>();
      const files: BrowserFolderEntry[] = [];

      for (const item of folder.files) {
        if (!item.relativePath.startsWith(prefix)) continue;
        const rest = item.relativePath.slice(prefix.length);
        const parts = rest.split('/').filter(Boolean);
        if (parts.length === 0) continue;
        if (parts.length > 1) {
          dirSet.add(parts[0]);
        } else {
          files.push({
            name: parts[0],
            isDir: false,
            sizeBytes: item.file.size,
            lastModified: item.file.lastModified,
          });
        }
      }

      const dirs: BrowserFolderEntry[] = Array.from(dirSet)
        .sort((a, b) => a.localeCompare(b))
        .map((name) => ({
          name,
          isDir: true,
          sizeBytes: 0,
          lastModified: 0,
        }));

      files.sort((a, b) => a.name.localeCompare(b.name));
      return [...dirs, ...files];
    },
    [],
  );

  const handleConnectFolder = async () => {
    setError(null);
    if (!nativeSupported) {
      // Fallback to native <input webkitdirectory /> so it works on HTTP LAN IPs and Firefox/Safari!
      fallbackDirInputRef.current?.click();
      return;
    }

    setBusy(true);
    try {
      const added = await pickAndSaveBrowserFolder();
      if (added) {
        setFolders((prev) => [
          added,
          ...prev.filter((f) => f.id !== added.id),
        ]);
        await loadFolders().catch(() => undefined);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof DOMException && err.name === 'SecurityError') {
        setError(
          'Tarayıcı güvenlik gereği Masaüstü/İndirilenler/C:\\ gibi sistem klasörlerine doğrudan izin vermez. İçinde yeni bir alt klasör (ör. FMKAL) oluşturup onu seçin.',
        );
        return;
      }
      const detail = err instanceof Error ? err.message : String(err);
      setError(`${t('devices.browserFolder.readError')} (${detail})`);
    } finally {
      setBusy(false);
    }
  };

  const handleFallbackDirSelected = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const rawFiles = Array.from(fileList);
    const firstRel =
      (rawFiles[0] as File & { webkitRelativePath?: string })
        .webkitRelativePath || rawFiles[0].name;
    const rootName = firstRel.split('/')[0] || 'Local Folder';

    const mapped = rawFiles.map((file) => {
      const rel =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
        file.name;
      const withoutRoot = rel.startsWith(`${rootName}/`)
        ? rel.slice(rootName.length + 1)
        : rel;
      return { relativePath: withoutRoot, file };
    });

    const newFallback: FallbackBrowserFolder = {
      id: crypto.randomUUID(),
      name: rootName,
      files: mapped,
    };
    setFallbackFolders((prev) => [newFallback, ...prev]);
  };

  const handleOpenFolder = async (folder: SavedBrowserFolder) => {
    setActiveFallback(null);
    setActiveFolder(folder);
    setPathSegments([]);
    await loadDirectory(folder, []);
  };

  const handleOpenFallbackFolder = (folder: FallbackBrowserFolder) => {
    setActiveFolder(null);
    setActiveFallback(folder);
    setPathSegments([]);
    setEntries(computeFallbackEntries(folder, []));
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

  const handleDownloadFallbackFile = (name: string) => {
    if (!activeFallback) return;
    const targetRel =
      pathSegments.length > 0 ? `${pathSegments.join('/')}/${name}` : name;
    const found = activeFallback.files.find((f) => f.relativePath === targetRel);
    if (!found) return;
    const url = URL.createObjectURL(found.file);
    const a = document.createElement('a');
    a.href = url;
    a.download = found.file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const isModalOpen = activeFolder !== null || activeFallback !== null;
  const activeTitle = activeFolder?.name ?? activeFallback?.name ?? '';

  return (
    <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
      {/* Hidden webkitdirectory input for HTTP / Firefox / Safari fallback */}
      <input
        ref={fallbackDirInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          handleFallbackDirSelected(e.target.files);
          e.target.value = '';
        }}
      />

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
          disabled={busy}
          loading={busy}
          leftIcon={<FolderPlus size={15} />}
          onClick={() => void handleConnectFolder()}
        >
          {t('devices.browserFolder.connectButton')}
        </GlassButton>
      </div>

      {!isSecure && (
        <div className="mb-3 flex items-start gap-2.5 rounded-xl px-4 py-3 text-xs border border-[var(--fmkal-accent-warning)] bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-text-primary)]">
          <AlertTriangle
            size={15}
            className="text-[var(--fmkal-accent-warning)] shrink-0 mt-0.5"
          />
          <span>{t('devices.browserFolder.httpsRequiredNotice')}</span>
        </div>
      )}

      {isSecure && !nativeSupported && (
        <div className="mb-3 rounded-xl px-4 py-3 text-xs border border-[var(--fmkal-accent-warning)] bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-text-primary)]">
          {t('devices.browserFolder.unsupportedHint')}
        </div>
      )}

      <div className="mb-3 flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-[11px] border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)]">
        <Smartphone
          size={14}
          className="text-[var(--fmkal-cyber-electric)] shrink-0 mt-0.5"
        />
        <span>
          <strong>Sadece bu bilgisayarda geçerlidir:</strong> Tarayıcı klasörü bu PC&apos;deki tarayıcıya bağlıdır (Fotoğraflar sayfasında da önizlenir). PC dosyalarınıza <strong>telefondan</strong> erişmek için aşağıdaki <strong>Tailscale + WebDAV</strong> veya <strong>FMKAL Go Agent</strong> yöntemini kullanın.
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-xl px-4 py-2.5 text-xs border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-text-primary)]"
        >
          {error}
        </div>
      )}

      {folders.length === 0 && fallbackFolders.length === 0 ? (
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

          {fallbackFolders.map((folder) => (
            <div
              key={folder.id}
              className="flex items-center justify-between gap-3 rounded-xl px-4 py-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Folder
                  size={18}
                  className="text-[var(--fmkal-cyber-electric)] shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                      {folder.name}
                    </span>
                    <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]">
                      {t('devices.browserFolder.readOnlyModeBadge')}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {folder.files.length} • {t('devices.browserFolder.localSandboxNote')}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <GlassButton
                  size="sm"
                  variant="primary"
                  leftIcon={<FolderOpen size={13} />}
                  onClick={() => handleOpenFallbackFolder(folder)}
                >
                  {t('devices.browserFolder.openButton')}
                </GlassButton>
                <button
                  type="button"
                  onClick={() =>
                    setFallbackFolders((prev) =>
                      prev.filter((f) => f.id !== folder.id),
                    )
                  }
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
        open={isModalOpen}
        onClose={() => {
          setActiveFolder(null);
          setActiveFallback(null);
        }}
        maxWidth="lg"
        title={activeTitle}
        subtitle={pathSegments.length > 0 ? `/${pathSegments.join('/')}` : '/'}
        headerIcon={<FolderOpen size={18} />}
      >
        {isModalOpen && (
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
                      if (activeFolder) {
                        void loadDirectory(activeFolder, next);
                      } else if (activeFallback) {
                        setEntries(computeFallbackEntries(activeFallback, next));
                      }
                    }}
                  >
                    {t('common.back')}
                  </GlassButton>
                )}
                {activeFolder && (
                  <GlassButton
                    size="sm"
                    variant="glass"
                    leftIcon={<RefreshCw size={13} />}
                    onClick={() => void loadDirectory(activeFolder, pathSegments)}
                  >
                    {t('common.refresh')}
                  </GlassButton>
                )}
              </div>

              {activeFolder && (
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
              )}
            </div>

            {activeFolder && (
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
            )}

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
                          if (activeFolder) {
                            void loadDirectory(activeFolder, next);
                          } else if (activeFallback) {
                            setEntries(
                              computeFallbackEntries(activeFallback, next),
                            );
                          }
                        } else if (isBrowserImageFileName(entry.name)) {
                          void handlePreviewBrowserImage(entry.name);
                        } else if (activeFolder) {
                          void downloadBrowserFile(
                            activeFolder.handle,
                            pathSegments,
                            entry.name,
                          );
                        } else {
                          handleDownloadFallbackFile(entry.name);
                        }
                      }}
                    >
                      {entry.isDir ? (
                        <Folder
                          size={15}
                          className="text-[var(--fmkal-cyber-electric)] shrink-0"
                        />
                      ) : isBrowserImageFileName(entry.name) ? (
                        <ImageIcon
                          size={15}
                          className="text-[var(--fmkal-accent-emerald)] shrink-0"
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
                            onClick={() => {
                              if (activeFolder) {
                                void downloadBrowserFile(
                                  activeFolder.handle,
                                  pathSegments,
                                  entry.name,
                                );
                              } else {
                                handleDownloadFallbackFile(entry.name);
                              }
                            }}
                            className="p-1 rounded hover:bg-[var(--fmkal-surface-input)] cursor-pointer"
                            title={t('files.download')}
                          >
                            <Download size={13} />
                          </button>
                        </>
                      )}
                      {activeFolder && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteEntry(entry.name)}
                          className="p-1 rounded text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
                          title={t('common.delete')}
                        >
                          <Trash2 size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </CyberGlassModal>

      {previewImage && (
        <div
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={closePreviewImage}
        >
          <div
            className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between gap-4 text-white text-xs">
              <span className="truncate font-medium">{previewImage.name}</span>
              <button
                type="button"
                onClick={closePreviewImage}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
                aria-label={t('common.close')}
              >
                <X size={16} />
              </button>
            </div>
            <img
              src={previewImage.url}
              alt={previewImage.name}
              className="max-h-[82vh] max-w-full rounded-xl object-contain shadow-2xl"
            />
          </div>
        </div>
      )}
    </AmbientGlowCard>
  );
}
