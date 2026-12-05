import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  Globe,
  Loader2,
  Search,
  Upload,
  X,
} from 'lucide-react';
import type { EbookCategory, EbookItemDto } from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassCardSkeletonGrid,
  GlassInput,
} from '../../design-system';
import { useToast } from '../../components/ui/ToastProvider';
import { isApiError } from '../../lib/apiClient';
import { uploadFiles } from '../files/filesApi';
import { DeviceMediaStrip } from '../devices/DeviceMediaStrip';
import {
  fetchEbookBlobUrl,
  listEbooks,
  saveEbookProgress,
  updateEbookCategory,
} from './ebooksApi';
import { OpenLibraryPanel } from './OpenLibraryPanel';
import { EpubReaderView } from './EpubReaderView';

type ReaderTheme = 'dark' | 'sepia' | 'light';
type EbooksTab = 'library' | 'open-library';

const CATEGORY_TABS: readonly {
  readonly id: EbookCategory | 'all';
  readonly labelKey:
    | 'ebooks.catAll'
    | 'ebooks.catEbook'
    | 'ebooks.catManga'
    | 'ebooks.catWebtoon'
    | 'ebooks.catComic'
    | 'ebooks.catArticle';
}[] = [
  { id: 'all', labelKey: 'ebooks.catAll' },
  { id: 'ebook', labelKey: 'ebooks.catEbook' },
  { id: 'manga', labelKey: 'ebooks.catManga' },
  { id: 'webtoon', labelKey: 'ebooks.catWebtoon' },
  { id: 'comic', labelKey: 'ebooks.catComic' },
  { id: 'article', labelKey: 'ebooks.catArticle' },
];

const LIBRARY_LANGUAGES = [
  { value: 'all', labelKey: 'ebooks.langAll' },
  { value: 'tr', labelKey: 'ebooks.langTr' },
  { value: 'en', labelKey: 'ebooks.langEn' },
  { value: 'ko', labelKey: 'ebooks.langKo' },
  { value: 'ja', labelKey: 'ebooks.langJa' },
  { value: 'fr', labelKey: 'ebooks.langFr' },
  { value: 'de', labelKey: 'ebooks.langDe' },
  { value: 'es', labelKey: 'ebooks.langEs' },
] as const;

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

