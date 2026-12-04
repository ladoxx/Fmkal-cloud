import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  Download,
  Globe,
  Loader2,
  Search,
} from 'lucide-react';
import type {
  EbookCategory,
  EbookItemDto,
  OpenLibraryBookDto,
} from '@fmkal/shared';
import { AmbientGlowCard, GlassButton, GlassInput } from '../../design-system';
import { useToast } from '../../components/ui/ToastProvider';
import { importOpenLibraryBook, searchOpenLibrary } from './ebooksApi';

export interface OpenLibraryPanelProps {
  readonly onBookImported: (book: EbookItemDto) => void;
}

const LANGUAGE_OPTIONS = [
  { value: 'all', labelKey: 'ebooks.langAll' },
  { value: 'tr', labelKey: 'ebooks.langTr' },
  { value: 'en', labelKey: 'ebooks.langEn' },
  { value: 'ko', labelKey: 'ebooks.langKo' },
  { value: 'ja', labelKey: 'ebooks.langJa' },
  { value: 'fr', labelKey: 'ebooks.langFr' },
  { value: 'de', labelKey: 'ebooks.langDe' },
  { value: 'es', labelKey: 'ebooks.langEs' },
] as const;

const TOPIC_OPTIONS = [
  { value: 'all', labelKey: 'ebooks.topicAll' },
  { value: 'comics', labelKey: 'ebooks.topicComics' },
  { value: 'manga', labelKey: 'ebooks.topicManga' },
  { value: 'fiction', labelKey: 'ebooks.topicFiction' },
  { value: 'scifi', labelKey: 'ebooks.topicScifi' },
  { value: 'history', labelKey: 'ebooks.topicHistory' },
  { value: 'children', labelKey: 'ebooks.topicChildren' },
] as const;

const CATEGORY_OPTIONS: readonly {
  readonly value: EbookCategory;
  readonly labelKey:
    | 'ebooks.catEbook'
    | 'ebooks.catManga'
    | 'ebooks.catWebtoon'
    | 'ebooks.catComic'
    | 'ebooks.catArticle';
}[] = [
  { value: 'ebook', labelKey: 'ebooks.catEbook' },
  { value: 'manga', labelKey: 'ebooks.catManga' },
  { value: 'webtoon', labelKey: 'ebooks.catWebtoon' },
  { value: 'comic', labelKey: 'ebooks.catComic' },
  { value: 'article', labelKey: 'ebooks.catArticle' },
];

