import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import type { AmbientGlowVariant } from './AmbientGlowCard';
import { CircularQuotaRing } from './CircularQuotaRing';

export interface FloatingDockNavItem {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly badgeCount?: number;
  readonly disabled?: boolean;
  readonly dividerBefore?: boolean;
}

export interface FloatingDockQuickDot {
  readonly id: string;
  readonly label: string;
  readonly color: AmbientGlowVariant;
  readonly active?: boolean;
  readonly onClick: () => void;
}

export interface FloatingDockQuotaProps {
  readonly usedBytes: number;
  readonly quotaBytes: number | null;
  readonly centerLabel?: string;
  readonly ariaLabel: string;
  readonly tooltip?: string;
  readonly onClick?: () => void;
}

export interface FloatingDockUserProps {
  readonly displayName: string;
  readonly initials: string;
  readonly avatarUrl?: string | null;
  readonly isOnline?: boolean;
  readonly ariaLabel: string;
  readonly onClick?: () => void;
}

export interface FloatingGlassDockProps {
  readonly items: readonly FloatingDockNavItem[];
  readonly activeItemId: string;
  readonly onSelectItem: (itemId: string) => void;
  readonly quickDots?: readonly FloatingDockQuickDot[];
  readonly quota?: FloatingDockQuotaProps;
  readonly user?: FloatingDockUserProps;
  readonly brandSlot?: ReactNode;
  readonly expanded?: boolean;
  readonly defaultExpanded?: boolean;
  readonly onExpandedChange?: (expanded: boolean) => void;
  /** Enables Ctrl+B / Cmd+B shortcut to toggle compact/expanded dock (default: true) */
  readonly enableKeyboardShortcut?: boolean;
  /** Automatically expands the dock when hovered with a mouse pointer (default: true) */
  readonly expandOnHover?: boolean;
  readonly navAriaLabel: string;
  readonly toggleExpandAriaLabel: string;
  readonly quickDotsAriaLabel?: string;
  readonly className?: string;
}

const DOT_TOKEN_MAP: Readonly<
  Record<AmbientGlowVariant, { readonly color: string; readonly glow: string }>
> = {
  silver: {
    color: 'var(--fmkal-glow-silver)',
    glow: 'var(--fmkal-glow-silver-soft)',
  },
  cyan: { color: 'var(--fmkal-glow-cyan)', glow: 'var(--fmkal-glow-cyan-soft)' },
  amber: {
    color: 'var(--fmkal-glow-amber)',
    glow: 'var(--fmkal-glow-amber-soft)',
  },
  purple: {
    color: 'var(--fmkal-glow-purple)',
    glow: 'var(--fmkal-glow-purple-soft)',
  },
  crimson: {
    color: 'var(--fmkal-glow-crimson)',
    glow: 'var(--fmkal-glow-crimson-soft)',
  },
  emerald: {
    color: 'var(--fmkal-glow-emerald)',
    glow: 'var(--fmkal-glow-emerald-soft)',
  },
  teal: { color: 'var(--fmkal-glow-teal)', glow: 'var(--fmkal-glow-teal-soft)' },
  magenta: {
    color: 'var(--fmkal-glow-magenta)',
    glow: 'var(--fmkal-glow-magenta-soft)',
  },
  blue: { color: 'var(--fmkal-glow-blue)', glow: 'var(--fmkal-glow-blue-soft)' },
};

type QuickDotStyle = CSSProperties & {
  '--fmkal-dot-color'?: string;
  '--fmkal-dot-glow'?: string;
};

function isRichTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return Boolean(target.closest('[contenteditable="true"]'));
}

