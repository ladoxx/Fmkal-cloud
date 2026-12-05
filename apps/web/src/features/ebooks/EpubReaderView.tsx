import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Minus,
  Plus,
} from 'lucide-react';
import JSZip from 'jszip';
import DOMPurify from 'dompurify';

export type EpubReaderTheme = 'dark' | 'sepia' | 'light';

export interface EpubReaderViewProps {
  readonly blob?: Blob | null;
  readonly blobUrl: string;
  readonly initialPage: number;
  readonly theme: EpubReaderTheme;
  readonly onChapterChange?: (chapterIndex: number, totalChapters: number) => void;
}

interface ParsedChapter {
  readonly id: string;
  readonly title: string;
  readonly href: string;
  readonly html: string;
}

const THEME_STYLES: Readonly<
  Record<
    EpubReaderTheme,
    { readonly bg: string; readonly fg: string; readonly muted: string; readonly link: string }
  >
> = {
  dark: { bg: '#0b1020', fg: '#e2e8f0', muted: '#94a3b8', link: '#38bdf8' },
  sepia: { bg: '#f4ecd8', fg: '#3b2f2f', muted: '#78614d', link: '#92400e' },
  light: { bg: '#ffffff', fg: '#0f172a', muted: '#475569', link: '#0284c7' },
};

function resolveZipPath(baseDir: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0]?.split('?')[0] ?? '';
  const combined = baseDir ? `${baseDir}/${cleanHref}` : cleanHref;
  const parts = combined.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function getZipEntry(zip: JSZip, targetPath: string): JSZip.JSZipObject | null {
  const direct = zip.file(targetPath);
  if (direct) {
    return direct;
  }
  const decoded = decodeURIComponent(targetPath);
  const byDecoded = zip.file(decoded);
  if (byDecoded) {
    return byDecoded;
  }
  const lower = decoded.toLowerCase();
  const all = Object.keys(zip.files);
  const matched = all.find((k) => k.toLowerCase() === lower);
  return matched ? zip.file(matched) : null;
}

function sanitizeChapterHtml(
  rawHtml: string,
  chapterDir: string,
  imageBlobMap: ReadonlyMap<string, string>,
): { readonly title: string; readonly html: string } {
  const preSanitized = DOMPurify.sanitize(rawHtml, {
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'object',
      'embed',
      'form',
      'link',
      'meta',
      'base',
      'svg',
      'math',
      'foreignobject',
    ],
    FORBID_ATTR: ['style', 'xlink:href'],
    ALLOW_DATA_ATTR: false,
  });

  const parser = new DOMParser();
  const doc = parser.parseFromString(preSanitized, 'text/html');

  // Rewrite embedded EPUB images to safe raster blob URLs only
  doc.querySelectorAll('img').forEach((img) => {
    const rawSrc = img.getAttribute('src') || '';
    if (!rawSrc || rawSrc.startsWith('data:') || rawSrc.startsWith('http')) {
      img.remove();
      return;
    }
    const resolved = resolveZipPath(chapterDir, rawSrc);
    const blobUrl =
      imageBlobMap.get(resolved) ?? imageBlobMap.get(resolved.toLowerCase());
    if (blobUrl) {
      img.setAttribute('src', blobUrl);
      img.setAttribute('class', 'fmkal-epub-img');
    } else {
      img.remove();
    }
  });

  const heading =
    doc.querySelector('h1, h2, h3, title')?.textContent?.trim() || '';
  const bodyHtml = DOMPurify.sanitize(doc.body?.innerHTML?.trim() || '', {
    FORBID_TAGS: [
      'script',
      'style',
      'iframe',
      'object',
      'embed',
      'form',
      'link',
      'meta',
      'base',
      'svg',
      'math',
      'foreignobject',
    ],
    FORBID_ATTR: ['style', 'xlink:href'],
    ALLOWED_URI_REGEXP: /^(?:blob:|#)/i,
    ALLOW_DATA_ATTR: false,
  });

  return {
    title: heading.slice(0, 80),
    html: bodyHtml,
  };
}

