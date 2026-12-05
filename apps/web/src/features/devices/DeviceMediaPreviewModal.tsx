import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Download,
  FileCode2,
  FileText,
  Film,
  Image as ImageIcon,
  Laptop,
  Loader2,
  Music,
  RefreshCw,
  X,
} from 'lucide-react';
import { AmbientGlowCard, GlassButton, useToast } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import {
  downloadFromDeviceRoot,
  fetchDevicePreviewBlob,
} from './devicesApi';
import type { DevicePreviewBlobResult } from './devicesApi';

export type DevicePreviewKind = 'image' | 'video' | 'audio' | 'pdf' | 'text';

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a']);
const PDF_EXTENSIONS = new Set(['pdf']);
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'json']);

export function getDevicePreviewKind(
  fileName: string,
): DevicePreviewKind | null {
  const trimmed = fileName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return null;
  }
  const ext = trimmed.slice(dotIdx + 1).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (PDF_EXTENSIONS.has(ext)) return 'pdf';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  return null;
}

export function isPreviewableDeviceFile(fileName: string): boolean {
  return getDevicePreviewKind(fileName) !== null;
}

export interface DeviceMediaPreviewModalProps {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly rootId: string;
  readonly relativePath: string;
  readonly fileName: string;
  readonly onClose: () => void;
}