export function OpenLibraryPanel({ onBookImported }: OpenLibraryPanelProps) {
  const { t } = useTranslation();
  const { showToast } = useToast();

  const [query, setQuery] = useState<string>('');
  const [lang, setLang] = useState<string>('all');
  const [topic, setTopic] = useState<string>('all');
  const [page, setPage] = useState<number>(1);
  const [items, setItems] = useState<readonly OpenLibraryBookDto[]>([]);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(true);
  const [importingId, setImportingId] = useState<number | null>(null);
  const [failedCovers, setFailedCovers] = useState<Record<number, boolean>>({});
  const [selectedCategories, setSelectedCategories] = useState<
    Record<number, EbookCategory>
  >({});

  const runSearch = useCallback(
    async (
      qVal: string,
      langVal: string,
      topicVal: string,
      pageVal = 1,
    ): Promise<void> => {
      setLoading(true);
      try {
        const res = await searchOpenLibrary({
          q: qVal || undefined,
          lang: langVal,
          topic: topicVal,
          page: pageVal,
        });
        setItems(res.items);
        setTotalCount(res.count);
        setPage(pageVal);
      } catch {
        showToast('error', t('common.errorGeneric'));
      } finally {
        setLoading(false);
      }
    },
    [showToast, t],
  );

  useEffect(() => {
    void runSearch('', 'all', 'all', 1);
  }, [runSearch]);

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    void runSearch(query, lang, topic, 1);
  };

  const handleImport = async (book: OpenLibraryBookDto): Promise<void> => {
    if (!book.epubUrl) {
      return;
    }
    const chosenCategory =
      selectedCategories[book.gutenbergId] ?? book.suggestedCategory;
    setImportingId(book.gutenbergId);
    try {
      const imported = await importOpenLibraryBook({
        gutenbergId: book.gutenbergId,
        title: book.title,
        epubUrl: book.epubUrl,
        category: chosenCategory,
        language: book.languages[0] ?? (lang !== 'all' ? lang : null),
      });
      showToast('success', t('ebooks.importedSuccess'));
      onBookImported(imported);
    } catch {
      showToast('error', t('common.errorGeneric'));
    } finally {
      setImportingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="md">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5">
            <Globe
              size={18}
              className="text-[var(--fmkal-glow-teal)]"
              aria-hidden="true"
            />
            <div>
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                {t('ebooks.openLibraryTitle')}
              </h2>
              <p className="text-xs text-[var(--fmkal-text-secondary)]">
                {t('ebooks.openLibrarySubtitle')}
                {totalCount > 0 ? ` (${totalCount.toLocaleString()})` : ''}
              </p>
            </div>
          </div>
        </div>

        <form
          onSubmit={handleSubmit}
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5"
        >
          <div className="sm:col-span-2">
            <GlassInput
              size="sm"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('ebooks.openLibrarySearchPlaceholder')}
              leftIcon={<Search size={14} />}
            />
          </div>

          <select
            value={lang}
            onChange={(e) => {
              const next = e.target.value;
              setLang(next);
              void runSearch(query, next, topic);
            }}
            aria-label={t('ebooks.filterLanguage')}
            className="rounded-xl px-2.5 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
          >
            {LANGUAGE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>

          <select
            value={topic}
            onChange={(e) => {
              const next = e.target.value;
              setTopic(next);
              void runSearch(query, lang, next);
            }}
            aria-label={t('ebooks.filterTopic')}
            className="rounded-xl px-2.5 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
          >
            {TOPIC_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(opt.labelKey)}
              </option>
            ))}
          </select>

          <GlassButton
            type="submit"
            variant="primary"
            size="sm"
            loading={loading}
          >
            {t('common.search')}
          </GlassButton>
        </form>
      </AmbientGlowCard>

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--fmkal-text-secondary)]">
          <Loader2 size={18} className="animate-spin" aria-hidden="true" />
          <span>{t('common.loading')}</span>
        </div>
      ) : items.length === 0 ? (
        <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="lg">
          <p className="py-8 text-center text-sm text-[var(--fmkal-text-secondary)]">
            {t('ebooks.openLibraryEmpty')}
          </p>
        </AmbientGlowCard>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {items.map((book) => {
            const chosenCat =
              selectedCategories[book.gutenbergId] ?? book.suggestedCategory;
            return (
              <div
                key={book.gutenbergId}
                className="flex flex-col justify-between rounded-2xl overflow-hidden border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-card)]"
              >
                <div className="flex gap-3 p-3">
                  <div className="w-16 h-24 rounded-xl overflow-hidden bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] shrink-0 flex items-center justify-center">
                    {book.coverUrl && !failedCovers[book.gutenbergId] ? (
                      <img
                        src={book.coverUrl}
                        alt={book.title}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedCovers((prev) => ({
                            ...prev,
                            [book.gutenbergId]: true,
                          }))
                        }
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <BookOpen
                        size={20}
                        className="text-[var(--fmkal-text-muted)]"
                      />
                    )}
                  </div>

                  <div className="min-w-0 flex-1 flex flex-col gap-1">
                    <h3 className="text-xs font-semibold text-[var(--fmkal-text-primary)] line-clamp-2">
                      {book.title}
                    </h3>
                    <p className="text-[11px] text-[var(--fmkal-text-secondary)] truncate">
                      {book.authors.join(', ') || 'Project Gutenberg'}
                    </p>
                    <div className="flex flex-wrap gap-1 pt-1">
                      {book.languages.map((code) => (
                        <span
                          key={code}
                          className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold uppercase bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]"
                        >
                          {code}
                        </span>
                      ))}
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)]">
                        ↓ {book.downloadCount.toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 px-3 py-2.5 border-t border-[var(--fmkal-surface-divider)] bg-[var(--fmkal-surface-glass)]">
                  <select
                    value={chosenCat}
                    onChange={(e) =>
                      setSelectedCategories((prev) => ({
                        ...prev,
                        [book.gutenbergId]: e.target.value as EbookCategory,
                      }))
                    }
                    className="flex-1 min-w-0 rounded-lg px-2 py-1.5 text-[11px] bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                  >
                    {CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {t(opt.labelKey)}
                      </option>
                    ))}
                  </select>

                  <GlassButton
                    variant="emerald"
                    size="sm"
                    disabled={!book.epubUrl}
                    loading={importingId === book.gutenbergId}
                    onClick={() => void handleImport(book)}
                    leftIcon={<Download size={12} />}
                  >
                    {t('ebooks.importAndRead')}
                  </GlassButton>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && items.length > 0 && (
        <div className="flex items-center justify-center gap-3 pt-2">
          <GlassButton
            variant="glass"
            size="sm"
            disabled={page <= 1}
            onClick={() => void runSearch(query, lang, topic, page - 1)}
          >
            {t('common.back')}
          </GlassButton>
          <span className="text-xs font-medium text-[var(--fmkal-text-secondary)] tabular-nums">
            {t('ebooks.pageOf')} {page}
          </span>
          <GlassButton
            variant="glass"
            size="sm"
            disabled={items.length < 10}
            onClick={() => void runSearch(query, lang, topic, page + 1)}
          >
            {t('common.next')}
          </GlassButton>
        </div>
      )}
    </div>
  );
}
