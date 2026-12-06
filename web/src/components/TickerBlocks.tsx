import { Check, CircleDot, Minus, X } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "wouter";
import type { Rules, TokenDetail } from "../api.ts";
import { ENTRY_TOTAL, entryMet, entryRows } from "../entryRule.ts";
import { describe, toneClass, type Tone } from "../events.ts";
import { dateTime, int, pct, price, time, usd } from "../format.ts";
import { step } from "../steps.ts";
import { tag } from "../theme.ts";

// The ticker page's blocks: security, score, the AI's reading, the entry rule, blocks, history.
// Each check shows ✓ or ✗ with the measured value, and a bar when there is a limit to compare with.

export function Block({ id, title, verdict, verdictTone, children }: { id: string; title: string; verdict?: string; verdictTone?: Tone; children: ReactNode }) {
  return (
    <section id={id} className="panel flex scroll-mt-14 flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="label m-0 font-normal">{tag(title)}</h2>
        {verdict !== undefined && <span className={`text-right font-medium ${verdictTone === undefined ? "" : toneClass[verdictTone]}`}>{verdict}</span>}
      </div>
      {children}
    </section>
  );
}

type State = "ok" | "no" | "unknown";
type CheckRow = { label: string; value?: string; state: State; bar?: { fill: number; limit: string } };

function StateIcon({ state }: { state: State }) {
  const Icon = state === "ok" ? Check : state === "no" ? X : Minus;
  const color = state === "ok" ? "text-up" : state === "no" ? "text-down" : "text-mute";
  return (
    <span className="flex">
      <Icon size={16} aria-hidden="true" className={color} />
      <span className="sr-only">{state === "ok" ? "cumple" : state === "no" ? "no cumple" : "sin comprobar"}</span>
    </span>
  );
}