export function FloatingGlassDock({
  items,
  activeItemId,
  onSelectItem,
  quickDots,
  quota,
  user,
  brandSlot,
  expanded: controlledExpanded,
  defaultExpanded = false,
  onExpandedChange,
  enableKeyboardShortcut = true,
  expandOnHover = true,
  navAriaLabel,
  toggleExpandAriaLabel,
  quickDotsAriaLabel,
  className,
}: FloatingGlassDockProps) {
  const [uncontrolledExpanded, setUncontrolledExpanded] =
    useState<boolean>(defaultExpanded);
  const [hoverExpanded, setHoverExpanded] = useState<boolean>(false);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const [tooltip, setTooltip] = useState<{
    readonly label: string;
    readonly top: number;
    readonly left: number;
  } | null>(null);

  const pinnedExpanded =
    controlledExpanded !== undefined ? controlledExpanded : uncontrolledExpanded;
  const isExpanded = pinnedExpanded || hoverExpanded;

  const clearHoverTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearHoverTimer();
    };
  }, [clearHoverTimer]);

  const handleDockPointerEnter = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!expandOnHover || event.pointerType !== 'mouse') {
        return;
      }
      clearHoverTimer();
      setHoverExpanded(true);
    },
    [clearHoverTimer, expandOnHover],
  );

  const handleDockPointerLeave = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!expandOnHover || event.pointerType !== 'mouse') {
        return;
      }
      clearHoverTimer();
      hoverCloseTimerRef.current = window.setTimeout(() => {
        setHoverExpanded(false);
        hoverCloseTimerRef.current = null;
      }, 140);
    },
    [clearHoverTimer, expandOnHover],
  );

  const showItemTooltip = (label: string, el: HTMLElement): void => {
    if (isExpanded) {
      return;
    }
    const rect = el.getBoundingClientRect();
    setTooltip({
      label,
      top: rect.top + rect.height / 2,
      left: rect.right + 12,
    });
  };

  const hideItemTooltip = (): void => {
    setTooltip(null);
  };

  useEffect(() => {
    if (isExpanded) {
      setTooltip(null);
    }
  }, [isExpanded]);

  const toggleExpanded = useCallback(() => {
    const next = !pinnedExpanded;
    clearHoverTimer();
    if (!next) {
      setHoverExpanded(false);
    }
    if (controlledExpanded === undefined) {
      setUncontrolledExpanded(next);
    }
    onExpandedChange?.(next);
  }, [clearHoverTimer, controlledExpanded, onExpandedChange, pinnedExpanded]);

  useEffect(() => {
    if (!enableKeyboardShortcut) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'b' &&
        !isRichTextTarget(event.target)
      ) {
        event.preventDefault();
        toggleExpanded();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enableKeyboardShortcut, toggleExpanded]);

  const dockClasses = [
    'fmkal-dock',
    isExpanded ? 'fmkal-dock--expanded' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <aside
      className={dockClasses}
      aria-label={navAriaLabel}
      onPointerEnter={handleDockPointerEnter}
      onPointerLeave={handleDockPointerLeave}
    >
      <div className="fmkal-dock__section fmkal-dock__main">
        {brandSlot !== undefined && <div>{brandSlot}</div>}

        <button
          type="button"
          className="fmkal-dock__toggle shrink-0"
          onClick={toggleExpanded}
          aria-label={toggleExpandAriaLabel}
          aria-expanded={isExpanded}
          title={toggleExpandAriaLabel}
        >
          {isExpanded ? (
            <PanelLeftClose size={16} aria-hidden="true" />
          ) : (
            <PanelLeftOpen size={16} aria-hidden="true" />
          )}
        </button>

        <nav className="fmkal-dock__section fmkal-dock__nav" aria-label={navAriaLabel}>
          {items.map((item) => {
            const isActive = item.id === activeItemId;
            const itemClasses = [
              'fmkal-dock__item',
              isActive ? 'fmkal-dock__item--active' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <Fragment key={item.id}>
                {item.dividerBefore && (
                  <div className="fmkal-dock__group-divider" role="separator" />
                )}
                <button
                  type="button"
                  className={itemClasses}
                  disabled={item.disabled}
                  onClick={() => onSelectItem(item.id)}
                  onMouseEnter={(e) => showItemTooltip(item.label, e.currentTarget)}
                  onMouseLeave={hideItemTooltip}
                  onFocus={(e) => showItemTooltip(item.label, e.currentTarget)}
                  onBlur={hideItemTooltip}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={isExpanded ? undefined : item.label}
                >
                  {isActive && (
                    <span
                      className="fmkal-dock__active-indicator"
                      aria-hidden="true"
                    />
                  )}
                  <span className="fmkal-dock__item-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  {isExpanded && (
                    <span className="fmkal-dock__item-label">{item.label}</span>
                  )}
                  {isExpanded &&
                    item.badgeCount !== undefined &&
                    item.badgeCount > 0 && (
                      <span className="fmkal-dock__badge">{item.badgeCount}</span>
                    )}
                </button>
              </Fragment>
            );
          })}
        </nav>
        {!isExpanded && tooltip && (
          <div
            role="tooltip"
            className="fmkal-dock__tooltip"
            style={{ top: tooltip.top, left: tooltip.left }}
          >
            {tooltip.label}
          </div>
        )}
      </div>

      {quickDots !== undefined && quickDots.length > 0 && (
        <>
          <div className="fmkal-dock__divider" role="separator" />
          <div
            className="fmkal-dock__dots"
            role="group"
            aria-label={quickDotsAriaLabel}
          >
            {quickDots.map((dot) => {
              const tokens = DOT_TOKEN_MAP[dot.color];
              const swatchStyle: QuickDotStyle = {
                '--fmkal-dot-color': tokens.color,
                '--fmkal-dot-glow': tokens.glow,
              };
              const dotClasses = [
                'fmkal-dock__dot-btn',
                dot.active ? 'fmkal-dock__dot-btn--active' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <button
                  key={dot.id}
                  type="button"
                  className={dotClasses}
                  onClick={dot.onClick}
                  aria-label={isExpanded ? undefined : dot.label}
                  aria-pressed={dot.active}
                  title={isExpanded ? undefined : dot.label}
                >
                  <span
                    className="fmkal-dock__dot-swatch"
                    style={swatchStyle}
                    aria-hidden="true"
                  />
                  {isExpanded && (
                    <span className="fmkal-dock__item-label">{dot.label}</span>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}

      {(quota !== undefined || user !== undefined) && (
        <>
          <div className="fmkal-dock__divider" role="separator" />
          <div className="fmkal-dock__footer">
            {quota !== undefined && (
              <CircularQuotaRing
                usedBytes={quota.usedBytes}
                quotaBytes={quota.quotaBytes}
                centerLabel={quota.centerLabel}
                ariaLabel={quota.ariaLabel}
                title={quota.tooltip}
                onClick={quota.onClick}
              />
            )}

            {user !== undefined && (
              <button
                type="button"
                className="fmkal-dock__avatar-btn"
                onClick={user.onClick}
                aria-label={user.ariaLabel}
                title={user.displayName}
              >
                <span className="fmkal-dock__avatar-wrap">
                  {user.avatarUrl ? (
                    <img
                      className="fmkal-dock__avatar-img"
                      src={user.avatarUrl}
                      alt={user.displayName}
                    />
                  ) : (
                    <span aria-hidden="true">{user.initials}</span>
                  )}
                  {user.isOnline !== false && (
                    <span
                      className="fmkal-dock__online-dot"
                      aria-hidden="true"
                    />
                  )}
                </span>
                {isExpanded && (
                  <span className="fmkal-dock__item-label">
                    {user.displayName}
                  </span>
                )}
              </button>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
