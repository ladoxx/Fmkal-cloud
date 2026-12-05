import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  File as FileIcon,
  Folder,
  FolderOpen,
  FolderPlus,
  Network,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CreateExternalWebDavMountRequest,
  ExternalWebDavMountDto,
  WebDavEntryDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { apiRequest, getAccessToken, isApiError } from '../../lib/apiClient';

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function TailscaleWebDavPanel() {
  const { t, i18n } = useTranslation();
  const uploadRef = useRef<HTMLInputElement | null>(null);

  const [mounts, setMounts] = useState<ExternalWebDavMountDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [copiedCmd, setCopiedCmd] = useState<boolean>(false);

  // Add form state
  const [name, setName] = useState<string>('');
  const [endpointUrl, setEndpointUrl] = useState<string>('');
  const [username, setUsername] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [basePath, setBasePath] = useState<string>('/');

  // Browser modal state
  const [activeMount, setActiveMount] =
    useState<ExternalWebDavMountDto | null>(null);
  const [currentPath, setCurrentPath] = useState<string>('');
  const [entries, setEntries] = useState<WebDavEntryDto[]>([]);
  const [loadingEntries, setLoadingEntries] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');

  const resolveError = useCallback(
    (err: unknown): string => {
      if (isApiError(err) && i18n.exists(err.messageKey)) {
        return t(err.messageKey, { defaultValue: t('common.errorGeneric') });
      }
      return t('common.errorGeneric');
    },
    [i18n, t],
  );

  const loadMounts = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<ExternalWebDavMountDto[]>(
        '/devices/webdav',
        { method: 'GET' },
      );
      setMounts(data);
    } catch {
      // ignore initial load error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMounts();
  }, [loadMounts]);

  const handleCreateMount = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const payload: CreateExternalWebDavMountRequest = {
        name: name.trim(),
        endpointUrl: endpointUrl.trim(),
        username: username.trim() || undefined,
        password: password || undefined,
        basePath: basePath.trim() || '/',
      };
      await apiRequest<ExternalWebDavMountDto>('/devices/webdav', {
        method: 'POST',
        body: payload,
      });
      setName('');
      setEndpointUrl('');
      setUsername('');
      setPassword('');
      setBasePath('/');
      setShowAddForm(false);
      setStatus(t('devices.webdav.addedSuccess'));
      await loadMounts();
    } catch (err) {
      setError(resolveError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteMount = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/devices/webdav/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      await loadMounts();
    } catch (err) {
      setError(resolveError(err));
    } finally {
      setBusy(false);
    }
  };

  const loadEntries = useCallback(
    async (mount: ExternalWebDavMountDto, path: string) => {
      setLoadingEntries(true);
      setError(null);
      try {
        const q = path ? `?path=${encodeURIComponent(path)}` : '';
        const list = await apiRequest<WebDavEntryDto[]>(
          `/devices/webdav/${encodeURIComponent(mount.id)}/list${q}`,
          { method: 'GET' },
        );
        setEntries(list);
      } catch (err) {
        setError(resolveError(err));
      } finally {
        setLoadingEntries(false);
      }
    },
    [resolveError],
  );

  const handleOpenMount = (mount: ExternalWebDavMountDto) => {
    setActiveMount(mount);
    setCurrentPath('');
    void loadEntries(mount, '');
  };

  const handleCreateFolder = async () => {
    if (!activeMount || !newFolderName.trim()) return;
    setBusy(true);
    try {
      const target = currentPath
        ? `${currentPath}/${newFolderName.trim()}`
        : newFolderName.trim();
      await apiRequest(
        `/devices/webdav/${encodeURIComponent(activeMount.id)}/mkdir`,
        { method: 'POST', body: { path: target } },
      );
      setNewFolderName('');
      await loadEntries(activeMount, currentPath);
    } catch (err) {
      setError(resolveError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!activeMount || !files || files.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const token = getAccessToken();
      for (const file of Array.from(files)) {
        const form = new FormData();
        form.append('file', file);
        const q = currentPath ? `?path=${encodeURIComponent(currentPath)}` : '';
        const res = await fetch(
          `/api/v1/devices/webdav/${encodeURIComponent(activeMount.id)}/upload${q}`,
          {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            body: form,
            credentials: 'include',
          },
        );
        if (!res.ok) throw new Error('upload_failed');
      }
      await loadEntries(activeMount, currentPath);
    } catch {
      setError(t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const handleDownload = async (entry: WebDavEntryDto) => {
    if (!activeMount) return;
    const token = getAccessToken();
    const res = await fetch(
      `/api/v1/devices/webdav/${encodeURIComponent(activeMount.id)}/download?path=${encodeURIComponent(entry.relativePath)}`,
      {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        credentials: 'include',
      },
    );
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  const handleDeleteEntry = async (entry: WebDavEntryDto) => {
    if (!activeMount) return;
    setBusy(true);
    try {
      await apiRequest(
        `/devices/webdav/${encodeURIComponent(activeMount.id)}/entry?path=${encodeURIComponent(entry.relativePath)}`,
        { method: 'DELETE' },
      );
      await loadEntries(activeMount, currentPath);
    } catch (err) {
      setError(resolveError(err));
    } finally {
      setBusy(false);
    }
  };

  const quickSetupCmd = `rclone serve webdav "/path/to/folder" --addr 127.0.0.1:8080 --user fmkal --pass YOUR_STRONG_PASS\ntailscale funnel 8080`;

  return (
    <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="lg">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-cyber-electric)] shrink-0">
            <Network size={20} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                {t('devices.webdav.title')}
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-cyber-electric)]">
                <ShieldCheck size={12} />
                {t('devices.webdav.openSourceBadge')}
              </span>
            </div>
            <p className="text-xs text-[var(--fmkal-text-secondary)] mt-1">
              {t('devices.webdav.subtitle')}
            </p>
          </div>
        </div>

        <GlassButton
          variant="primary"
          size="sm"
          leftIcon={<Plus size={15} />}
          onClick={() => setShowAddForm((prev) => !prev)}
        >
          {t('devices.webdav.addButton')}
        </GlassButton>
      </div>

      {/* 2-Command Tailscale Funnel + Rclone Guide */}
      <div className="mb-4 rounded-xl p-3.5 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]">
        <div className="flex items-center justify-between gap-2 mb-2">
          <span className="text-xs font-semibold text-[var(--fmkal-text-primary)]">
            {t('devices.webdav.guideTitle')}
          </span>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(quickSetupCmd);
              setCopiedCmd(true);
              setTimeout(() => setCopiedCmd(false), 2000);
            }}
            className="inline-flex items-center gap-1 text-[11px] text-[var(--fmkal-cyber-electric)] hover:underline cursor-pointer"
          >
            <Copy size={12} />
            {copiedCmd ? t('common.copied') : t('common.copy')}
          </button>
        </div>
        <pre className="text-[11px] font-mono text-[var(--fmkal-text-secondary)] overflow-x-auto whitespace-pre-wrap">
          {quickSetupCmd}
        </pre>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-xl px-4 py-2.5 text-xs border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-text-primary)]"
        >
          {error}
        </div>
      )}

      {status && (
        <div
          role="status"
          className="mb-3 flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs border border-[var(--fmkal-accent-emerald)] bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-text-primary)]"
        >
          <CheckCircle2 size={14} />
          <span>{status}</span>
        </div>
      )}

      {showAddForm && (
        <form
          onSubmit={(e) => void handleCreateMount(e)}
          className="mb-4 grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl p-4 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass-strong)]"
        >
          <GlassInput
            size="sm"
            label={t('devices.webdav.nameLabel')}
            placeholder="ör. Ev PC (Tailscale)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />
          <GlassInput
            size="sm"
            label={t('devices.webdav.urlLabel')}
            placeholder="https://my-pc.tailxxxx.ts.net"
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            required
          />
          <GlassInput
            size="sm"
            label={t('admin.username')}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <GlassInput
            size="sm"
            type="password"
            label={t('admin.password')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <GlassInput
            size="sm"
            label={t('devices.webdav.basePathLabel')}
            value={basePath}
            onChange={(e) => setBasePath(e.target.value)}
          />
          <div className="flex items-end justify-end gap-2">
            <GlassButton
              type="button"
              size="sm"
              variant="glass"
              onClick={() => setShowAddForm(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              size="sm"
              variant="emerald"
              loading={busy}
            >
              {t('devices.webdav.connectAndTest')}
            </GlassButton>
          </div>
        </form>
      )}

      {loading ? (
        <div className="py-4 text-center text-xs text-[var(--fmkal-text-muted)]">
          {t('common.loading')}
        </div>
      ) : mounts.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--fmkal-border-glass)] px-4 py-6 text-center text-xs text-[var(--fmkal-text-muted)]">
          {t('devices.webdav.emptyState')}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {mounts.map((mount) => (
            <div
              key={mount.id}
              className="flex items-center justify-between gap-3 rounded-xl px-4 py-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                    {mount.name}
                  </span>
                  {mount.isTailscale && (
                    <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-cyber-electric)]">
                      Tailscale
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-mono text-[var(--fmkal-text-muted)] truncate">
                  {mount.endpointUrl}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <GlassButton
                  size="sm"
                  variant="primary"
                  leftIcon={<FolderOpen size={13} />}
                  onClick={() => handleOpenMount(mount)}
                >
                  {t('devices.browserFolder.openButton')}
                </GlassButton>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleDeleteMount(mount.id)}
                  className="p-1.5 rounded-lg text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] cursor-pointer"
                  title={t('common.delete')}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Interactive WebDAV / Tailscale Browser Modal */}
      <CyberGlassModal
        open={activeMount !== null}
        onClose={() => setActiveMount(null)}
        maxWidth="lg"
        title={activeMount ? activeMount.name : ''}
        subtitle={currentPath ? `/${currentPath}` : '/'}
        headerIcon={<Network size={18} />}
      >
        {activeMount && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {currentPath && (
                  <GlassButton
                    size="sm"
                    variant="glass"
                    leftIcon={<ArrowLeft size={13} />}
                    onClick={() => {
                      const parent = currentPath
                        .split('/')
                        .slice(0, -1)
                        .join('/');
                      setCurrentPath(parent);
                      void loadEntries(activeMount, parent);
                    }}
                  >
                    {t('common.back')}
                  </GlassButton>
                )}
                <GlassButton
                  size="sm"
                  variant="glass"
                  leftIcon={<RefreshCw size={13} />}
                  onClick={() => void loadEntries(activeMount, currentPath)}
                >
                  {t('common.refresh')}
                </GlassButton>
              </div>

              <div>
                <input
                  ref={uploadRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleUpload(e.target.files);
                    e.target.value = '';
                  }}
                />
                <GlassButton
                  size="sm"
                  variant="emerald"
                  loading={busy}
                  leftIcon={<Upload size={13} />}
                  onClick={() => uploadRef.current?.click()}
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
                onClick={() => void handleCreateFolder()}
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
                    key={entry.relativePath}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-[var(--fmkal-surface-pill-hover)]"
                  >
                    <button
                      type="button"
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                      onClick={() => {
                        if (entry.isDir) {
                          setCurrentPath(entry.relativePath);
                          void loadEntries(activeMount, entry.relativePath);
                        } else {
                          void handleDownload(entry);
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
                            onClick={() => void handleDownload(entry)}
                            className="p-1 rounded hover:bg-[var(--fmkal-surface-input)] cursor-pointer"
                            title={t('files.download')}
                          >
                            <Download size={13} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteEntry(entry)}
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