export function DeviceMediaPreviewModal({
  deviceId,
  deviceName,
  rootId,
  relativePath,
  fileName,
  onClose,
}: DeviceMediaPreviewModalProps) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const titleId = useId();
  const backdropPressedRef = useRef<boolean>(false);
  const activeBlobUrlRef = useRef<string | null>(null);

  const previewKind = getDevicePreviewKind(fileName);

  const [preview, setPreview] = useState<DevicePreviewBlobResult | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<boolean>(false);

  const resolveError = useCallback(
    (error: unknown): string => {
      const fallback = t('devices.preview.loadFailed');
      if (isApiError(error) && i18n.exists(error.messageKey)) {
        return t(error.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const revokeCurrentBlob = useCallback((): void => {
    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  const loadPreview = useCallback(async (): Promise<void> => {
    revokeCurrentBlob();
    setPreview(null);
    setLoading(true);
    setErrorMsg(null);

    try {
      const result = await fetchDevicePreviewBlob(
        deviceId,
        rootId,
        relativePath,
      );
      activeBlobUrlRef.current = result.blobUrl;
      setPreview(result);
    } catch (error: unknown) {
      setErrorMsg(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [deviceId, rootId, relativePath, resolveError, revokeCurrentBlob]);

  useEffect(() => {
    let mounted = true;

    const run = async (): Promise<void> => {
      revokeCurrentBlob();
      setPreview(null);
      setLoading(true);
      setErrorMsg(null);
      try {
        const result = await fetchDevicePreviewBlob(
          deviceId,
          rootId,
          relativePath,
        );
        if (!mounted) {
          URL.revokeObjectURL(result.blobUrl);
          return;
        }
        activeBlobUrlRef.current = result.blobUrl;
        setPreview(result);
      } catch (error: unknown) {
        if (mounted) {
          setErrorMsg(resolveError(error));
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    };

    void run();

    return () => {
      mounted = false;
      revokeCurrentBlob();
    };
  }, [deviceId, rootId, relativePath, resolveError, revokeCurrentBlob]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const handleDownload = async (): Promise<void> => {
    if (downloading) {
      return;
    }
    setDownloading(true);
    try {
      await downloadFromDeviceRoot(deviceId, rootId, relativePath, fileName);
      showToast('success', t('devices.browser.downloadStarted'));
    } catch (error: unknown) {
      showToast('error', resolveError(error));
    } finally {
      setDownloading(false);
    }
  };

  const handleBackdropPointerDown = (
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    backdropPressedRef.current = event.target === event.currentTarget;
  };

  const handleBackdropPointerUp = (
    event: PointerEvent<HTMLDivElement>,
  ): void => {
    if (backdropPressedRef.current && event.target === event.currentTarget) {
      onClose();
    }
    backdropPressedRef.current = false;
  };

  const renderHeaderIcon = () => {
    switch (previewKind) {
      case 'image':
        return <ImageIcon size={18} aria-hidden="true" />;
      case 'video':
        return <Film size={18} aria-hidden="true" />;
      case 'audio':
        return <Music size={18} aria-hidden="true" />;
      case 'text':
        return <FileCode2 size={18} aria-hidden="true" />;
      default:
        return <FileText size={18} aria-hidden="true" />;
    }
  };

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[110] flex flex-col bg-[var(--fmkal-bg-backdrop)] backdrop-blur-xl overscroll-contain"
      onPointerDown={handleBackdropPointerDown}
      onPointerUp={handleBackdropPointerUp}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex flex-col w-full h-full overscroll-contain"
      >
        {/* Top Glassy Header */}
        <header className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)]/90 backdrop-blur-2xl shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/30 text-[var(--fmkal-accent-electric)]">
              {renderHeaderIcon()}
            </div>
            <div className="min-w-0 flex-1">
              <h2
                id={titleId}
                className="text-sm sm:text-base font-semibold text-[var(--fmkal-text-primary)] truncate"
                title={fileName}
              >
                {fileName}
              </h2>
              <div className="flex items-center gap-1.5 text-xs text-[var(--fmkal-text-muted)] truncate">
                <Laptop size={12} aria-hidden="true" className="shrink-0" />
                <span className="truncate">{deviceName}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <GlassButton
              variant="primary"
              size="sm"
              loading={downloading}
              onClick={() => void handleDownload()}
              leftIcon={<Download size={14} aria-hidden="true" />}
            >
              <span className="hidden sm:inline">
                {t('devices.browser.download')}
              </span>
            </GlassButton>

            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              title={t('common.close')}
              className="w-9 h-9 rounded-xl inline-flex items-center justify-center border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* Center Preview Viewport */}
        <div
          className="flex-1 min-h-0 flex items-center justify-center p-4 sm:p-6 overflow-hidden"
          onPointerDown={handleBackdropPointerDown}
          onPointerUp={handleBackdropPointerUp}
        >
          {loading ? (
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="lg">
              <div className="flex flex-col items-center justify-center gap-3 min-w-[220px] py-2">
                <Loader2
                  size={28}
                  className="animate-spin text-[var(--fmkal-accent-electric)]"
                  aria-hidden="true"
                />
                <p className="text-sm font-medium text-[var(--fmkal-text-secondary)]">
                  {t('devices.preview.loading')}
                </p>
              </div>
            </AmbientGlowCard>
          ) : errorMsg || !preview ? (
            <AmbientGlowCard glow="crimson" glowIntensity="subtle" padding="lg">
              <div className="flex flex-col items-center text-center gap-4 max-w-sm">
                <div className="w-12 h-12 rounded-2xl flex items-center justify-center bg-[var(--fmkal-accent-danger-soft)] border border-[var(--fmkal-accent-danger)]/35 text-[var(--fmkal-accent-danger)]">
                  <AlertTriangle size={22} aria-hidden="true" />
                </div>
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                    {t('devices.preview.errorTitle')}
                  </p>
                  <p className="text-xs text-[var(--fmkal-text-secondary)]">
                    {errorMsg ?? t('devices.preview.loadFailed')}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <GlassButton
                    variant="glass"
                    size="sm"
                    onClick={() => void loadPreview()}
                    leftIcon={<RefreshCw size={14} aria-hidden="true" />}
                  >
                    {t('devices.preview.retry')}
                  </GlassButton>
                  <GlassButton
                    variant="primary"
                    size="sm"
                    loading={downloading}
                    onClick={() => void handleDownload()}
                    leftIcon={<Download size={14} aria-hidden="true" />}
                  >
                    {t('devices.browser.download')}
                  </GlassButton>
                </div>
              </div>
            </AmbientGlowCard>
          ) : previewKind === 'image' ? (
            <img
              src={preview.blobUrl}
              alt={fileName}
              className="max-h-full max-w-full object-contain rounded-xl shadow-[var(--fmkal-shadow-modal)] border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)]"
            />
          ) : previewKind === 'video' ? (
            <video
              src={preview.blobUrl}
              controls
              autoPlay
              playsInline
              className="max-h-full max-w-full rounded-xl shadow-[var(--fmkal-shadow-modal)] border border-[var(--fmkal-border-glass)] bg-black"
            />
          ) : previewKind === 'audio' ? (
            <div className="w-full max-w-lg">
              <AmbientGlowCard glow="purple" glowIntensity="strong" padding="lg">
                <div className="flex flex-col items-center gap-5 text-center">
                  <div className="w-20 h-20 rounded-3xl flex items-center justify-center bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]/35 text-[var(--fmkal-accent-electric)] shadow-lg">
                    <Music size={34} aria-hidden="true" />
                  </div>
                  <div className="min-w-0 w-full space-y-1">
                    <p
                      className="text-base font-semibold text-[var(--fmkal-text-primary)] truncate"
                      title={fileName}
                    >
                      {fileName}
                    </p>
                    <p className="text-xs text-[var(--fmkal-text-muted)]">
                      {deviceName}
                    </p>
                  </div>
                  <audio
                    src={preview.blobUrl}
                    controls
                    autoPlay
                    className="w-full"
                  />
                </div>
              </AmbientGlowCard>
            </div>
          ) : previewKind === 'pdf' ? (
            <iframe
              src={preview.blobUrl}
              title={fileName}
              className="w-full h-full rounded-xl border border-[var(--fmkal-border-glass)] bg-white shadow-[var(--fmkal-shadow-modal)]"
            />
          ) : (
            <div className="w-full max-w-5xl h-full flex flex-col rounded-xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-modal)] shadow-[var(--fmkal-shadow-modal)] overflow-hidden">
              <div className="px-4 py-2 border-b border-[var(--fmkal-surface-divider)] bg-[var(--fmkal-surface-input)]/70 flex items-center justify-between text-xs text-[var(--fmkal-text-muted)]">
                <span className="font-mono truncate">{relativePath}</span>
                <span className="uppercase font-semibold shrink-0 ml-2">
                  {preview.mimeType.split(';')[0]}
                </span>
              </div>
              <pre className="flex-1 overflow-auto p-4 sm:p-5 text-xs sm:text-sm font-mono text-[var(--fmkal-text-primary)] whitespace-pre-wrap break-words leading-relaxed overscroll-contain">
                {preview.textContent ?? ''}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