function Checks({ rows }: { rows: CheckRow[] }) {
  return (
    <div className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1.5 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <StateIcon state={r.state} />
          <span>{r.label}</span>
          <span className={`num text-right ${r.state === "no" ? "text-down" : ""}`}>{r.value ?? ""}</span>
          {r.bar !== undefined && (
            <div className="col-span-2 col-start-2 mb-1 flex items-center gap-2.5">
              <div className="h-1.5 flex-1 rounded-full bg-grid">
                <div className={`h-1.5 rounded-full ${r.state === "no" ? "bg-down" : "bg-up"}`} style={{ width: `${Math.min(100, Math.max(2, r.bar.fill))}%` }} />
              </div>
              <span className="text-xs text-mute">{r.bar.limit}</span>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/** Extra facts without a pass/fail: one quiet line. */
function Facts({ items, plain = false }: { items: [string, string][]; plain?: boolean }) {
  return (
    <p className="m-0 flex flex-wrap gap-x-5 gap-y-1 text-sm">
      {items.map(([k, v]) => (
        <span key={k}>
          <span className="text-mute">{k}</span> <span className={plain ? "" : "num"}>{v}</span>
        </span>
      ))}
    </p>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <p className="m-0 text-sm text-mute">{children}</p>;

export function SecurityBlock({ a, rules }: { a: TokenDetail["analysis"]; rules: Rules["security"] }) {
  const s = a?.security;
  if (s === null || s === undefined) {
    return (
      <Block id="seguridad" title="seguridad">
        <Muted>Aún sin revisar: solo se revisan los candidatos.</Muted>
      </Block>
    );
  }
  const g = s.signals;
  const failed = (r: string): State => (s.reasons.includes(r) ? "no" : "ok");
  const lp = g.lpLockedPct ?? null;
  const share = (v: number | null | undefined, reason: string, max: number, label: string): CheckRow => ({
    label,
    value: pct(v, false),
    state: v === null || v === undefined ? "unknown" : failed(reason),
    bar: v === null || v === undefined ? undefined : { fill: (v / max) * 100, limit: `máx. ${int(max)} %` },
  });
  const rows: CheckRow[] = [
    { label: "RugCheck no lo marca como rug", state: failed("rugged") },
    { label: "El creador no puede crear más tokens", state: failed("mint_authority") },
    { label: "Ni congelar carteras", state: failed("freeze_authority") },
    { label: "El creador no tiene rugs anteriores", state: failed("creator_rug_history") },
    {
      label: "Liquidez bloqueada",
      value: pct(lp, false),
      state: lp === null ? "unknown" : failed("lp_unlocked"),
      bar: lp === null ? undefined : { fill: lp, limit: `mín. ${int(rules.min_lp_locked_pct)} %` },
    },
    share(g.topHolderPct, "top_holder", rules.max_top_holder_pct, "Mayor holder"),
    share(g.top10Pct, "top10", rules.max_top10_pct, "Top 10"),
  ];
  return (
    <Block id="seguridad" title="seguridad" verdict={s.passed ? "pasa todo" : `no pasa ${s.reasons.length === 1 ? "1 control" : `${s.reasons.length} controles`}`} verdictTone={s.passed ? "up" : "down"}>
      <Checks rows={rows} />
      <Facts
        items={[
          ["Holders", int(g.holders)],
          ["Insiders", int(g.insiders ?? 0)],
          ["El creador tiene", pct(g.creatorPct ?? 0, false)],
          ["DEX pagado", g.dexPaid === true ? "sí" : "no"],
          ["Riesgo RugCheck", g.rugcheckScore === undefined ? "·" : `${int(g.rugcheckScore)} de 100`],
        ]}
      />
    </Block>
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
const POSITIVE = ["dex_paid", "liquidity", "buy_pressure", "holders", "coherent_story"];
const points = (v: number): string => Math.abs(v).toLocaleString("es-ES", { maximumFractionDigits: 1 });

export function ScoreBlock({ a, weights }: { a: TokenDetail["analysis"]; weights: Record<string, number> }) {
  if (a === null || a.score === null) {
    return (
      <Block id="puntuacion" title="puntuación">
        <Muted>Sin puntuar todavía: solo se puntúan los que pasan la seguridad.</Muted>
      </Block>
    );
  }
  const parts = Object.entries(a.scoreParts ?? {});
  const rows = [
    { k: "Base", v: weights.base ?? 50, fill: 100, tone: "mute" as Tone },
    ...parts.map(([k, v]) => ({ k, v, fill: (Math.abs(v) / Math.abs(weights[k] ?? 10)) * 100, tone: (v >= 0 ? "up" : "down") as Tone })),
  ];
  const room = POSITIVE.map((k) => ({ k, left: (weights[k] ?? 0) - (a.scoreParts?.[k] ?? 0) }))
    .filter((r) => r.left >= 1)
    .sort((x, y) => y.left - x.left);
  const bar: Record<Tone, string> = { mute: "bg-mute", up: "bg-up", down: "bg-down", accent: "bg-accent" };

  return (
    <Block id="puntuacion" title="puntuación" verdict={`${int(a.score)} pts`}>
      <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_3.5rem] items-center gap-x-2.5 gap-y-2 text-sm">
        {rows.map((r) => (
          <div key={r.k} className="contents">
            <span className="text-mute">{PARTS[r.k] ?? r.k}</span>
            <div className="h-2.5 rounded-full bg-grid">
              <div className={`h-2.5 rounded-full ${bar[r.tone]}`} style={{ width: `${Math.min(100, Math.max(2, r.fill))}%` }} />
            </div>
            <span className={`num text-right ${toneClass[r.tone] === "text-mute" ? "" : toneClass[r.tone]}`}>
              {r.k === "Base" ? int(r.v) : `${r.v >= 0 ? "+" : "−"}${points(r.v)}`}
            </span>
          </div>
        ))}
      </div>
      {room.length > 0 && <Muted>Podría sumar más con: {room.map((r) => `${(PARTS[r.k] ?? r.k).toLowerCase()} (+${points(r.left)})`).join(", ")}.</Muted>}
    </Block>
  );
}

const COHERENCE: Record<string, { v: string; tone?: Tone }> = {
  consistent: { v: "historia coherente", tone: "up" },
  mixed: { v: "historia a medias" },
  inconsistent: { v: "historia incoherente", tone: "down" },
};

export function NarrativeBlock({ a }: { a: TokenDetail["analysis"] }) {
  const n = a?.narrative;
  if (n === null || n === undefined) {
    return (
      <Block id="ia" title="lectura de la IA">
        <Muted>La IA aún no lo ha leído: solo lee los que pasan la seguridad.</Muted>
      </Block>
    );
  }
  const c = COHERENCE[n.coherence] ?? { v: n.coherence };
  return (
    <Block id="ia" title="lectura de la IA" verdict={c.v} verdictTone={c.tone}>
      <p className="m-0">{n.summary_es}</p>
      <Facts plain items={[["Tema", `${n.theme.replace("_", " ")} · ${n.theme_detail}`]]} />
      <Checks
        rows={[
          ...(n.red_flags_es !== "" ? [{ label: n.red_flags_es, state: "no" as const }] : []),
          { label: "No promete utilidad", state: n.claims_utility ? "no" : "ok" },
          { label: "No dice ser de otra cadena", state: n.other_chain ? "no" : "ok" },
          { label: "No suplanta a nadie", state: n.impersonation ? "no" : "ok" },
        ]}
      />
    </Block>
  );
}

const NO_ENTRY: Record<string, string> = { timeout: "se acabó el tiempo de espera", drained: "le retiraron la liquidez" };

export function EntryBlock({ d }: { d: TokenDetail }) {
  const w = d.watches[0];
  if (w === undefined) {
    return (
      <Block id="entrada" title="regla de entrada">
        <Muted>No ha estado en ningún bloque propuesto.</Muted>
      </Block>
    );
  }
  const buy = d.buys[0];
  const holders = { holdersAt: w.holders_at, lastBigSellAt: w.last_big_sell_at };
  const met = entryMet(w.lastCheck, holders, d.rules.entry);
  const verdict =
    w.status === "waiting"
      ? { v: `esperando · cumple ${met} de ${ENTRY_TOTAL}`, tone: "accent" as Tone }
      : w.status === "bought"
        ? { v: "comprado", tone: "up" as Tone }
        : { v: "sin entrada", tone: "mute" as Tone };
  const role = w.kind === "chosen" ? "Elegido" : `Control, puesto ${int(w.rank)},`;
  const whales = w.whales_exited_pp;

  return (
    <Block id="entrada" title="regla de entrada" verdict={verdict.v} verdictTone={verdict.tone}>
      {w.lastCheck !== null ? <Checks rows={entryRows(w.lastCheck, holders, d.rules.entry)} /> : <Muted>Aún sin comprobar.</Muted>}
      <Muted>
        {role} del bloque de las {time(w.block_id)} · precio al proponer {price(w.start_price_usd)}
        {w.status === "waiting" && ` · comprobado a las ${time(w.lastCheck?.at)} · espera hasta las ${time(w.deadline)}`}
        {w.status === "no_entry" && ` · cerrada a las ${time(w.closed_at)}: ${NO_ENTRY[w.status_reason ?? ""] ?? w.status_reason ?? ""}`}
      </Muted>
      {buy !== undefined && (
        <Muted>
          Compra simulada de {usd(buy.size_usd)} a {price(buy.entry_price)} el {dateTime(buy.bought_at)}
        </Muted>
      )}
      {whales !== null && (
        <Muted>
          Ballenas desde la propuesta: {pct(whales).replace(" %", " pp")} {whales < 0 ? "(acumulan)" : whales > 0 ? "(salen)" : ""}
        </Muted>
      )}
    </Block>
  );
}

export function ProposalsBlock({ d }: { d: TokenDetail }) {
  if (d.proposals.length === 0) return null;
  return (
    <Block id="bloques" title="bloques">
      {d.proposals.map((p) => {
        const peers = p.candidates ?? [];
        const rank = peers.findIndex((c) => c.address === d.token.address) + 1;
        return (
          <div key={p.blockId} className="flex flex-col gap-1">
            <span>
              Bloque de las {time(p.blockId)}: {p.chosen ? <span className="text-accent">elegido con {int(p.score)} pts</span> : `puesto ${rank} de ${peers.length}`}
            </span>
            <span className="num text-sm text-mute">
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
    <Block id="historial" title="historial">
      <div className="grid grid-cols-[auto_16px_minmax(0,1fr)] items-start gap-x-2.5 gap-y-2 text-sm">
        <span className="num text-mute">{dateTime(d.token.migrated_at ?? d.token.first_seen_at)}</span>
        <CircleDot size={16} aria-hidden="true" className="mt-0.5 text-mute" />
        <span>Migra a PumpSwap</span>
        {items.map((e) => {
          const s = step(e, d.rules.security);
          const meta = describe(e).meta;
          return (
            <div key={e.id} className="contents">
              <span className="num text-mute">{dateTime(e.at)}</span>
              <s.Icon size={16} aria-hidden="true" className={`mt-0.5 ${toneClass[s.tone]}`} />
              <span>
                <span className={toneClass[s.tone] === "text-mute" ? "" : toneClass[s.tone]}>{s.label}</span>
                {meta !== null && e.type !== "rejected" && <span className="text-mute"> · {meta}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </Block>
  );
}
