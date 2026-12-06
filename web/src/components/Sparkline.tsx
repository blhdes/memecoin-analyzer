import { toneClass, type Tone } from "../events.ts";

/** A small price line, no axes: the shape of the move at a glance. `stretch` fills the width. */
export function Sparkline({ points, tone, label, stretch = false }: { points: number[]; tone: Tone; label: string; stretch?: boolean }) {
  if (points.length < 2) return null;
  const width = 160;
  const height = 40;
  const lo = Math.min(...points);
  const span = Math.max(...points) - lo || 1;
  const line = points
    .map((p, i) => `${((i * width) / (points.length - 1)).toFixed(1)},${(height - 4 - ((p - lo) / span) * (height - 8)).toFixed(1)}`)
    .join(" ");
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={stretch ? "100%" : width}
      height={height}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
      className={`block shrink-0 ${toneClass[tone]}`}
    >
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
