import type { CSSProperties } from 'react';

export interface GlassSkeletonProps {
  readonly className?: string;
  readonly style?: CSSProperties;
}

export function GlassSkeleton({ className = '', style }: GlassSkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={`fmkal-skeleton ${className}`.trim()}
      style={style}
    />
  );
}

export function GlassCardSkeletonGrid({
  count = 6,
  columnsClass = 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
  cardHeightClass = 'h-36',
}: {
  readonly count?: number;
  readonly columnsClass?: string;
  readonly cardHeightClass?: string;
}) {
  return (
    <div className={`grid ${columnsClass} gap-4`} aria-busy="true">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className={`rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-card)] p-4 flex flex-col justify-between gap-3 ${cardHeightClass}`}
        >
          <div className="flex items-center gap-3">
            <GlassSkeleton className="w-10 h-10 rounded-xl shrink-0" />
            <div className="flex-1 flex flex-col gap-2">
              <GlassSkeleton className="h-3.5 w-3/4 rounded-lg" />
              <GlassSkeleton className="h-2.5 w-1/2 rounded-lg" />
            </div>
          </div>
          <GlassSkeleton className="h-2.5 w-full rounded-lg" />
        </div>
      ))}
    </div>
  );
}
