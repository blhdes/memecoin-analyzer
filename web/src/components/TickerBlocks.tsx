import type { ReactNode } from "react";
import { Link } from "wouter";
import type { TokenDetail } from "../api.ts";
import { describe, toneClass } from "../events.ts";
import { dateTime, int, pct, price, time } from "../format.ts";
import { tag } from "../theme.ts";

// The ticker page's blocks: security, score, the AI's reading, simulated entry, proposals, history.

type Row = { k: string; v: string; tone?: "up" | "down" | "accent" };

export function Block({ title, verdict, verdictTone, text, rows, children }: { title: string; verdict?: string; verdictTone?: Row["tone"]; text?: string; rows?: Row[]; children?: ReactNode }) {
  return (
    <div className="panel flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="label m-0 font-normal">{tag(title)}</h3>
        {verdict !== undefined && <span className={`text-sm font-medium ${verdictTone === undefined ? "" : toneClass[verdictTone]}`}>{verdict}</span>}
      </div>
      {text !== undefined && text !== "" && <p className="m-0">{text}</p>}
      {rows?.map((r) => (
        <div key={r.k} className="flex justify-between gap-4 text-sm">
          <span className="text-mute">{r.k}</span>
          <span className={`num text-right ${r.tone === undefined ? "" : toneClass[r.tone]}`}>{r.v}</span>
        </div>
      ))}
      {children}
    </div>
  );
}

const REASONS: Record<string, string> = {
  rugged: "marcado como rug",
  mint_authority: "puede crear más tokens",
  freeze_authority: "puede congelar carteras",
  lp_unlocked: "liquidez sin bloquear",
  creator_rug_history: "creador con rugs",
  top_holder: "un holder concentra demasiado",
  top10: "el top 10 concentra demasiado",
};

export function SecurityBlock({ a }: { a: TokenDetail["analysis"] }) {
  const s = a?.security;
  if (s === null || s === undefined) return <Block title="seguridad" text="Aún sin revisar: solo se revisan los candidatos." />;
  const g = s.signals;
  return (
    <Block
      title="seguridad"
      verdict={s.passed ? "pasa" : `rechazado: ${s.reasons.map((r) => REASONS[r] ?? r).join(", ")}`}
      verdictTone={s.passed ? "up" : "down"}
      rows={[
        { k: "LP bloqueada", v: pct(g.lpLockedPct, false) },
        { k: "Mayor holder", v: pct(g.topHolderPct, false) },
        { k: "Top 10", v: pct(g.top10Pct, false) },
        { k: "Creador · insiders", v: `${pct(g.creatorPct ?? 0, false)} · ${int(g.insiders ?? 0)}` },
        { k: "Holders", v: int(g.holders) },
        { k: "DEX pagado", v: g.dexPaid === true ? "sí" : "no" },
      ]}
    />
  );
}

const PARTS: Record<string, string> = {
  dex_paid: "DEX pagado",
  liquidity: "Liquidez",
  buy_pressure: "Presión compradora",
  holders: "Holders repartidos",
  coherent_story: "Historia coherente",
  insiders: "Insiders",
  creator_holds: "El creador aún tiene",
  wash_trading: "Volumen falso",
  copy: "Copia de otro ticker",
  other_chain: "Dice ser de otra cadena",
  impersonation: "Suplantación",
  claims_utility: "Promete utilidad",
};

export function ScoreBlock({ a }: { a: TokenDetail["analysis"] }) {
  if (a === null || a.score === null) return <Block title="puntuación" text="Sin puntuar todavía." />;
  const parts = Object.entries(a.scoreParts ?? {});
  return (
    <Block
      title="puntuación"
      verdict={`${int(a.score)} pts`}
      rows={[
        { k: "Base", v: "50" },
        ...parts.map(([k, v]) => ({ k: PARTS[k] ?? k, v: `${v > 0 ? "+" : "−"}${Math.abs(v).toLocaleString("es-ES", { minimumFractionDigits: 1 })}`, tone: v > 0 ? ("up" as const) : ("down" as const) })),
      ]}
    />
  );
}

const COHERENCE: Record<string, { v: string; tone?: Row["tone"] }> = {
  consistent: { v: "coherente", tone: "up" },
  mixed: { v: "a medias" },
  inconsistent: { v: "incoherente", tone: "down" },
};
const yesNo = (b: boolean): string => (b ? "sí" : "no");

