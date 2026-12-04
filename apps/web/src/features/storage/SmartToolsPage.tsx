import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  FileSearch,
  HardDrive,
  Loader2,
  Lock,
  RefreshCw,
  ScanLine,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import type {
  DuplicateScanResponse,
  LocalScanResponse,
  OcrIndexStatusResponse,
  OcrSearchResultDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { fetchFileBlob } from '../files/filesApi';
import { useAuth } from '../../stores/authStore';
import { deleteFile } from '../files/filesApi';
import {
  getDuplicates,
  getOcrStatus,
  runLocalScan,
  runOcrIndex,
  searchOcr,
} from './smartToolsApi';

type SmartTab = 'ocr' | 'duplicates' | 'local-scan';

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

export function SmartToolsPage() {
  const { t, i18n } = useTranslation();
  const { user, refreshProfile } = useAuth();
  const isDemo = user?.role === UserRole.DEMO;

  const [activeTab, setActiveTab] = useState<SmartTab>('ocr');
  const [bannerError, setBannerError] = useState<string | null>(null);

  // OCR state
  const [ocrStatus, setOcrStatus] = useState<OcrIndexStatusResponse | null>(
    null,
  );
  const [ocrQuery, setOcrQuery] = useState<string>('');
  const [ocrResults, setOcrResults] = useState<readonly OcrSearchResultDto[]>(
    [],
  );
  const [ocrSearching, setOcrSearching] = useState<boolean>(false);
  const [ocrIndexing, setOcrIndexing] = useState<boolean>(false);
  const [ocrHasSearched, setOcrHasSearched] = useState<boolean>(false);

  // Duplicates state
  const [duplicates, setDuplicates] = useState<DuplicateScanResponse | null>(
    null,
  );
  const [loadingDuplicates, setLoadingDuplicates] = useState<boolean>(false);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);

  // Local Scan state
  const [scanningLocal, setScanningLocal] = useState<boolean>(false);
  const [localScanResult, setLocalScanResult] =
    useState<LocalScanResponse | null>(null);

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

  const loadOcrStatus = useCallback(async (): Promise<void> => {
    try {
      const status = await getOcrStatus();
      setOcrStatus(status);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    }
  }, [resolveError]);

  const loadDuplicates = useCallback(async (): Promise<void> => {
    setLoadingDuplicates(true);
    setBannerError(null);
    try {
      const data = await getDuplicates();
      setDuplicates(data);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoadingDuplicates(false);
    }
  }, [resolveError]);

  useEffect(() => {
    if (activeTab === 'ocr') {
      void loadOcrStatus();
    } else if (activeTab === 'duplicates') {
      void loadDuplicates();
    }
  }, [activeTab, loadDuplicates, loadOcrStatus]);

  // --- OCR Handlers ---
  const handleRunOcrIndex = async (): Promise<void> => {
    setOcrIndexing(true);
    setBannerError(null);
    try {
      await runOcrIndex();
      await loadOcrStatus();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setOcrIndexing(false);
    }
  };

  const handleSearchOcr = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!ocrQuery.trim()) {
      return;
    }
    setOcrSearching(true);
    setOcrHasSearched(true);
    setBannerError(null);
    try {
      const results = await searchOcr(ocrQuery.trim());
      setOcrResults(results);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setOcrSearching(false);
    }
  };

  // --- Duplicate File Trash Handler ---
  const handleTrashDuplicate = async (fileId: string): Promise<void> => {
    setDeletingFileId(fileId);
    setBannerError(null);
    try {
      await deleteFile(fileId);
      await loadDuplicates();
      await refreshProfile();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setDeletingFileId(null);
    }
  };

  // --- Local Scan Handler ---
  const handleStartLocalScan = async (): Promise<void> => {
    if (isDemo) {
      return;
    }
    setScanningLocal(true);
    setLocalScanResult(null);
    setBannerError(null);
    try {
      const res = await runLocalScan();
      setLocalScanResult(res);
      await refreshProfile();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setScanningLocal(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Sparkles
              size={20}
              className="text-[var(--fmkal-glow-cyan)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('smartTools.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('smartTools.subtitle')}
            </p>
          </div>
        </div>
      </section>

      {/* 3 Glassy Tabs */}
      <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="sm">
        <div
          role="tablist"
          aria-label={t('smartTools.title')}
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ocr'}
            onClick={() => setActiveTab('ocr')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'ocr'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            <FileSearch size={14} aria-hidden="true" />
            {t('smartTools.ocrTab')}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'duplicates'}
            onClick={() => setActiveTab('duplicates')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'duplicates'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            <Copy size={14} aria-hidden="true" />
            {t('smartTools.duplicatesTab')}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'local-scan'}
            onClick={() => setActiveTab('local-scan')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'local-scan'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
            }`}
          >
            <HardDrive size={14} aria-hidden="true" />
            {t('smartTools.localScanTab')}
          </button>
        </div>
      </AmbientGlowCard>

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

      {activeTab === 'ocr' ? (
        /* TAB 1: OCR SMART SEARCH */
        <div className="flex flex-col gap-4">
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span
                  className={`px-2.5 py-1 rounded-full font-medium ${
                    ocrStatus?.tesseractAvailable
                      ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                      : 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]'
                  }`}
                >
                  {ocrStatus?.tesseractAvailable
                    ? t('smartTools.tesseractReady')
                    : t('smartTools.tesseractUnavailable')}
                </span>
                <span className="text-[var(--fmkal-text-secondary)]">
                  {t('smartTools.ocrIndexedCount')}:{' '}
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {ocrStatus?.indexedCount ?? 0}
                  </strong>
                </span>
                <span className="text-[var(--fmkal-text-secondary)]">
                  {t('smartTools.ocrPendingCount')}:{' '}
                  <strong className="text-[var(--fmkal-text-primary)]">
                    {ocrStatus?.pendingCount ?? 0}
                  </strong>
                </span>
              </div>

              <GlassButton
                variant="emerald"
                size="sm"
                loading={ocrIndexing}
                onClick={() => void handleRunOcrIndex()}
                leftIcon={<ScanLine size={14} />}
              >
                {ocrIndexing
                  ? t('smartTools.ocrIndexing')
                  : t('smartTools.ocrIndexNow')}
              </GlassButton>
            </div>

            <form
              onSubmit={(e) => void handleSearchOcr(e)}
              className="mt-4 flex flex-wrap items-center gap-2"
            >
              <div className="flex-1 min-w-[220px]">
                <GlassInput
                  size="sm"
                  value={ocrQuery}
                  onChange={(e) => setOcrQuery(e.target.value)}
                  placeholder={t('smartTools.ocrSearchPlaceholder')}
                  leftIcon={<Search size={14} />}
                  required
                />
              </div>
              <GlassButton
                type="submit"
                variant="primary"
                size="sm"
                loading={ocrSearching}
                leftIcon={<Search size={14} />}
              >
                {t('smartTools.ocrTab')}
              </GlassButton>
            </form>
          </AmbientGlowCard>

          {ocrResults.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {ocrResults.map((item) => (
                <AmbientGlowCard
                  key={item.fileId}
                  glow="blue"
                  glowIntensity="subtle"
                  padding="md"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                        {item.fileName}
                      </p>
                      <p className="mt-1 text-xs text-[var(--fmkal-text-muted)]">
                        {item.mimeType}
                      </p>
                    </div>
                    <GlassButton
                      variant="glass"
                      size="sm"
                      onClick={() => {
                        void fetchFileBlob(item.fileId, false)
                          .then(({ objectUrl }) => {
                            const a = document.createElement('a');
                            a.href = objectUrl;
                            a.download = item.fileName;
                            document.body.appendChild(a);
                            a.click();
                            document.body.removeChild(a);
                            window.setTimeout(
                              () => URL.revokeObjectURL(objectUrl),
                              1000,
                            );
                          })
                          .catch(() => undefined);
                      }}
                    >
                      {t('files.download')}
                    </GlassButton>
                  </div>
                  <p className="mt-2.5 text-xs text-[var(--fmkal-text-secondary)] rounded-xl p-2.5 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] whitespace-pre-wrap break-words">
                    {item.snippet}
                  </p>
                </AmbientGlowCard>
              ))}
            </div>
          ) : ocrHasSearched && !ocrSearching ? (
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="lg">
              <p className="py-8 text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('smartTools.ocrNoResults')}
              </p>
            </AmbientGlowCard>
          ) : null}
        </div>
      ) : activeTab === 'duplicates' ? (
        /* TAB 2: DUPLICATE FINDER */
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="grid grid-cols-2 gap-3 flex-1 min-w-[240px]">
              <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="sm">
                <p className="text-[11px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                  {t('smartTools.wastedSpace')}
                </p>
                <p className="mt-1 text-lg font-semibold text-[var(--fmkal-text-primary)]">
                  {formatBytes(duplicates?.totalWastedBytes ?? '0')}
                </p>
              </AmbientGlowCard>

              <AmbientGlowCard
                glow="purple"
                glowIntensity="subtle"
                padding="sm"
              >
                <p className="text-[11px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                  {t('smartTools.duplicateGroups')}
                </p>
                <p className="mt-1 text-lg font-semibold text-[var(--fmkal-text-primary)]">
                  {duplicates?.groups.length ?? 0}
                </p>
              </AmbientGlowCard>
            </div>

            <GlassButton
              variant="glass"
              size="sm"
              loading={loadingDuplicates}
              onClick={() => void loadDuplicates()}
              leftIcon={<RefreshCw size={14} />}
            >
              {t('smartTools.scanDuplicates')}
            </GlassButton>
          </div>

          {loadingDuplicates ? (
            <AmbientGlowCard glow="amber" padding="lg">
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-[var(--fmkal-text-secondary)]">
                <Loader2
                  size={18}
                  className="animate-spin"
                  aria-hidden="true"
                />
                <span>{t('common.loading')}</span>
              </div>
            </AmbientGlowCard>
          ) : !duplicates || duplicates.groups.length === 0 ? (
            <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <CheckCircle2
                  size={28}
                  className="text-[var(--fmkal-accent-emerald)]"
                  aria-hidden="true"
                />
                <p className="text-sm text-[var(--fmkal-text-secondary)]">
                  {t('smartTools.noDuplicates')}
                </p>
              </div>
            </AmbientGlowCard>
          ) : (
            <div className="flex flex-col gap-4">
              {duplicates.groups.map((group) => (
                <AmbientGlowCard
                  key={group.sha256Hash}
                  glow="amber"
                  glowIntensity="subtle"
                  padding="md"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--fmkal-surface-divider)] text-xs">
                    <span className="font-mono text-[var(--fmkal-text-muted)]">
                      SHA-256: {group.sha256Hash.slice(0, 16)}…
                    </span>
                    <span className="font-medium text-[var(--fmkal-glow-amber)]">
                      {formatBytes(group.sizeBytes)} × {group.files.length}
                    </span>
                  </div>

                  <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
                    {group.files.map((file) => (
                      <li
                        key={file.id}
                        className="py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[var(--fmkal-text-primary)] truncate">
                            {file.name}
                          </p>
                          <p className="text-[11px] text-[var(--fmkal-text-muted)] truncate">
                            {file.relativePath}
                          </p>
                        </div>

                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={deletingFileId === file.id}
                          onClick={() => void handleTrashDuplicate(file.id)}
                          leftIcon={<Trash2 size={13} />}
                        >
                          {t('smartTools.sendToTrash')}
                        </GlassButton>
                      </li>
                    ))}
                  </ul>
                </AmbientGlowCard>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* TAB 3: LOCAL DISK SCAN */
        <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="lg">
          {isDemo ? (
            <div className="flex flex-col items-center text-center gap-3 py-8">
              <Lock
                size={28}
                className="text-[var(--fmkal-accent-warning)]"
                aria-hidden="true"
              />
              <p className="text-sm font-medium text-[var(--fmkal-text-primary)]">
                {t('smartTools.demoLocalScanLocked')}
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              <div>
                <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                  {t('smartTools.localScanTitle')}
                </h2>
                <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                  {t('smartTools.localScanDesc')}
                </p>
              </div>

              <div>
                <GlassButton
                  variant="primary"
                  size="md"
                  loading={scanningLocal}
                  onClick={() => void handleStartLocalScan()}
                  leftIcon={<HardDrive size={15} />}
                >
                  {scanningLocal
                    ? t('smartTools.scanningLocal')
                    : t('smartTools.startLocalScan')}
                </GlassButton>
              </div>

              {localScanResult && (
                <div className="rounded-2xl p-4 bg-[var(--fmkal-accent-emerald-soft)] border border-[var(--fmkal-accent-emerald)] flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-[var(--fmkal-accent-emerald)]">
                    <CheckCircle2 size={16} aria-hidden="true" />
                    <span>{t('smartTools.localScanResult')}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-3 text-xs pt-1">
                    <div>
                      <span className="text-[var(--fmkal-text-muted)]">
                        {t('analytics.totalFolders')}:{' '}
                      </span>
                      <strong className="text-[var(--fmkal-text-primary)]">
                        {localScanResult.scannedFolders}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[var(--fmkal-text-muted)]">
                        {t('analytics.totalFiles')}:{' '}
                      </span>
                      <strong className="text-[var(--fmkal-text-primary)]">
                        {localScanResult.indexedFiles}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[var(--fmkal-text-muted)]">
                        {t('smartTools.skippedFiles')}:{' '}
                      </span>
                      <strong className="text-[var(--fmkal-text-primary)]">
                        {localScanResult.skippedFiles}
                      </strong>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </AmbientGlowCard>
      )}
    </div>
  );
}
