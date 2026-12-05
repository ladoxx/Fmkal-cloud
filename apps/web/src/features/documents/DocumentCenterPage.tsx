import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eraser,
  ExternalLink,
  FileCode,
  FileSpreadsheet,
  FileText,
  Loader2,
  PenTool,
  Play,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import type {
  DocumentItemDto,
  FolderItemDto,
  OfficeEditorConfigResponse,
  RunSmartRulesResponse,
  SmartFolderRuleDto,
  SmartRuleMatchField,
  SmartRuleMatchOperator,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
  useToast,
} from '../../design-system';
import type { CyberGlassModalState } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { DeviceMediaStrip } from '../devices/DeviceMediaStrip';
import { fetchFileBlob, listDirectory } from '../files/filesApi';
import {
  createSmartRule,
  deleteSmartRule,
  getOfficeEditorConfig,
  listDocuments,
  listSmartRules,
  runSmartRules,
  signPdfDocument,
  updateDocumentTags,
  updateSmartRule,
} from './documentsApi';
import type { DocumentFilterType } from './documentsApi';

type DocTab = 'documents' | 'rules';

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatBytes(sizeBytes: string): string {
  const value = Number(sizeBytes);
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

export function DocumentCenterPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<DocTab>('documents');
  const [filterType, setFilterType] = useState<DocumentFilterType>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');

  // Data state
  const [documents, setDocuments] = useState<readonly DocumentItemDto[]>([]);
  const [rules, setRules] = useState<readonly SmartFolderRuleDto[]>([]);
  const [folders, setFolders] = useState<readonly FolderItemDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Edit Tags Modal
  const [tagTarget, setTagTarget] = useState<DocumentItemDto | null>(null);
  const [tagInput, setTagInput] = useState<string>('');
  const [savingTags, setSavingTags] = useState<boolean>(false);
  const [tagError, setTagError] = useState<string | null>(null);

  // PDF Sign Modal
  const [signTarget, setSignTarget] = useState<DocumentItemDto | null>(null);
  const [pdfBlobUrl, setPdfBlobUrl] = useState<string | null>(null);
  const [pdfLoading, setPdfLoading] = useState<boolean>(false);
  const [signerName, setSignerName] = useState<string>('');
  const [pageNumber, setPageNumber] = useState<string>('1');
  const [xPercent, setXPercent] = useState<number>(62);
  const [yPercent, setYPercent] = useState<number>(82);
  const [widthPercent, setWidthPercent] = useState<number>(28);
  const [signing, setSigning] = useState<boolean>(false);
  const [signError, setSignError] = useState<string | null>(null);
  const [signSuccess, setSignSuccess] = useState<string | null>(null);
  const [hasDrawn, setHasDrawn] = useState<boolean>(false);
  const pdfUrlRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef<boolean>(false);

  // Office Editor Modal
  const [officeTarget, setOfficeTarget] = useState<DocumentItemDto | null>(
    null,
  );
  const [officeConfig, setOfficeConfig] =
    useState<OfficeEditorConfigResponse | null>(null);
  const [officeLoading, setOfficeLoading] = useState<boolean>(false);
  const [officeError, setOfficeError] = useState<string | null>(null);

  // Smart Rules Form & Run Result
  const [ruleName, setRuleName] = useState<string>('');
  const [matchField, setMatchField] = useState<SmartRuleMatchField>('name');
  const [matchOperator, setMatchOperator] =
    useState<SmartRuleMatchOperator>('contains');
  const [matchValue, setMatchValue] = useState<string>('');
  const [ruleTagsInput, setRuleTagsInput] = useState<string>('');
  const [targetFolderId, setTargetFolderId] = useState<string>('');
  const [creatingRule, setCreatingRule] = useState<boolean>(false);
  const [runningRules, setRunningRules] = useState<boolean>(false);
  const [runResult, setRunResult] = useState<RunSmartRulesResponse | null>(
    null,
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 240);
    return () => {
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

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

  const loadData = useCallback(async (): Promise<void> => {
    setLoading(true);
    setBannerError(null);
    try {
      const [docsData, rulesData, dirData] = await Promise.all([
        listDocuments({
          search: debouncedSearch || undefined,
          type: filterType,
        }),
        listSmartRules(),
        listDirectory({}),
      ]);
      setDocuments(docsData);
      setRules(rulesData);
      setFolders(dirData.folders);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, filterType, resolveError]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Cleanup PDF Blob URL on unmount
  useEffect(() => {
    return () => {
      if (pdfUrlRef.current) {
        URL.revokeObjectURL(pdfUrlRef.current);
        pdfUrlRef.current = null;
      }
    };
  }, []);

  const handleDownloadFile = async (doc: DocumentItemDto): Promise<void> => {
    setBusyId(doc.fileId);
    try {
      const { objectUrl } = await fetchFileBlob(doc.fileId, false);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = doc.name;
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
      setBusyId(null);
    }
  };

  // --- Tags Modal ---
  const openTagsModal = (doc: DocumentItemDto): void => {
    setTagError(null);
    setTagTarget(doc);
    setTagInput(doc.tags.join(', '));
  };

  const handleSaveTags = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!tagTarget) {
      return;
    }
    const parsedTags = tagInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setSavingTags(true);
    setTagError(null);
    try {
      await updateDocumentTags(tagTarget.fileId, parsedTags);
      setTagTarget(null);
      await loadData();
    } catch (error: unknown) {
      setTagError(resolveError(error));
    } finally {
      setSavingTags(false);
    }
  };

  // --- PDF Sign Modal & HTML5 Canvas Pad ---
  const closeSignModal = useCallback((): void => {
    if (pdfUrlRef.current) {
      URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = null;
    }
    setPdfBlobUrl(null);
    setSignTarget(null);
    setSignError(null);
    setSignSuccess(null);
    setHasDrawn(false);
  }, []);

  const openSignModal = async (doc: DocumentItemDto): Promise<void> => {
    if (pdfUrlRef.current) {
      URL.revokeObjectURL(pdfUrlRef.current);
      pdfUrlRef.current = null;
    }
    setSignTarget(doc);
    setSignerName(user?.displayName ?? '');
    setPageNumber('1');
    setSignError(null);
    setSignSuccess(null);
    setHasDrawn(false);
    setPdfBlobUrl(null);
    setPdfLoading(true);

    try {
      const { objectUrl } = await fetchFileBlob(doc.fileId, true);
      pdfUrlRef.current = objectUrl;
      setPdfBlobUrl(objectUrl);
    } catch (error: unknown) {
      setSignError(resolveError(error));
    } finally {
      setPdfLoading(false);
    }
  };

  const clearCanvas = (): void => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    setHasDrawn(false);
  };

  const getCanvasPoint = (
    event: PointerEvent<HTMLCanvasElement>,
  ): { readonly x: number; readonly y: number } => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return { x: 0, y: 0 };
    }
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  };

  const handleCanvasPointerDown = (
    event: PointerEvent<HTMLCanvasElement>,
  ): void => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) {
      return;
    }
    canvas.setPointerCapture(event.pointerId);
    const { x, y } = getCanvasPoint(event);
    // Paper-contrast dark ink specifically for embedding onto white PDF pages
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    isDrawingRef.current = true;
    setHasDrawn(true);
  };

  const handleCanvasPointerMove = (
    event: PointerEvent<HTMLCanvasElement>,
  ): void => {
    if (!isDrawingRef.current) {
      return;
    }
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) {
      return;
    }
    const { x, y } = getCanvasPoint(event);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handleCanvasPointerUp = (): void => {
    isDrawingRef.current = false;
  };

  const handleApplyPdfSignature = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!signTarget || !canvasRef.current || !hasDrawn) {
      return;
    }

    const signatureDataUrl = canvasRef.current.toDataURL('image/png');
    setSigning(true);
    setSignError(null);
    setSignSuccess(null);
    try {
      await signPdfDocument(signTarget.fileId, {
        signatureDataUrl,
        pageNumber: Math.max(1, Number(pageNumber) || 1),
        xPercent,
        yPercent,
        widthPercent,
        signerName: signerName.trim() || undefined,
      });
      setSignSuccess(t('documents.signedSuccess'));
      showToast('success', t('documents.signedSuccess'));
      // Refresh preview blob to show newly signed PDF
      const { objectUrl } = await fetchFileBlob(signTarget.fileId, true);
      if (pdfUrlRef.current) {
        URL.revokeObjectURL(pdfUrlRef.current);
      }
      pdfUrlRef.current = objectUrl;
      setPdfBlobUrl(objectUrl);
      await loadData();
    } catch (error: unknown) {
      setSignError(resolveError(error));
    } finally {
      setSigning(false);
    }
  };

  // --- Office Editor Modal ---
  const openOfficeModal = async (doc: DocumentItemDto): Promise<void> => {
    setOfficeTarget(doc);
    setOfficeConfig(null);
    setOfficeError(null);
    setOfficeLoading(true);
    try {
      const cfg = await getOfficeEditorConfig(doc.fileId);
      setOfficeConfig(cfg);
    } catch (error: unknown) {
      setOfficeError(resolveError(error));
    } finally {
      setOfficeLoading(false);
    }
  };

  // --- Smart Rules Handlers ---
  const handleCreateRule = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!ruleName.trim() || !matchValue.trim()) {
      return;
    }
    const addTags = ruleTagsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setCreatingRule(true);
    setBannerError(null);
    try {
      await createSmartRule({
        name: ruleName.trim(),
        matchField,
        matchOperator,
        matchValue: matchValue.trim(),
        addTags,
        targetFolderId: targetFolderId || null,
        isActive: true,
      });
      setRuleName('');
      setMatchValue('');
      setRuleTagsInput('');
      setTargetFolderId('');
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setCreatingRule(false);
    }
  };

  const handleToggleRuleActive = async (
    rule: SmartFolderRuleDto,
  ): Promise<void> => {
    setBusyId(rule.id);
    setBannerError(null);
    try {
      await updateSmartRule(rule.id, { isActive: !rule.isActive });
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRule = async (ruleId: string): Promise<void> => {
    setBusyId(ruleId);
    setBannerError(null);
    try {
      await deleteSmartRule(ruleId);
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunRulesNow = async (): Promise<void> => {
    setRunningRules(true);
    setRunResult(null);
    setBannerError(null);
    try {
      const res = await runSmartRules();
      setRunResult(res);
      await loadData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setRunningRules(false);
    }
  };

  const signModalState: CyberGlassModalState = signError
    ? 'error'
    : signSuccess
      ? 'verified'
      : signing
        ? 'verifying'
        : 'default';

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <FileText
              size={20}
              className="text-[var(--fmkal-glow-teal)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('documents.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('documents.subtitle')}
            </p>
          </div>
        </div>

        {activeTab === 'rules' && (
          <GlassButton
            variant="emerald"
            size="sm"
            loading={runningRules}
            onClick={() => void handleRunRulesNow()}
            leftIcon={<Play size={14} />}
          >
            {runningRules
              ? t('documents.runningRules')
              : t('documents.runRulesNow')}
          </GlassButton>
        )}
      </section>

      <DeviceMediaStrip kind="documents" />

      {/* Tabs & Filters */}
      <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label={t('documents.title')}
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'documents'}
              onClick={() => setActiveTab('documents')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'documents'
                  ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                  : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
              }`}
            >
              {t('documents.documentsTab')} ({documents.length})
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'rules'}
              onClick={() => setActiveTab('rules')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'rules'
                  ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                  : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
              }`}
            >
              <Sparkles size={13} aria-hidden="true" />
              {t('documents.rulesTab')} ({rules.length})
            </button>
          </div>

          {activeTab === 'documents' && (
            <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[240px]">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'all', label: t('documents.filterAll') },
                    { id: 'pdf', label: t('documents.filterPdf') },
                    { id: 'office', label: t('documents.filterOffice') },
                    { id: 'text', label: t('documents.filterText') },
                  ] as const
                ).map((ft) => (
                  <button
                    key={ft.id}
                    type="button"
                    onClick={() => setFilterType(ft.id)}
                    className={`px-2.5 py-1 rounded-full text-xs border transition-colors cursor-pointer ${
                      filterType === ft.id
                        ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-accent-electric)]'
                        : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]'
                    }`}
                  >
                    {ft.label}
                  </button>
                ))}
              </div>

              <div className="w-full sm:w-64">
                <GlassInput
                  size="sm"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('documents.searchPlaceholder')}
                  leftIcon={<Search size={14} />}
                  aria-label={t('documents.searchPlaceholder')}
                />
              </div>
            </div>
          )}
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

      {/* Main Content */}
      {loading ? (
        <AmbientGlowCard glow="teal" padding="lg">
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : activeTab === 'documents' ? (
        documents.length === 0 ? (
          <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="lg">
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <FileText
                size={30}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="max-w-md text-sm text-[var(--fmkal-text-secondary)]">
                {t('documents.emptyDocuments')}
              </p>
            </div>
          </AmbientGlowCard>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {documents.map((doc) => (
              <AmbientGlowCard
                key={doc.fileId}
                glow={
                  doc.canSignPdf
                    ? 'magenta'
                    : doc.canOpenOffice
                      ? 'blue'
                      : 'teal'
                }
                glowIntensity="subtle"
                padding="md"
              >
                <div className="flex flex-col gap-3 h-full justify-between">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] shrink-0">
                        {doc.canSignPdf ? (
                          <FileText
                            size={18}
                            className="text-[var(--fmkal-glow-magenta)]"
                            aria-hidden="true"
                          />
                        ) : doc.canOpenOffice ? (
                          <FileSpreadsheet
                            size={18}
                            className="text-[var(--fmkal-glow-blue)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileCode
                            size={18}
                            className="text-[var(--fmkal-glow-teal)]"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                          {doc.name}
                        </p>
                        <p className="text-xs text-[var(--fmkal-text-muted)]">
                          {doc.extension.toUpperCase()} ·{' '}
                          {formatBytes(doc.sizeBytes)}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Tags */}
                  {doc.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {doc.tags.map((tg) => (
                        <span
                          key={tg}
                          className="px-2 py-0.5 rounded-full text-[11px] bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]"
                        >
                          #{tg}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex flex-wrap items-center justify-end gap-1.5 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                    {doc.canSignPdf && (
                      <GlassButton
                        variant="primary"
                        size="sm"
                        onClick={() => void openSignModal(doc)}
                        leftIcon={<PenTool size={13} />}
                      >
                        {t('documents.signPdf')}
                      </GlassButton>
                    )}

                    {doc.canOpenOffice && (
                      <GlassButton
                        variant="emerald"
                        size="sm"
                        onClick={() => void openOfficeModal(doc)}
                        leftIcon={<ExternalLink size={13} />}
                      >
                        {t('documents.openOffice')}
                      </GlassButton>
                    )}

                    <GlassButton
                      variant="glass"
                      size="sm"
                      onClick={() => openTagsModal(doc)}
                      leftIcon={<Tag size={13} />}
                    >
                      {t('documents.editTags')}
                    </GlassButton>

                    <GlassButton
                      variant="ghost"
                      size="sm"
                      loading={busyId === doc.fileId}
                      onClick={() => void handleDownloadFile(doc)}
                      leftIcon={<Download size={13} />}
                    >
                      {t('files.download')}
                    </GlassButton>
                  </div>
                </div>
              </AmbientGlowCard>
            ))}
          </div>
        )
      ) : (
        /* SMART FOLDER RULES TAB */
        <div className="flex flex-col gap-5">
          {runResult && (
            <div className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-emerald)] bg-[var(--fmkal-accent-emerald-soft)] text-xs text-[var(--fmkal-text-primary)]">
              <CheckCircle2
                size={16}
                className="text-[var(--fmkal-accent-emerald)] shrink-0"
                aria-hidden="true"
              />
              <span>
                {t('documents.rulesRunResult')} ({runResult.matchedFiles} /{' '}
                {runResult.taggedFiles} / {runResult.movedFiles})
              </span>
            </div>
          )}

          {/* Create Rule Form */}
          <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-4">
              {t('documents.createRule')}
            </h2>
            <form
              onSubmit={(e) => void handleCreateRule(e)}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
            >
              <GlassInput
                size="sm"
                label={t('documents.ruleName')}
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                required
              />

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('documents.matchField')}
                </label>
                <select
                  value={matchField}
                  onChange={(e) =>
                    setMatchField(e.target.value as SmartRuleMatchField)
                  }
                  className="rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                >
                  <option value="name">{t('documents.fieldName')}</option>
                  <option value="extension">
                    {t('documents.fieldExtension')}
                  </option>
                  <option value="mimeType">
                    {t('documents.fieldMimeType')}
                  </option>
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('documents.matchOperator')}
                </label>
                <select
                  value={matchOperator}
                  onChange={(e) =>
                    setMatchOperator(e.target.value as SmartRuleMatchOperator)
                  }
                  className="rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                >
                  <option value="contains">{t('documents.opContains')}</option>
                  <option value="startsWith">
                    {t('documents.opStartsWith')}
                  </option>
                  <option value="endsWith">{t('documents.opEndsWith')}</option>
                  <option value="equals">{t('documents.opEquals')}</option>
                </select>
              </div>

              <GlassInput
                size="sm"
                label={t('documents.matchValue')}
                value={matchValue}
                onChange={(e) => setMatchValue(e.target.value)}
                required
              />

              <GlassInput
                size="sm"
                label={t('documents.addTagsLabel')}
                placeholder={t('documents.tagsPlaceholder')}
                value={ruleTagsInput}
                onChange={(e) => setRuleTagsInput(e.target.value)}
              />

              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('documents.targetFolderLabel')}
                </label>
                <select
                  value={targetFolderId}
                  onChange={(e) => setTargetFolderId(e.target.value)}
                  className="rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                >
                  <option value="">{t('documents.noTargetFolder')}</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-1">
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={creatingRule}
                  leftIcon={<Plus size={14} />}
                >
                  {t('documents.createRule')}
                </GlassButton>
              </div>
            </form>
          </AmbientGlowCard>

          {/* Rules List */}
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            {rules.length === 0 ? (
              <p className="py-8 text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('documents.noRules')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
                {rules.map((rule) => (
                  <li
                    key={rule.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                          {rule.name}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            rule.isActive
                              ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                              : 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]'
                          }`}
                        >
                          {rule.isActive
                            ? t('documents.ruleActive')
                            : t('documents.rulePaused')}
                        </span>
                      </div>
                      <p className="mt-1 text-xs font-mono text-[var(--fmkal-text-secondary)]">
                        {rule.matchField} {rule.matchOperator} &quot;
                        {rule.matchValue}&quot;
                        {rule.targetFolderName
                          ? ` → ${rule.targetFolderName}`
                          : ''}
                      </p>
                      {rule.addTags.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {rule.addTags.map((tg) => (
                            <span
                              key={tg}
                              className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]"
                            >
                              #{tg}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <GlassButton
                        variant="glass"
                        size="sm"
                        loading={busyId === rule.id}
                        onClick={() => void handleToggleRuleActive(rule)}
                      >
                        {rule.isActive
                          ? t('common.disable')
                          : t('common.enable')}
                      </GlassButton>

                      <GlassButton
                        variant="danger"
                        size="sm"
                        loading={busyId === rule.id}
                        onClick={() => void handleDeleteRule(rule.id)}
                        leftIcon={<Trash2 size={13} />}
                      >
                        {t('common.revoke')}
                      </GlassButton>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </AmbientGlowCard>
        </div>
      )}

      {/* Edit Tags Modal */}
      <CyberGlassModal
        open={tagTarget !== null}
        onClose={() => setTagTarget(null)}
        closeAriaLabel={t('common.close')}
        state={tagError ? 'error' : savingTags ? 'verifying' : 'default'}
        maxWidth="sm"
        headerIcon={<Tag size={18} />}
        title={t('documents.editTags')}
        subtitle={tagTarget?.name}
      >
        <form
          onSubmit={(e) => void handleSaveTags(e)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            placeholder={t('documents.tagsPlaceholder')}
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            errorText={tagError ?? undefined}
            autoFocus
          />
          <div className="flex items-center justify-end gap-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setTagTarget(null)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={savingTags}
            >
              {t('common.save')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* PDF Preview & Canvas Signing Modal */}
      <CyberGlassModal
        open={signTarget !== null}
        onClose={closeSignModal}
        closeAriaLabel={t('common.close')}
        state={signModalState}
        maxWidth="lg"
        headerIcon={<PenTool size={18} />}
        title={t('documents.pdfSignTitle')}
        subtitle={signTarget?.name}
      >
        {signTarget && (
          <div className="flex flex-col gap-4 max-h-[72vh] overflow-y-auto pr-1">
            {signSuccess && (
              <div className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>{signSuccess}</span>
              </div>
            )}

            {signError && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]"
              >
                <AlertTriangle size={14} aria-hidden="true" />
                <span>{signError}</span>
              </div>
            )}

            {/* PDF Live Preview */}
            <div className="w-full h-64 rounded-2xl overflow-hidden border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] flex items-center justify-center">
              {pdfLoading ? (
                <Loader2
                  size={22}
                  className="animate-spin text-[var(--fmkal-accent-electric)]"
                  aria-hidden="true"
                />
              ) : pdfBlobUrl ? (
                <iframe
                  src={pdfBlobUrl}
                  title={signTarget.name}
                  className="w-full h-full"
                />
              ) : null}
            </div>

            {/* Interactive HTML5 Canvas Signature Pad */}
            <form
              onSubmit={(e) => void handleApplyPdfSignature(e)}
              className="flex flex-col gap-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-[var(--fmkal-text-secondary)]">
                  {t('documents.drawSignatureHint')}
                </span>
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={clearCanvas}
                  leftIcon={<Eraser size={13} />}
                >
                  {t('documents.clearSignature')}
                </GlassButton>
              </div>

              <div
                data-theme="light-glass"
                className="rounded-2xl overflow-hidden border border-dashed border-[var(--fmkal-border-strong)] bg-[var(--fmkal-bg-canvas)]"
              >
                <canvas
                  ref={canvasRef}
                  width={520}
                  height={150}
                  onPointerDown={handleCanvasPointerDown}
                  onPointerMove={handleCanvasPointerMove}
                  onPointerUp={handleCanvasPointerUp}
                  onPointerLeave={handleCanvasPointerUp}
                  className="w-full h-36 block touch-none cursor-crosshair"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <GlassInput
                  size="sm"
                  label={t('documents.signerNameLabel')}
                  value={signerName}
                  onChange={(e) => setSignerName(e.target.value)}
                />
                <GlassInput
                  size="sm"
                  type="number"
                  min={1}
                  label={t('documents.pageNumberLabel')}
                  value={pageNumber}
                  onChange={(e) => setPageNumber(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-3 gap-3 text-xs text-[var(--fmkal-text-muted)]">
                <label className="flex flex-col gap-1">
                  <span>X: {xPercent}%</span>
                  <input
                    type="range"
                    min={5}
                    max={90}
                    value={xPercent}
                    onChange={(e) => setXPercent(Number(e.target.value))}
                    className="accent-[var(--fmkal-accent-electric)]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span>Y: {yPercent}%</span>
                  <input
                    type="range"
                    min={5}
                    max={92}
                    value={yPercent}
                    onChange={(e) => setYPercent(Number(e.target.value))}
                    className="accent-[var(--fmkal-accent-electric)]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span>W: {widthPercent}%</span>
                  <input
                    type="range"
                    min={12}
                    max={60}
                    value={widthPercent}
                    onChange={(e) => setWidthPercent(Number(e.target.value))}
                    className="accent-[var(--fmkal-accent-electric)]"
                  />
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <GlassButton
                  variant="ghost"
                  size="sm"
                  onClick={closeSignModal}
                >
                  {t('common.close')}
                </GlassButton>
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!hasDrawn}
                  loading={signing}
                  leftIcon={<PenTool size={14} />}
                >
                  {signing
                    ? t('documents.signing')
                    : t('documents.applySignature')}
                </GlassButton>
              </div>
            </form>
          </div>
        )}
      </CyberGlassModal>

      {/* OnlyOffice Editor Modal */}
      <CyberGlassModal
        open={officeTarget !== null}
        onClose={() => setOfficeTarget(null)}
        closeAriaLabel={t('common.close')}
        state={officeError ? 'error' : 'default'}
        maxWidth="md"
        headerIcon={<FileSpreadsheet size={18} />}
        title={t('documents.officeEditorTitle')}
        subtitle={officeTarget?.name}
      >
        {officeTarget && (
          <div className="flex flex-col gap-4">
            {officeLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--fmkal-text-secondary)]">
                <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : officeError ? (
              <p className="text-xs text-[var(--fmkal-accent-danger)]">
                {officeError}
              </p>
            ) : officeConfig?.enabled &&
              isSafeHttpUrl(officeConfig.documentServerUrl) ? (
              <div className="flex flex-col gap-3">
                <p className="text-xs text-[var(--fmkal-text-secondary)]">
                  {t('documents.officeOpenHint')}
                </p>
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-xs font-mono text-[var(--fmkal-text-muted)] space-y-1">
                  <p>{officeConfig.fileType.toUpperCase()}</p>
                  <p className="truncate">{officeConfig.documentKey}</p>
                </div>
                <div className="flex items-center justify-end gap-2">
                  <GlassButton
                    variant="glass"
                    size="sm"
                    onClick={() => void handleDownloadFile(officeTarget)}
                    leftIcon={<Download size={13} />}
                  >
                    {t('files.download')}
                  </GlassButton>
                  <a
                    href={officeConfig.documentServerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="fmkal-btn fmkal-btn--emerald fmkal-btn--sm inline-flex items-center gap-1.5"
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    <span>{t('documents.openOffice')}</span>
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-xs text-[var(--fmkal-text-secondary)]">
                  {t('documents.officeNotEnabled')}
                </p>
                <div className="flex items-center justify-end gap-2">
                  <GlassButton
                    variant="ghost"
                    size="sm"
                    onClick={() => setOfficeTarget(null)}
                  >
                    {t('common.close')}
                  </GlassButton>
                  <GlassButton
                    variant="primary"
                    size="sm"
                    onClick={() => void handleDownloadFile(officeTarget)}
                    leftIcon={<Download size={13} />}
                  >
                    {t('files.download')}
                  </GlassButton>
                </div>
              </div>
            )}
          </div>
        )}
      </CyberGlassModal>
    </div>
  );
}
