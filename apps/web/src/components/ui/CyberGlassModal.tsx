import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';

export type CyberGlassModalState =
  | 'default'
  | 'verifying'
  | 'verified'
  | 'error';

export type CyberGlassModalSize = 'sm' | 'md' | 'lg';

export interface CyberGlassModalProps {
  readonly open: boolean;
  readonly onClose?: () => void;
  readonly closeOnBackdropClick?: boolean;
  readonly closeOnEscape?: boolean;
  readonly state?: CyberGlassModalState;
  readonly title?: string;
  readonly subtitle?: string;
  readonly headerIcon?: ReactNode;
  readonly footer?: ReactNode;
  readonly closeAriaLabel?: string;
  readonly ariaLabel?: string;
  readonly maxWidth?: CyberGlassModalSize;
  readonly className?: string;
  readonly children: ReactNode;
}

const CHAMFER_PX = 24;

interface ModalDimensions {
  readonly width: number;
  readonly height: number;
}

export function CyberGlassModal({
  open,
  onClose,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  state = 'default',
  title,
  subtitle,
  headerIcon,
  footer,
  closeAriaLabel,
  ariaLabel,
  maxWidth = 'md',
  className,
  children,
}: CyberGlassModalProps) {
  const titleId = useId();
  const subtitleId = useId();
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [dimensions, setDimensions] = useState<ModalDimensions>({
    width: 480,
    height: 320,
  });

  const canDismiss = Boolean(onClose) && state !== 'verifying';

  useEffect(() => {
    if (!open || !closeOnEscape || !canDismiss) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose?.();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, closeOnEscape, canDismiss, onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const node = modalRef.current;
    if (!node) {
      return;
    }

    const updateSize = (): void => {
      const rect = node.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setDimensions({
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    };

    updateSize();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(updateSize);
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [open]);

  if (!open) {
    return null;
  }

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (
      event.target === event.currentTarget &&
      closeOnBackdropClick &&
      canDismiss
    ) {
      onClose?.();
    }
  };

  const { width, height } = dimensions;
  const inset = 1;
  const chamfer = CHAMFER_PX;
  const polygonPoints = [
    `${chamfer},${inset}`,
    `${width - inset},${inset}`,
    `${width - inset},${height - chamfer}`,
    `${width - chamfer},${height - inset}`,
    `${inset},${height - inset}`,
    `${inset},${chamfer}`,
  ].join(' ');

  const shellClasses = [
    'fmkal-cyber-shell',
    `fmkal-cyber-shell--${maxWidth}`,
    state !== 'default' ? `fmkal-cyber-shell--${state}` : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className="fmkal-cyber-backdrop"
      onMouseDown={handleBackdropClick}
      role="presentation"
    >
      <div
        className={shellClasses}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={subtitle ? subtitleId : undefined}
        aria-label={!title ? ariaLabel : undefined}
        data-cyber-state={state}
      >
        {/* Outer glowing chamfer corner accent triangles */}
        <span
          className="fmkal-cyber-corner fmkal-cyber-corner--tl"
          aria-hidden="true"
        />
        <span
          className="fmkal-cyber-corner fmkal-cyber-corner--br"
          aria-hidden="true"
        />

        <div ref={modalRef} className="fmkal-cyber-modal">
          {/* Precision chamfered SVG glowing border */}
          <svg
            className="fmkal-cyber-frame"
            viewBox={`0 0 ${width} ${height}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <polygon
              className="fmkal-cyber-frame__stroke"
              points={polygonPoints}
            />
          </svg>

          <div className="fmkal-cyber-modal__inner">
            {(title !== undefined ||
              subtitle !== undefined ||
              headerIcon !== undefined ||
              onClose !== undefined) && (
              <header className="fmkal-cyber-modal__header">
                <div className="fmkal-cyber-modal__title-group">
                  {headerIcon !== undefined && (
                    <div
                      className="fmkal-cyber-modal__icon"
                      aria-hidden="true"
                    >
                      {headerIcon}
                    </div>
                  )}
                  <div>
                    {title !== undefined && (
                      <h2 id={titleId} className="fmkal-cyber-modal__title">
                        {title}
                      </h2>
                    )}
                    {subtitle !== undefined && (
                      <p
                        id={subtitleId}
                        className="fmkal-cyber-modal__subtitle"
                      >
                        {subtitle}
                      </p>
                    )}
                  </div>
                </div>

                {onClose !== undefined && (
                  <button
                    type="button"
                    className="fmkal-cyber-modal__close"
                    onClick={onClose}
                    disabled={!canDismiss}
                    aria-label={closeAriaLabel}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
              </header>
            )}

            <div className="fmkal-cyber-modal__body">{children}</div>

            {footer !== undefined && (
              <footer className="fmkal-cyber-modal__footer">{footer}</footer>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
