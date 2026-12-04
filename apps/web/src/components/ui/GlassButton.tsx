import { Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type GlassButtonVariant =
  | 'primary'
  | 'glass'
  | 'ghost'
  | 'danger'
  | 'emerald';

export type GlassButtonSize = 'sm' | 'md' | 'lg';

export interface GlassButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: GlassButtonVariant;
  readonly size?: GlassButtonSize;
  readonly loading?: boolean;
  readonly fullWidth?: boolean;
  readonly leftIcon?: ReactNode;
  readonly rightIcon?: ReactNode;
}

export function GlassButton({
  variant = 'glass',
  size = 'md',
  loading = false,
  fullWidth = false,
  leftIcon,
  rightIcon,
  disabled,
  type = 'button',
  className,
  children,
  ...rest
}: GlassButtonProps) {
  const isDisabled = Boolean(disabled || loading);

  const classes = [
    'fmkal-btn',
    `fmkal-btn--${variant}`,
    `fmkal-btn--${size}`,
    fullWidth ? 'fmkal-btn--full' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type={type}
      className={classes}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (
        <Loader2
          className="fmkal-btn__spinner"
          size={size === 'sm' ? 14 : 16}
          aria-hidden="true"
        />
      ) : (
        leftIcon
      )}
      {children}
      {!loading && rightIcon}
    </button>
  );
}
