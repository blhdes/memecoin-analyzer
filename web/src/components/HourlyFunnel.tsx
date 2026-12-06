import { useState } from "react";
import type { FunnelHours, FunnelStage } from "../api.ts";
import { int } from "../format.ts";

// The funnel hour by hour as small multiples: one row of columns per stage, each with its own
// scale (migrations are ~20× proposals), all sharing the hour axis. Hovering an hour lights that
// column in every row and one readout lists every stage. A table view keeps every value reachable.

const STAGES: { key: FunnelStage; label: string; note: string }[] = [
  { key: "migrations", label: "Migraciones", note: "por la hora en que migraron" },
  { key: "drained", label: "Vaciadas", note: "de las migradas esa hora" },
  { key: "candidates", label: "Candidatos", note: "de las migradas esa hora" },
  { key: "passed", label: "Pasan seguridad", note: "por la hora del informe" },
  { key: "rejected", label: "Rechazados", note: "por la hora del informe" },
  { key: "proposals", label: "Propuestas", note: "enviadas a Telegram" },
  { key: "buys", label: "Compras simuladas", note: "por la hora de compra" },
];

const ROW_H = 44;
const BAR_MAX = 24; // column width cap (dataviz: never fill the slot)
const GAP = 2; // surface gap between touching columns

const hourLabel = (iso: string): string =>
  new Date(iso).toLocaleTimeString("es-ES", { timeZone: "Europe/Madrid", hour: "2-digit", minute: "2-digit" });
const dayLabel = (iso: string): string =>
  new Date(iso).toLocaleDateString("es-ES", { timeZone: "Europe/Madrid", weekday: "short", day: "numeric" });

/** A column with a 4px rounded top and a square base. */
function column(x: number, w: number, h: number, bottom: number): string {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  const top = bottom - h;
  return `M${x},${bottom} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${bottom} Z`;
}

export function HourlyFunnel({ data }: { data: FunnelHours }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const n = data.buckets.length;
  const width = 1000; // viewBox units; the SVG stretches to its container
  const slot = width / n;
  const barW = Math.min(BAR_MAX, Math.max(1, slot - GAP));
  const tickEvery = data.bucketHours === 1 ? (n > 24 ? 12 : 6) : 4; // every 6/12 h, or every day on 7 days
  const bucketName = (i: number): string => {
    const b = data.buckets[i];
    if (b === undefined) return "";
    const end = new Date(Date.parse(b.start) + data.bucketHours * 3_600_000).toISOString();
    return `${dayLabel(b.start)} ${hourLabel(b.start)}–${hourLabel(end)}`;
  };
  const hovered = hover === null ? undefined : data.buckets[hover];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-mute" aria-live="polite">
          {hovered === undefined ? (
            "Pasa por encima para ver cada hora"
          ) : (
            <>
              <span className="text-ink">{bucketName(hover ?? 0)}</span>
              {STAGES.map((s) => (
                <span key={s.key}>
                  {" · "}
                  {s.label} <span className="num text-ink">{int(hovered[s.key])}</span>
                </span>
              ))}
            </>
          )}
        </span>
        <button type="button" onClick={() => setTable(!table)} className="min-h-11 cursor-pointer text-sm text-mute underline underline-offset-4">
          {table ? "Ver gráfico" : "Ver como tabla"}
        </button>
      </div>

      {table ? (
        <div className="overflow-x-auto">
          <table className="num w-full border-collapse text-sm">
            <thead>
              <tr className="text-left text-mute">
                <th className="py-1.5 pr-4 font-normal">Hora</th>
                {STAGES.map((s) => (
                  <th key={s.key} className="py-1.5 pr-4 text-right font-normal">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.buckets.map((b, i) => (
                <tr key={b.start}>
                  <td className="py-1 pr-4 text-mute">{bucketName(i)}</td>
                  {STAGES.map((s) => (
                    <td key={s.key} className="py-1 pr-4 text-right">
                      {int(b[s.key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex flex-col gap-2" onPointerLeave={() => setHover(null)}>
          {STAGES.map((s) => {
            const values = data.buckets.map((b) => b[s.key]);
            const max = Math.max(...values);
            const total = values.reduce((a, v) => a + v, 0);
            return (
              <div key={s.key} className="grid grid-cols-[minmax(0,1fr)] gap-x-4 sm:grid-cols-[170px_minmax(0,1fr)] sm:items-end">
                <div className="flex items-baseline gap-2 sm:flex-col sm:gap-0">
                  <span className="text-sm" title={s.note}>
                    {s.label}
                  </span>
                  <span className="text-xs text-mute">
                    <span className="num">{int(total)}</span> en total{max > 0 ? ` · máx. ${int(max)}/h` : ""}
                  </span>
                </div>
                <svg viewBox={`0 0 ${width} ${ROW_H}`} preserveAspectRatio="none" className="block h-11 w-full" role="img" aria-label={`${s.label}: ${int(total)} en total, máximo ${int(max)} en una hora`}>
                  <line x1={0} x2={width} y1={ROW_H - 0.5} y2={ROW_H - 0.5} className="stroke-grid" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  {values.map((v, i) => {
                    const h = max > 0 ? (v / max) * (ROW_H - 4) : 0;
                    const x = i * slot + (slot - barW) / 2;
                    return (
                      <g key={i}>
                        {hover === i && <rect x={i * slot} y={0} width={slot} height={ROW_H} className="fill-grid" opacity={0.6} />}
                        <path d={column(x, barW, h, ROW_H - 1)} className={hover === i ? "fill-ink" : "fill-mute"} />
                        {/* The hit area is the whole slot, taller and wider than the column. */}
                        <rect x={i * slot} y={0} width={slot} height={ROW_H} fill="transparent" onPointerEnter={() => setHover(i)} />
                      </g>
                    );
                  })}
                </svg>
              </div>
            );
          })}
          <div className="grid gap-x-4 sm:grid-cols-[170px_minmax(0,1fr)]" aria-hidden="true">
            <span className="hidden sm:block" />
            <div className="relative h-5 text-xs text-mute">
              {data.buckets.map((b, i) =>
                i % tickEvery === 0 ? (
                  <span key={b.start} className="num absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${((i + 0.5) / n) * 100}%` }}>
                    {data.bucketHours === 1 ? hourLabel(b.start) : dayLabel(b.start)}
                  </span>
                ) : null,
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
