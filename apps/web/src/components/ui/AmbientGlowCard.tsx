import type { CSSProperties, HTMLAttributes, PointerEvent, ReactNode } from 'react';

export type AmbientGlowVariant =
  | 'silver'
  | 'cyan'
  | 'amber'
  | 'purple'
  | 'crimson'
  | 'emerald'
  | 'teal'
  | 'magenta'
  | 'blue';

export type AmbientGlowIntensity = 'subtle' | 'normal' | 'strong';
export type AmbientCardPadding = 'none' | 'sm' | 'md' | 'lg';
export type AmbientCardElement = 'div' | 'article' | 'section';

export interface AmbientGlowCardProps extends HTMLAttributes<HTMLElement> {
  readonly glow?: AmbientGlowVariant;
  readonly glowIntensity?: AmbientGlowIntensity;
  readonly interactive?: boolean;
  readonly padding?: AmbientCardPadding;
  readonly as?: AmbientCardElement;
  readonly children: ReactNode;
}

const GLOW_TOKEN_MAP: Readonly<
  Record<AmbientGlowVariant, { readonly core: string; readonly soft: string }>
> = {
  silver: {
    core: 'var(--fmkal-glow-silver)',
    soft: 'var(--fmkal-glow-silver-soft)',
  },
  cyan: {
    core: 'var(--fmkal-glow-cyan)',
    soft: 'var(--fmkal-glow-cyan-soft)',
  },
  amber: {
    core: 'var(--fmkal-glow-amber)',
    soft: 'var(--fmkal-glow-amber-soft)',
  },
  purple: {
    core: 'var(--fmkal-glow-purple)',
    soft: 'var(--fmkal-glow-purple-soft)',
  },
  crimson: {
    core: 'var(--fmkal-glow-crimson)',
    soft: 'var(--fmkal-glow-crimson-soft)',
  },
  emerald: {
    core: 'var(--fmkal-glow-emerald)',
    soft: 'var(--fmkal-glow-emerald-soft)',
  },
  teal: {
    core: 'var(--fmkal-glow-teal)',
    soft: 'var(--fmkal-glow-teal-soft)',
  },
  magenta: {
    core: 'var(--fmkal-glow-magenta)',
    soft: 'var(--fmkal-glow-magenta-soft)',
  },
  blue: {
    core: 'var(--fmkal-glow-blue)',
    soft: 'var(--fmkal-glow-blue-soft)',
  },
};

const INTENSITY_OPACITY_MAP: Readonly<Record<AmbientGlowIntensity, number>> = {
  subtle: 0.55,
  normal: 0.9,
  strong: 1,
};

type AmbientCardCssStyle = CSSProperties & {
  '--fmkal-card-glow'?: string;
  '--fmkal-card-glow-soft'?: string;
  '--fmkal-card-glow-opacity'?: number;
};

export function AmbientGlowCard({
  glow = 'silver',
  glowIntensity = 'normal',
  interactive = false,
  padding = 'md',
  as = 'div',
  className,
  style,
  onPointerMove,
  children,
  ...rest
}: AmbientGlowCardProps) {
  const glowTokens = GLOW_TOKEN_MAP[glow];
  const mergedStyle: AmbientCardCssStyle = {
    ...style,
    '--fmkal-card-glow': glowTokens.core,
    '--fmkal-card-glow-soft': glowTokens.soft,
    '--fmkal-card-glow-opacity': INTENSITY_OPACITY_MAP[glowIntensity],
  };

  const handlePointerMove = (event: PointerEvent<HTMLElement>): void => {
    if (interactive && event.pointerType === 'mouse') {
      const rect = event.currentTarget.getBoundingClientRect();
      event.currentTarget.style.setProperty('--mx', `${event.clientX - rect.left}px`);
      event.currentTarget.style.setProperty('--my', `${event.clientY - rect.top}px`);
    }
    onPointerMove?.(event);
  };

  const classes = [
    'fmkal-ambient-card',
    `fmkal-ambient-card--pad-${padding}`,
    interactive ? 'fmkal-ambient-card--interactive' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const Tag = as;

  return (
    <Tag
      className={classes}
      style={mergedStyle}
      onPointerMove={interactive || onPointerMove ? handlePointerMove : undefined}
      {...rest}
    >
      <div className="fmkal-ambient-card__content">{children}</div>
    </Tag>
  );
}
