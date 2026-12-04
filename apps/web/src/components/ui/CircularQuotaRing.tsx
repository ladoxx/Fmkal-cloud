import type { CSSProperties } from 'react';

export interface CircularQuotaRingProps {
  /** Bytes currently used */
  readonly usedBytes: number;
  /** Maximum quota in bytes, or null for unlimited (e.g. Super Admin) */
  readonly quotaBytes: number | null;
  /** Ring outer diameter in pixels (default: 44) */
  readonly size?: number;
  /** Stroke thickness in pixels (default: 3.5) */
  readonly strokeWidth?: number;
  /** Pre-formatted center text provided by caller/i18n (e.g. "68%" or "∞") */
  readonly centerLabel?: string;
  /** Required accessible label from i18n */
  readonly ariaLabel: string;
  /** Optional tooltip text from i18n */
  readonly title?: string;
  /** Optional click handler to open storage details */
  readonly onClick?: () => void;
  readonly className?: string;
}

function clampRatio(usedBytes: number, quotaBytes: number | null): number {
  if (quotaBytes === null) {
    return 1;
  }
  if (quotaBytes <= 0 || usedBytes <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, usedBytes / quotaBytes));
}

function getStrokeColorToken(
  ratio: number,
  isUnlimited: boolean,
): string {
  if (isUnlimited) {
    return 'var(--fmkal-accent-emerald)';
  }
  if (ratio >= 0.95) {
    return 'var(--fmkal-accent-danger)';
  }
  if (ratio >= 0.8) {
    return 'var(--fmkal-accent-warning)';
  }
  return 'var(--fmkal-accent-electric)';
}

export function CircularQuotaRing({
  usedBytes,
  quotaBytes,
  size = 44,
  strokeWidth = 3.5,
  centerLabel,
  ariaLabel,
  title,
  onClick,
  className,
}: CircularQuotaRingProps) {
  const isUnlimited = quotaBytes === null;
  const ratio = clampRatio(usedBytes, quotaBytes);
  const radius = Math.max(1, (size - strokeWidth) / 2);
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);
  const strokeColor = getStrokeColorToken(ratio, isUnlimited);

  const percentageNow = Math.round(ratio * 100);
  const rootClasses = [
    'fmkal-quota-ring',
    onClick ? 'fmkal-quota-ring--clickable' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const progressStyle: CSSProperties = {
    stroke: strokeColor,
    filter: `drop-shadow(0 0 6px ${strokeColor})`,
  };

  const svgContent = (
    <>
      <svg
        className="fmkal-quota-ring__svg"
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden="true"
      >
        <circle
          className="fmkal-quota-ring__track"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={strokeWidth}
        />
        <circle
          className="fmkal-quota-ring__progress"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={strokeWidth}
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          style={progressStyle}
        />
      </svg>
      {centerLabel !== undefined && (
        <span className="fmkal-quota-ring__label" aria-hidden="true">
          {centerLabel}
        </span>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        className={rootClasses}
        style={{ width: size, height: size }}
        onClick={onClick}
        aria-label={ariaLabel}
        title={title ?? ariaLabel}
      >
        {svgContent}
      </button>
    );
  }

  return (
    <div
      className={rootClasses}
      style={{ width: size, height: size }}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={isUnlimited ? undefined : percentageNow}
      title={title ?? ariaLabel}
    >
      {svgContent}
    </div>
  );
}