export function EbooksPage() {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();

  const [activeTab, setActiveTab] = useState<EbooksTab>('library');
  const [selectedCategory, setSelectedCategory] = useState<
    EbookCategory | 'all'
  >('all');
  const [selectedLanguage, setSelectedLanguage] = useState<string>('all');
  const [books, setBooks] = useState<readonly EbookItemDto[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [uploading, setUploading] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reader modal state
  const [activeBook, setActiveBook] = useState<EbookItemDto | null>(null);
  const [bookBlob, setBookBlob] = useState<Blob | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [readerLoading, setReaderLoading] = useState<boolean>(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [readerTheme, setReaderTheme] = useState<ReaderTheme>('dark');
  const [savingProgress, setSavingProgress] = useState<boolean>(false);
  const blobUrlRef = useRef<string | null>(null);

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

  const loadBooks = useCallback(async (): Promise<void> => {
    setLoading(true);
    setBannerError(null);
    try {
      const data = await listEbooks({
        search: debouncedSearch || undefined,
        category: selectedCategory,
        language: selectedLanguage,
      });
      setBooks(data);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, resolveError, selectedCategory, selectedLanguage]);

  const handleUploadBook = async (
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }
    setUploading(true);
    setBannerError(null);
    try {
      const [uploaded] = await uploadFiles([file]);
      const targetCategory: EbookCategory =
        selectedCategory === 'all' ? 'ebook' : selectedCategory;
      if (uploaded) {
        await updateEbookCategory(uploaded.id, {
          category: targetCategory,
          language: selectedLanguage === 'all' ? i18n.language : selectedLanguage,
        }).catch(() => undefined);
      }
      showToast('success', t('ebooks.uploadSuccess'));
      await loadBooks();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setUploading(false);
    }
  };

  const handleChangeCategory = async (
    book: EbookItemDto,
    nextCategory: EbookCategory,
  ): Promise<void> => {
    try {
      const updated = await updateEbookCategory(book.fileId, {
        category: nextCategory,
        language: book.language,
      });
      setBooks((prev) =>
        prev.map((item) => (item.fileId === updated.fileId ? updated : item)),
      );
      showToast('success', t('ebooks.categoryUpdated'));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    }
  };

  useEffect(() => {
    void loadBooks();
  }, [loadBooks]);

  // Cleanup blobUrl on unmount
  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  const openReader = async (book: EbookItemDto): Promise<void> => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setActiveBook(book);
    setCurrentPage(Math.max(1, book.currentPage || 1));
    setTotalPages(Math.max(1, book.totalPages || 1));
    setBookBlob(null);
    setBlobUrl(null);
    setReaderError(null);
    setReaderLoading(true);

    try {
      const result = await fetchEbookBlobUrl(book.fileId);
      blobUrlRef.current = result.blobUrl;
      setBookBlob(result.blob);
      setBlobUrl(result.blobUrl);
    } catch (error: unknown) {
      setReaderError(resolveError(error));
    } finally {
      setReaderLoading(false);
    }
  };

  const closeReader = useCallback((): void => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setBookBlob(null);
    setBlobUrl(null);
    setActiveBook(null);
    setReaderError(null);
    void loadBooks();
  }, [loadBooks]);

  useEffect(() => {
    if (!activeBook) {
      return;
    }
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        closeReader();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activeBook, closeReader]);

  const persistPage = async (
    nextPage: number,
    nextTotal: number,
  ): Promise<void> => {
    if (!activeBook) {
      return;
    }
    const safeTotal = Math.max(1, nextTotal);
    const safePage = Math.max(1, Math.min(nextPage, safeTotal));
    setCurrentPage(safePage);
    setTotalPages(safeTotal);
    setSavingProgress(true);
    try {
      const percentComplete = Math.min(
        100,
        Math.round((safePage / safeTotal) * 100),
      );
      const updated = await saveEbookProgress(activeBook.fileId, {
        currentPage: safePage,
        totalPages: safeTotal,
        percentComplete,
      });
      setActiveBook(updated);
    } catch (error: unknown) {
      setReaderError(resolveError(error));
    } finally {
      setSavingProgress(false);
    }
  };

  const handleDownloadActiveBook = (): void => {
    if (!activeBook || !blobUrl) {
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = activeBook.name;
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  };

  const readerThemeAttr =
    readerTheme === 'light' ? 'light-glass' : 'dark-glass';
  const readerFilterClass =
    readerTheme === 'sepia' ? 'sepia-[.35] contrast-95' : '';

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <BookOpen
              size={20}
              className="text-[var(--fmkal-glow-teal)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('ebooks.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('ebooks.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".epub,.pdf,application/epub+zip,application/pdf"
            className="hidden"
            onChange={(e) => void handleUploadBook(e)}
          />
          <GlassButton
            variant="primary"
            size="sm"
            loading={uploading}
            leftIcon={<Upload size={14} />}
            onClick={() => fileInputRef.current?.click()}
          >
            {t('ebooks.uploadBook')}
          </GlassButton>

          {activeTab === 'library' && (
            <div className="w-full sm:w-64">
              <GlassInput
                size="sm"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('ebooks.searchPlaceholder')}
                leftIcon={<Search size={14} />}
                aria-label={t('ebooks.searchPlaceholder')}
              />
            </div>
          )}
        </div>
      </section>

      {/* Connected Devices Media Strip (v2) */}
      <DeviceMediaStrip kind="ebooks" />

      {/* Main Mode Tabs: My Library vs Free Open Library */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--fmkal-surface-divider)] pb-3">
        <div role="tablist" className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'library'}
            onClick={() => setActiveTab('library')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'library'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <BookOpen size={13} />
            {t('ebooks.myLibraryTab')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'open-library'}
            onClick={() => setActiveTab('open-library')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'open-library'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <Globe size={13} />
            {t('ebooks.openLibraryTab')}
          </button>
        </div>

        {activeTab === 'library' && (
          <select
            value={selectedLanguage}
            onChange={(e) => setSelectedLanguage(e.target.value)}
            aria-label={t('ebooks.filterLanguage')}
            className="rounded-xl px-2.5 py-1.5 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
          >
            {LIBRARY_LANGUAGES.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Category Filter Pills (My Library) */}
      {activeTab === 'library' && (
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_TABS.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.id)}
              className={`px-3 py-1 rounded-full text-xs border transition-colors cursor-pointer ${
                selectedCategory === cat.id
                  ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-accent-electric)]'
                  : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
              }`}
            >
              {t(cat.labelKey)}
            </button>
          ))}
        </div>
      )}

      {/* Error */}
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

      {/* Library Grid or Open Library Discover */}
      {activeTab === 'open-library' ? (
        <OpenLibraryPanel
          onBookImported={(imported) => {
            setActiveTab('library');
            setSelectedCategory('all');
            setSelectedLanguage('all');
            void loadBooks();
            void openReader(imported);
          }}
        />
      ) : loading ? (
        <GlassCardSkeletonGrid
          count={8}
          columnsClass="grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          cardHeightClass="h-56"
        />
      ) : books.length === 0 ? (
        <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="lg">
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <BookOpen
              size={30}
              className="text-[var(--fmkal-text-muted)]"
              aria-hidden="true"
            />
            <p className="max-w-md text-sm text-[var(--fmkal-text-secondary)]">
              {t('ebooks.emptyLibrary')}
            </p>
          </div>
        </AmbientGlowCard>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {books.map((book) => (
            <AmbientGlowCard
              key={book.fileId}
              glow="silver"
              glowIntensity="subtle"
              interactive
              padding="none"
              onClick={() => void openReader(book)}
            >
              <div className="flex flex-col h-full justify-between">
                {/* Editorial cover banner */}
                <div
                  className="relative flex items-center justify-between px-4 py-4 border-b border-[var(--fmkal-surface-divider)]"
                  style={{
                    background:
                      book.format === 'epub'
                        ? 'linear-gradient(135deg, var(--fmkal-glow-emerald-soft) 0%, transparent 75%)'
                        : 'linear-gradient(135deg, var(--fmkal-glow-teal-soft) 0%, transparent 75%)',
                  }}
                >
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
                    <BookOpen
                      size={18}
                      className="text-[var(--fmkal-accent-electric)]"
                      aria-hidden="true"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    {book.language && (
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold uppercase bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]">
                        {book.language}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-semibold uppercase bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                      {book.format}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-3 p-4 flex-1 justify-between">
                  <div>
                    <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] line-clamp-2">
                      {book.name}
                    </p>
                    <p className="mt-1 text-xs text-[var(--fmkal-text-muted)] tabular-nums">
                      {formatBytes(book.sizeBytes)} · {t('ebooks.pageOf')}{' '}
                      {book.currentPage}
                      {book.totalPages > 0 ? ` / ${book.totalPages}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-col gap-2">
                    <select
                      value={book.category}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        e.stopPropagation();
                        void handleChangeCategory(
                          book,
                          e.target.value as EbookCategory,
                        );
                      }}
                      aria-label={t('ebooks.categoryLabel')}
                      className="w-full rounded-lg px-2.5 py-1 text-[11px] bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)]"
                    >
                      {CATEGORY_TABS.filter((c) => c.id !== 'all').map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {t(cat.labelKey)}
                        </option>
                      ))}
                    </select>
                    <div className="w-full h-1.5 rounded-full bg-[var(--fmkal-surface-input)] overflow-hidden">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(0, book.percentComplete))}%`,
                          backgroundColor: 'var(--fmkal-accent-electric)',
                        }}
                      />
                    </div>
                    <GlassButton
                      variant="glass"
                      size="sm"
                      fullWidth
                      onClick={(e) => {
                        e.stopPropagation();
                        void openReader(book);
                      }}
                      leftIcon={<BookOpen size={13} />}
                    >
                      {book.currentPage > 1
                        ? t('ebooks.continueReading')
                        : t('ebooks.openReader')}
                    </GlassButton>
                  </div>
                </div>
              </div>
            </AmbientGlowCard>
          ))}
        </div>
      )}

      {/* Fullscreen Reader Modal (portaled to body so ancestor transforms never clip it) */}
      {activeBook &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={activeBook.name}
            data-theme={readerThemeAttr}
            className={`fixed inset-0 z-[100] w-screen h-[100dvh] flex flex-col bg-[var(--fmkal-bg-canvas)] text-[var(--fmkal-text-primary)] ${readerFilterClass}`}
          >
          {/* Reader Header */}
          <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)]">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                {activeBook.name}
              </h2>
              <p className="text-xs text-[var(--fmkal-text-muted)]">
                {activeBook.format.toUpperCase()} · {t('ebooks.pageOf')}{' '}
                {currentPage} / {totalPages}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Theme Switcher */}
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-xs">
                {(
                  [
                    { id: 'dark', label: t('ebooks.themeDark') },
                    { id: 'sepia', label: t('ebooks.themeSepia') },
                    { id: 'light', label: t('ebooks.themeLight') },
                  ] as const
                ).map((th) => (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() => setReaderTheme(th.id)}
                    className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                      readerTheme === th.id
                        ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                        : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                    }`}
                  >
                    {th.label}
                  </button>
                ))}
              </div>

              {/* Page Tracker (PDF only — EPUB uses EpubReaderView's live chapter bar) */}
              {activeBook.format === 'pdf' && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-xs">
                <button
                  type="button"
                  disabled={savingProgress || currentPage <= 1}
                  onClick={() => void persistPage(currentPage - 1, totalPages)}
                  aria-label={t('ebooks.prevPage')}
                  title={t('ebooks.prevPage')}
                  className="p-1 text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>

                <input
                  type="number"
                  min={1}
                  value={currentPage}
                  onChange={(e) => {
                    const val = Math.max(1, Number(e.target.value) || 1);
                    setCurrentPage(val);
                  }}
                  onBlur={() =>
                    void persistPage(
                      currentPage,
                      Math.max(totalPages, currentPage),
                    )
                  }
                  aria-label={t('ebooks.goToPage')}
                  className="w-12 text-center rounded bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-primary)] py-0.5"
                />
                <span className="text-[var(--fmkal-text-muted)]">/</span>
                <input
                  type="number"
                  min={1}
                  value={totalPages}
                  onChange={(e) => {
                    const val = Math.max(1, Number(e.target.value) || 1);
                    setTotalPages(val);
                  }}
                  onBlur={() => void persistPage(currentPage, totalPages)}
                  aria-label={t('ebooks.pageOf')}
                  className="w-12 text-center rounded bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-primary)] py-0.5"
                />

                <button
                  type="button"
                  disabled={savingProgress}
                  onClick={() =>
                    void persistPage(
                      currentPage + 1,
                      Math.max(totalPages, currentPage + 1),
                    )
                  }
                  aria-label={t('ebooks.nextPage')}
                  title={t('ebooks.nextPage')}
                  className="p-1 text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] disabled:opacity-40 cursor-pointer"
                >
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
              )}

              <GlassButton
                variant="glass"
                size="sm"
                disabled={!blobUrl}
                onClick={handleDownloadActiveBook}
                leftIcon={<Download size={14} />}
              >
                {t('ebooks.downloadBook')}
              </GlassButton>

              <GlassButton
                variant="ghost"
                size="sm"
                onClick={closeReader}
                leftIcon={<X size={15} />}
              >
                {t('common.close')}
              </GlassButton>
            </div>
          </header>

          {/* Reader Stage */}
          <div className="flex-1 min-h-0 w-full p-2 sm:p-4 flex flex-col">
            {readerLoading ? (
              <div className="flex-1 flex items-center justify-center">
                <Loader2
                  size={28}
                  className="animate-spin text-[var(--fmkal-glow-teal)]"
                  aria-hidden="true"
                />
              </div>
            ) : readerError ? (
              <div className="flex-1 flex items-center justify-center">
                <div
                  role="alert"
                  className="flex items-center gap-2 px-4 py-3 rounded-2xl bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-accent-danger)]"
                >
                  <AlertTriangle size={16} aria-hidden="true" />
                  <span>{readerError}</span>
                </div>
              </div>
            ) : activeBook.format === 'pdf' && blobUrl ? (
              <iframe
                key={`${blobUrl}-${currentPage}`}
                title={activeBook.name}
                src={`${blobUrl}#page=${currentPage}`}
                className="w-full flex-1 min-h-0 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-card)]"
              />
            ) : blobUrl ? (
              <div className="flex-1 min-h-0 w-full">
                <EpubReaderView
                  blob={bookBlob}
                  blobUrl={blobUrl}
                  initialPage={activeBook.currentPage}
                  theme={readerTheme}
                  onChapterChange={(page, total) => {
                    setCurrentPage(page);
                    setTotalPages(Math.max(1, total));
                    void saveEbookProgress(activeBook.fileId, {
                      currentPage: page,
                      totalPages: Math.max(1, total),
                      percentComplete: Math.min(
                        100,
                        Math.round((page / Math.max(1, total)) * 100),
                      ),
                    }).catch(() => undefined);
                  }}
                />
              </div>
            ) : null}
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}