export function EpubReaderView({
  blob,
  blobUrl,
  initialPage,
  theme,
  onChapterChange,
}: EpubReaderViewProps) {
  const { t } = useTranslation();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const onChapterChangeRef = useRef(onChapterChange);
  onChapterChangeRef.current = onChapterChange;

  const [chapters, setChapters] = useState<readonly ParsedChapter[]>([]);
  const [chapterIndex, setChapterIndex] = useState<number>(
    Math.max(0, (initialPage || 1) - 1),
  );
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [fontSizePx, setFontSizePx] = useState<number>(18);

  useEffect(() => {
    let cancelled = false;
    const createdBlobUrls: string[] = [];

    const loadEpub = async (): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        let arrayBuf: ArrayBuffer;
        if (blob) {
          arrayBuf = await blob.arrayBuffer();
        } else {
          const res = await fetch(blobUrl);
          if (!res.ok) {
            throw new Error('Failed to fetch EPUB');
          }
          arrayBuf = await res.arrayBuffer();
        }
        if (cancelled) {
          return;
        }

        const zip = await JSZip.loadAsync(arrayBuf);
        if (cancelled) {
          return;
        }

        // 1. Locate OPF rootfile via META-INF/container.xml
        const containerFile = getZipEntry(zip, 'META-INF/container.xml');
        let opfPath = '';
        if (containerFile) {
          const containerXml = await containerFile.async('text');
          const parser = new DOMParser();
          const xmlDoc = parser.parseFromString(containerXml, 'application/xml');
          opfPath =
            xmlDoc.querySelector('rootfile')?.getAttribute('full-path') ?? '';
        }

        if (!opfPath) {
          opfPath =
            Object.keys(zip.files).find((f) =>
              f.toLowerCase().endsWith('.opf'),
            ) ?? '';
        }

        const opfDir = opfPath.includes('/')
          ? opfPath.slice(0, opfPath.lastIndexOf('/'))
          : '';

        // 2. Parse manifest & spine from OPF
        const manifest = new Map<
          string,
          { readonly href: string; readonly mediaType: string }
        >();
        const spineIds: string[] = [];

        if (opfPath) {
          const opfEntry = getZipEntry(zip, opfPath);
          if (opfEntry) {
            const opfXml = await opfEntry.async('text');
            const parser = new DOMParser();
            const opfDoc = parser.parseFromString(opfXml, 'application/xml');

            opfDoc.querySelectorAll('manifest > item').forEach((item) => {
              const id = item.getAttribute('id') ?? '';
              const href = item.getAttribute('href') ?? '';
              const mediaType = item.getAttribute('media-type') ?? '';
              if (id && href) {
                manifest.set(id, { href, mediaType });
              }
            });

            opfDoc.querySelectorAll('spine > itemref').forEach((ref) => {
              const idref = ref.getAttribute('idref') ?? '';
              if (idref) {
                spineIds.push(idref);
              }
            });
          }
        }

        // 3. Pre-create blob URLs for safe raster images only (exclude SVG to prevent same-origin script execution)
        const imageBlobMap = new Map<string, string>();
        const imageEntries = Object.values(zip.files)
          .filter(
            (f) =>
              !f.dir && /\.(jpe?g|png|gif|webp)$/i.test(f.name),
          )
          .slice(0, 60);

        await Promise.all(
          imageEntries.map(async (entry) => {
            try {
              const blob = await entry.async('blob');
              const url = URL.createObjectURL(blob);
              createdBlobUrls.push(url);
              imageBlobMap.set(entry.name, url);
              imageBlobMap.set(entry.name.toLowerCase(), url);
            } catch {
              // Skip unreadable image
            }
          }),
        );

        // 4. Load spine HTML/XHTML chapters
        let chapterTargets: Array<{ id: string; fullPath: string }> = [];
        for (const idref of spineIds) {
          const item = manifest.get(idref);
          if (!item) {
            continue;
          }
          const fullPath = resolveZipPath(opfDir, item.href);
          chapterTargets.push({ id: idref, fullPath });
        }

        // Fallback if spine was empty: pick all xhtml/html files sorted by path
        if (chapterTargets.length === 0) {
          chapterTargets = Object.keys(zip.files)
            .filter((name) => /\.(x?html|htm)$/i.test(name))
            .sort()
            .map((fullPath, idx) => ({ id: `ch-${idx}`, fullPath }));
        }

        const parsed: ParsedChapter[] = [];
        for (let i = 0; i < chapterTargets.length; i += 1) {
          const target = chapterTargets[i];
          if (!target) {
            continue;
          }
          const entry = getZipEntry(zip, target.fullPath);
          if (!entry) {
            continue;
          }
          const rawText = await entry.async('text');
          const chDir = target.fullPath.includes('/')
            ? target.fullPath.slice(0, target.fullPath.lastIndexOf('/'))
            : '';
          const cleaned = sanitizeChapterHtml(rawText, chDir, imageBlobMap);
          if (cleaned.html.length > 0) {
            parsed.push({
              id: target.id,
              title: cleaned.title || `${t('ebooks.pageOf')} ${parsed.length + 1}`,
              href: target.fullPath,
              html: cleaned.html,
            });
          }
        }

        if (cancelled) {
          return;
        }

        if (parsed.length === 0) {
          setError(t('common.errorGeneric'));
        } else {
          setChapters(parsed);
          const safeIdx = Math.max(
            0,
            Math.min((initialPage || 1) - 1, parsed.length - 1),
          );
          setChapterIndex(safeIdx);
          onChapterChangeRef.current?.(safeIdx + 1, parsed.length);
        }
      } catch {
        if (!cancelled) {
          setError(t('common.errorGeneric'));
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadEpub();

    return () => {
      cancelled = true;
      for (const u of createdBlobUrls) {
        URL.revokeObjectURL(u);
      }
    };
  }, [blob, blobUrl, t]);

  const goToChapter = useCallback(
    (nextIdx: number): void => {
      if (chapters.length === 0) {
        return;
      }
      const clamped = Math.max(0, Math.min(nextIdx, chapters.length - 1));
      setChapterIndex(clamped);
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      onChapterChangeRef.current?.(clamped + 1, chapters.length);
    },
    [chapters.length],
  );

  // Keyboard arrows (ignore when typing in inputs/selects/textareas)
  useEffect(() => {
    const handleKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA')
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        goToChapter(chapterIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        goToChapter(chapterIndex - 1);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [chapterIndex, goToChapter]);

  const currentChapter = useMemo(
    () => chapters[chapterIndex] ?? null,
    [chapters, chapterIndex],
  );
  const palette = THEME_STYLES[theme];

  return (
    <div className="w-full h-full flex flex-col gap-2 min-h-0">
      {/* Top Controls: Chapter Selector + Font Size */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 shrink-0">
        {chapters.length > 0 ? (
          <select
            value={chapterIndex}
            onChange={(e) => goToChapter(Number(e.target.value))}
            className="max-w-[220px] sm:max-w-sm truncate rounded-xl px-2.5 py-1.5 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
          >
            {chapters.map((ch, idx) => (
              <option key={ch.id} value={idx}>
                {idx + 1}. {ch.title}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-xs text-[var(--fmkal-text-muted)]">—</span>
        )}

        <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-xs">
          <button
            type="button"
            onClick={() => setFontSizePx((v) => Math.max(13, v - 2))}
            aria-label="A-"
            className="p-1 text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
          >
            <Minus size={13} />
          </button>
          <span className="min-w-[38px] text-center font-mono text-[11px]">
            {fontSizePx}px
          </span>
          <button
            type="button"
            onClick={() => setFontSizePx((v) => Math.min(28, v + 2))}
            aria-label="A+"
            className="p-1 text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
          >
            <Plus size={13} />
          </button>
        </div>
      </div>

      {/* Scrollable Native Book Reader Surface */}
      <div
        ref={scrollContainerRef}
        className="relative flex-1 min-h-0 overflow-y-auto rounded-2xl border border-[var(--fmkal-border-glass)] px-5 py-6 sm:px-10 sm:py-8"
        style={{
          backgroundColor: palette.bg,
          color: palette.fg,
        }}
      >
        {loading ? (
          <div className="h-full flex items-center justify-center">
            <Loader2
              size={26}
              className="animate-spin text-[var(--fmkal-glow-teal)]"
            />
          </div>
        ) : error ? (
          <div className="h-full flex items-center justify-center text-sm text-[var(--fmkal-accent-danger)]">
            {error}
          </div>
        ) : currentChapter ? (
          <article
            className="mx-auto max-w-4xl leading-loose space-y-4 [&_p]:mb-4 [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mb-5 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:mb-4 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:mb-3 [&_a]:underline [&_img]:max-w-full [&_img]:h-auto [&_img]:mx-auto [&_img]:my-4 [&_img]:rounded-xl"
            style={{
              fontSize: `${fontSizePx}px`,
              fontFamily:
                'Georgia, "Inter", -apple-system, BlinkMacSystemFont, serif',
              color: palette.fg,
            }}
            dangerouslySetInnerHTML={{ __html: currentChapter.html }}
          />
        ) : null}
      </div>

      {/* Bottom Touch-Friendly Chapter Navigation */}
      <div className="flex items-center justify-between gap-3 pt-1 shrink-0">
        <button
          type="button"
          disabled={chapterIndex <= 0}
          onClick={() => goToChapter(chapterIndex - 1)}
          className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-glass)] text-xs font-medium text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-glass-hover)] disabled:opacity-40 cursor-pointer"
        >
          <ChevronLeft size={16} />
          {t('ebooks.prevPage')}
        </button>

        <span className="text-xs font-mono text-[var(--fmkal-text-secondary)]">
          {chapters.length > 0 ? `${chapterIndex + 1} / ${chapters.length}` : '—'}
        </span>

        <button
          type="button"
          disabled={chapterIndex >= chapters.length - 1}
          onClick={() => goToChapter(chapterIndex + 1)}
          className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)] text-xs font-medium text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-accent-electric)] hover:text-[var(--fmkal-text-on-accent)] disabled:opacity-40 cursor-pointer transition-colors"
        >
          {t('ebooks.nextPage')}
          <ChevronRight size={16} />
        </button>
      </div>
    </div>
  );
}