export function NarrativeBlock({ a }: { a: TokenDetail["analysis"] }) {
  const n = a?.narrative;
  if (n === null || n === undefined) return <Block title="lectura de la IA" text="La IA aún no lo ha leído: solo lee los que pasan la seguridad." />;
  const c = COHERENCE[n.coherence] ?? { v: n.coherence };
  return (
    <Block
      title="lectura de la IA"
      verdict={c.v}
      verdictTone={c.tone}
      text={n.summary_es}
      rows={[
        { k: "Tema", v: `${n.theme.replace("_", " ")} · ${n.theme_detail}` },
        ...(n.red_flags_es !== "" ? [{ k: "Alertas", v: n.red_flags_es, tone: "down" as const }] : []),
        { k: "Promete utilidad · otra cadena · suplanta", v: `${yesNo(n.claims_utility)} · ${yesNo(n.other_chain)} · ${yesNo(n.impersonation)}` },
      ]}
    />
  );
}

const WATCH_STATUS: Record<string, { v: string; tone?: Row["tone"] }> = {
  waiting: { v: "esperando", tone: "accent" },
  bought: { v: "comprado", tone: "up" },
  no_entry: { v: "sin entrada" },
};

export function EntryBlock({ d }: { d: TokenDetail }) {
  const w = d.watches[0];
  const buy = d.buys[0];
  if (w === undefined) return <Block title="entrada simulada" text="No ha estado en ningún bloque propuesto." />;
  const s = WATCH_STATUS[w.status] ?? { v: w.status };
  return (
    <Block
      title="entrada simulada"
      verdict={s.v}
      verdictTone={s.tone}
      rows={[
        { k: w.kind === "chosen" ? "Elegido del bloque" : "Control del bloque", v: `puesto ${int(w.rank)}` },
        { k: "Precio al proponer", v: price(w.start_price_usd) },
        ...(buy !== undefined
          ? [{ k: "Compra simulada", v: `${int(buy.size_usd)} $ a ${price(buy.entry_price)} · ${dateTime(buy.bought_at)}` }]
          : [{ k: w.status === "waiting" ? "Espera hasta" : "Cerrada", v: w.status === "waiting" ? time(w.deadline) : dateTime(w.closed_at) }]),
        ...(w.whales_exited_pp !== null
          ? [{ k: "Ballenas desde la propuesta", v: `${pct(w.whales_exited_pp).replace(" %", " pp")} ${w.whales_exited_pp < 0 ? "(acumulan)" : "(salen)"}` }]
          : []),
        ...(w.status_reason !== null ? [{ k: "Motivo", v: w.status_reason }] : []),
      ]}
    />
  );
}

export function ProposalsBlock({ d }: { d: TokenDetail }) {
  if (d.proposals.length === 0) return null;
  return (
    <Block title="bloques">
      {d.proposals.map((p) => {
        const peers = p.candidates ?? [];
        const rank = peers.findIndex((c) => c.address === d.token.address) + 1;
        return (
          <div key={p.blockId} className="flex flex-col gap-1 text-sm">
            <span>
              Bloque de las {time(p.blockId)}: {p.chosen ? <span className="text-accent">propuesto con {int(p.score)} pts</span> : `puesto ${rank} de ${peers.length}`}
            </span>
            <span className="num text-mute">
              {peers.map((c, i) => (
                <span key={c.address}>
                  {i > 0 && " · "}
                  {c.address === d.token.address ? `$${c.symbol ?? "?"}` : <Link href={`/t/${c.address}`} className="text-accent no-underline">${c.symbol ?? "?"}</Link>} {int(c.score)}
                </span>
              ))}
            </span>
          </div>
        );
      })}
    </Block>
  );
}

export function HistoryBlock({ d }: { d: TokenDetail }) {
  const items = [...d.events].reverse();
  return (
    <Block title="historial">
      <div className="flex justify-between gap-4 text-sm">
        <span className="num text-mute">{dateTime(d.token.migrated_at ?? d.token.first_seen_at)}</span>
        <span className="flex-1">Migra a PumpSwap</span>
      </div>
      {items.map((e) => {
        const x = describe(e);
        return (
          <div key={e.id} className="flex justify-between gap-4 text-sm">
            <span className="num text-mute">{dateTime(e.at)}</span>
            <span className="flex-1">
              <span className={toneClass[x.tone]}>{x.label}</span>
              {x.meta !== null && <span className="text-mute"> · {x.meta}</span>}
            </span>
          </div>
        );
      })}
    </Block>
  );
}
