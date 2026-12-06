import { Link } from "wouter";
import type { Rules, TokenSummary } from "../api.ts";
import { ENTRY_TOTAL, entryMet } from "../entryRule.ts";
import { int, pct, time } from "../format.ts";
import { Sparkline } from "./Sparkline.tsx";
import { TokenAvatar } from "./TokenAvatar.tsx";

// Tokens waiting for the entry rule, and those bought in the last 24 hours.

function WatchCard({ s, rules }: { s: TokenSummary; rules: Rules["entry"] | null }) {
  const w = s.watch;
  if (w === null) return null;
  const bought = w.status === "bought" && w.entryPrice !== null;
  const change = bought && w.entryPrice !== null && s.price !== null ? (s.price / w.entryPrice - 1) * 100 : w.changePct;
  const tone = change === null ? "mute" : change >= 0 ? "up" : "down";
  const role = bought ? "comprado" : w.kind === "chosen" ? "elegido" : `control, puesto ${int(w.rank)}`;
  const note = bought
    ? `Desde la compra simulada de las ${time(w.boughtAt)}`
    : rules === null
      ? `Espera hasta las ${time(w.deadline)}`
      : `Regla ${entryMet(w.lastCheck, w, rules)} de ${ENTRY_TOTAL} · espera hasta las ${time(w.deadline)}`;

  return (
    <Link href={`/t/${s.address}`} className="panel flex flex-col gap-2.5 no-underline">
      <div className="flex items-center gap-2.5">
        <TokenAvatar address={s.address} symbol={s.symbol} image={s.image} size={32} />
        <span className="font-semibold">${s.symbol ?? "?"}</span>
        <span className="text-sm text-mute">{role}</span>
        <span className={`num ml-auto ${tone === "up" ? "text-up" : tone === "down" ? "text-down" : "text-mute"}`}>{pct(change)}</span>
      </div>
      {s.spark !== null && <Sparkline points={s.spark} tone={tone} label={`Precio de $${s.symbol ?? "?"} desde la propuesta`} stretch />}
      <span className="text-sm text-mute">{note}</span>
    </Link>
  );
}

export function Watching({ items, rules, className }: { items: TokenSummary[] | null; rules: Rules["entry"] | null; className: string }) {
  if (items === null) return null;
  return (
    <aside aria-label="En seguimiento" className={`flex flex-col gap-(--gap) ${className}`}>
      <div className="flex items-baseline justify-between gap-3 py-2">
        <h2 className="label m-0 font-normal">En seguimiento · {int(items.length)}</h2>
        <span className="text-xs text-mute">cambio desde la propuesta</span>
      </div>
      {items.length === 0 && <p className="m-0 text-sm text-mute">Nada esperando entrada ahora mismo.</p>}
      {items.map((s) => (
        <WatchCard key={s.address} s={s} rules={rules} />
      ))}
    </aside>
  );
}
