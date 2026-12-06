import type { Funnel } from "../api.ts";
import { int } from "../format.ts";

// Today's funnel as bars, each one measured against the day's migrations.

const ROWS: { key: keyof Funnel; label: string; text: string; bar: string }[] = [
  { key: "migrations", label: "Migraciones", text: "", bar: "bg-ink" },
  { key: "drained", label: "Vaciadas", text: "text-down", bar: "bg-down" },
  { key: "candidates", label: "Candidatos", text: "", bar: "bg-ink" },
  { key: "passed", label: "Pasan seguridad", text: "text-up", bar: "bg-up" },
  { key: "rejected", label: "Rechazados", text: "text-down", bar: "bg-down" },
  { key: "proposals", label: "Propuestas", text: "text-accent", bar: "bg-accent" },
];

const plural = (n: number, one: string, many: string): string => `${int(n)} ${n === 1 ? one : many}`;

export function FunnelBars({ funnel, minScore }: { funnel: Funnel; minScore: number }) {
  const total = Math.max(1, funnel.migrations);
  const buys = funnel.buysChosen + funnel.buysOthers;
  const notes = [
    funnel.skippedBlocks > 0 && `${plural(funnel.skippedBlocks, "bloque", "bloques")} sin propuesta (nadie llegó a ${int(minScore)} pts)`,
    buys > 0 && plural(buys, "compra simulada", "compras simuladas"),
  ].filter((n): n is string => typeof n === "string");

  return (
    <section aria-label="Embudo de hoy" className="panel flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="label m-0 font-normal">Hoy, desde las 00:00</h2>
        {notes.length > 0 && <span className="text-sm text-mute">{notes.join(" · ")}</span>}
      </div>
      <div className="grid grid-cols-3 gap-4 md:grid-cols-6">
        {ROWS.map((r) => {
          const n = funnel[r.key];
          return (
            <div key={r.key} className="flex flex-col gap-1.5">
              <span className={`num text-2xl ${r.text}`}>{int(n)}</span>
              <div className="h-1.5 rounded-full bg-grid">
                <div className={`h-1.5 rounded-full ${r.bar}`} style={{ width: `${Math.max(2, (n / total) * 100)}%` }} />
              </div>
              <span className="text-sm text-mute">{r.label}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}
