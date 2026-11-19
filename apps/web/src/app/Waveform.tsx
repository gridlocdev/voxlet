import { useMemo } from 'preact/hooks';
import { peakBars } from './waveBars.ts';

/** A memo's waveform as bars; `progress` (0–1) colours the part already played. */
export function Waveform({
  peaks,
  bars,
  progress = 0,
  class: className,
}: {
  readonly peaks: string;
  readonly bars: number;
  readonly progress?: number;
  readonly class?: string;
}) {
  const heights = useMemo(() => peakBars(peaks, bars), [peaks, bars]);
  const width = bars * 3;
  return (
    <svg
      class={`vx-wave${className ? ` ${className}` : ''}`}
      viewBox={`0 0 ${width} 32`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {heights.length === 0 ? (
        <rect x="0" y="15.5" width={width} height="1" class="vx-wave-rest" />
      ) : (
        heights.map((h, i) => {
          const height = Math.max(1, h * 30);
          return (
            <rect
              key={i}
              x={i * 3}
              y={16 - height / 2}
              width="2"
              height={height}
              rx="1"
              class={i / bars < progress ? 'vx-wave-played' : 'vx-wave-rest'}
            />
          );
        })
      )}
    </svg>
  );
}
