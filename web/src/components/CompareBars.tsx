import { useState } from "react";
import type { GroupStats } from "../api.ts";
import { int, minutes, pct } from "../format.ts";

// One comparison of the daily briefing as horizontal bars, emphasis form: the group the question
// is about in the accent, the rest in gray, every row named (identity never rests on color). Bars
// grow from zero, so negative results point left. Hover or focus a row for all its numbers.

export type Metric = "medianPeakPct" | "reached50Pct" | "meanHorizonPnlPct";
export type CompareRow = { label: string; stats: GroupStats; focus?: boolean };

const FEW = 30; // below this, the briefing also says "pocos datos"
const BAR_H = 20;

export const METRICS: Metric[] = ["medianPeakPct", "reached50Pct", "meanHorizonPnlPct"];

export const METRIC_TEXT: Record<Metric, { label: string; signed: boolean }> = {
  medianPeakPct: { label: "Máximo mediano", signed: true },
  reached50Pct: { label: "Llegan a +50 %", signed: false },
  meanHorizonPnlPct: { label: "Resultado medio al final del horizonte", signed: true },
};

function details(s: GroupStats): string {
  return [
    `máximo mediano ${pct(s.medianPeakPct)}`,
    `llegan a +50 % ${pct(s.reached50Pct, false)}`,
    `a +100 % ${pct(s.reached100Pct, false)}`,
    `resultado medio ${pct(s.meanHorizonPnlPct)}`,
    s.medianMinutesToPeak !== undefined ? `pico a los ${minutes(s.medianMinutesToPeak)}` : null,
  ]
    .filter((x) => x !== null)
    .join(" · ");
}

export function CompareBars({ rows, metric }: { rows: CompareRow[]; metric: Metric }) {
  const [active, setActive] = useState<number | null>(null);
  const values = rows.map((r) => (r.stats.n > 0 ? (r.stats[metric] ?? null) : null));
  const known = values.filter((v): v is number => v !== null);
  const lo = Math.min(0, ...known);
  const hi = Math.max(0, ...known, metric === "reached50Pct" ? 100 : 1);
  const span = hi - lo || 1;
  const zero = ((0 - lo) / span) * 100; // where the baseline sits, in % of the track
  const { signed } = METRIC_TEXT[metric];
  const activeRow = active === null ? undefined : rows[active];
  if (rows.every((r) => r.stats.n === 0)) {
    return <p className="m-0 text-sm text-mute">Sin datos todavía: hacen falta compras que hayan cumplido su horizonte.</p>;
  }

  return (
    <div className="flex flex-col gap-2.5">
      {rows.map((r, i) => {
        const v = values[i] ?? null;
        const left = v === null ? zero : v >= 0 ? zero : ((v - lo) / span) * 100;
        const w = v === null ? 0 : (Math.abs(v) / span) * 100;
        return (
          <div
            key={r.label}
            tabIndex={0}
            onPointerEnter={() => setActive(i)}
            onPointerLeave={() => setActive(null)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            aria-label={`${r.label}: ${r.stats.n === 0 ? "sin datos" : `${pct(v, signed)}, ${int(r.stats.n)} casos`}`}
            className="grid grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-1 rounded-(--radius) outline-offset-4 sm:grid-cols-[minmax(0,230px)_minmax(0,1fr)_76px] sm:items-center"
          >
            <span className="flex items-baseline justify-between gap-2 text-sm sm:block">
              <span>
                <span className={r.focus === true ? "font-medium" : ""}>{r.label}</span>
                <span className="num ml-2 text-xs text-mute">n {int(r.stats.n)}</span>
              </span>
              <span className="num sm:hidden">{v === null ? "·" : pct(v, signed)}</span>
            </span>
            <div className="relative h-5">
              <span aria-hidden="true" className="absolute top-0 h-5 w-px bg-grid" style={{ left: `${zero}%` }} />
              {v !== null && (
                <span
                  aria-hidden="true"
                  className={`absolute top-0 ${r.focus === true ? "bg-accent" : "bg-mute"} ${active === i ? "opacity-100" : "opacity-90"}`}
                  style={{
                    left: `${left}%`,
                    width: `max(2px, ${w}%)`,
                    height: BAR_H,
                    // 4px rounded at the data end, square at the baseline
                    borderRadius: v >= 0 ? "0 4px 4px 0" : "4px 0 0 4px",
                  }}
                />
              )}
              {v === null && <span className="absolute top-0 text-xs text-mute" style={{ left: `calc(${zero}% + 6px)` }}>sin datos</span>}
            </div>
            <span className="num hidden text-right text-sm sm:block">{v === null ? "·" : pct(v, signed)}</span>
          </div>
        );
      })}
      <p className="m-0 min-h-10 text-xs text-mute" aria-live="polite">
        {activeRow === undefined
          ? rows.some((r) => r.stats.n > 0 && r.stats.n < FEW)
            ? `Pocos datos: con menos de ${FEW} casos por grupo las diferencias pueden ser azar.`
            : ""
          : activeRow.stats.n === 0
            ? `${activeRow.label}: sin casos todavía.`
            : `${activeRow.label} (${int(activeRow.stats.n)}): ${details(activeRow.stats)}`}
      </p>
    </div>
  );
}
