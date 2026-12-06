import { Link } from "wouter";
import type { FeedItem, Rules, TokenSummary } from "../api.ts";
import { describe, toneClass, type Tone } from "../events.ts";
import { dateTime, int, pct, time, usd } from "../format.ts";
import { step } from "../steps.ts";
import { Sparkline } from "./Sparkline.tsx";
import { TokenAvatar } from "./TokenAvatar.tsx";

// The feed as cards: one per token (all its steps together) and small ones for the bot's own news.

export type FeedGroup = { kind: "token"; address: string; items: FeedItem[] } | { kind: "system"; items: FeedItem[] };

const isSource = (i: FeedItem): boolean => i.type === "source_down" || i.type === "source_up";
const sourceOf = (i: FeedItem): string => String(i.data?.source ?? "");

/**
 * Groups newest-first events: a token's card sits where its newest event is; back-to-back
 * disconnects and reconnects of the same source become one card.
 */
export function groupFeed(items: FeedItem[]): FeedGroup[] {
  const out: FeedGroup[] = [];
  const byToken = new Map<string, FeedGroup>();
  for (const item of items) {
    if (item.address !== null) {
      const known = byToken.get(item.address);
      if (known !== undefined) {
        known.items.push(item);
        continue;
      }
      const group: FeedGroup = { kind: "token", address: item.address, items: [item] };
      byToken.set(item.address, group);
      out.push(group);
      continue;
    }
    const last = out.at(-1);
    const lastItem = last?.items[0];
    if (last?.kind === "system" && lastItem !== undefined && isSource(item) && isSource(lastItem) && sourceOf(item) === sourceOf(lastItem)) {
      last.items.push(item);
      continue;
    }
    out.push({ kind: "system", items: [item] });
  }
  return out;
}

const timeSpan = (items: FeedItem[]): string => {
  const newest = dateTime(items[0]?.at);
  const oldest = dateTime(items.at(-1)?.at);
  return newest === oldest ? newest : `${oldest} · ${newest}`;
};

type Datum = { k: string; v: string; tone?: Tone };

/** The 2–4 numbers that matter at the token's stage. */
function cardData(s: TokenSummary): Datum[] {
  const w = s.watch;
  if (w !== null) {
    const tone = (n: number | null): Tone | undefined => (n === null ? undefined : n >= 0 ? "up" : "down");
    return [
      { k: "Desde la propuesta", v: pct(w.changePct), tone: tone(w.changePct) },
      { k: "Máximo visto", v: w.peakPct === null ? "·" : w.peakPct <= 0 ? "aún no ha subido" : `${pct(w.peakPct)} a las ${time(w.peakAt)}` },
      ...(s.score === null ? [] : [{ k: "Puntuación", v: int(s.score) }]),
    ];
  }
  const data: (Datum | null)[] = [
    s.score === null ? null : { k: "Puntuación", v: int(s.score) },
    s.liquidity === null ? null : { k: "Liquidez", v: usd(s.liquidity) },
    s.top10Pct === null ? null : { k: "Top 10", v: pct(s.top10Pct, false) },
    s.topHolderPct === null || s.score !== null ? null : { k: "Mayor holder", v: pct(s.topHolderPct, false) },
    s.insiders === null || s.score === null ? null : { k: "Insiders", v: int(s.insiders) },
  ];
  return data.filter((d): d is Datum => d !== null).slice(0, 4);
}

export function TokenCard({ group, summary, limits }: { group: Extract<FeedGroup, { kind: "token" }>; summary: TokenSummary | undefined; limits: Rules["security"] | null }) {
  const first = group.items[0];
  const symbol = summary?.symbol ?? first?.symbol ?? null;
  // Oldest step first, each kind of step once.
  const steps = [...group.items].reverse().map((i) => step(i, limits));
  const unique = steps.filter((s, i) => steps.findIndex((o) => o.label === s.label) === i);
  const described = group.items.find((i) => i.type === "described");
  const said = typeof described?.data?.summary === "string" ? described.data.summary : null;
  const data = summary === undefined ? [] : cardData(summary);
  const change = summary?.watch?.changePct ?? null;

  return (
    <article className="panel flex items-start gap-3.5">
      <TokenAvatar address={group.address} symbol={symbol} image={summary?.image ?? false} size={44} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
            <Link href={`/t/${group.address}`} className="text-lg font-semibold text-accent no-underline">
              ${symbol ?? `${group.address.slice(0, 6)}…`}
            </Link>
            {summary?.name != null && summary.name !== symbol && <span className="text-mute">{summary.name}</span>}
          </div>
          <span className="num text-sm text-mute">{timeSpan(group.items)}</span>
        </div>
        <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0 text-sm">
          {unique.map((s) => (
            <li key={s.label} className={`flex items-center gap-1.5 ${toneClass[s.tone]}`}>
              <s.Icon size={16} aria-hidden="true" className="shrink-0" />
              {s.label}
            </li>
          ))}
        </ul>
        {said !== null && <p className="m-0 text-mute">«{said}»</p>}
        {data.length > 0 && (
          <div className="flex flex-wrap items-end gap-x-6 gap-y-2">
            {data.map((d) => (
              <div key={d.k} className="flex flex-col gap-0.5">
                <span className="text-xs text-mute">{d.k}</span>
                <span className={`num ${d.tone === undefined ? "" : toneClass[d.tone]}`}>{d.v}</span>
              </div>
            ))}
            {summary?.spark != null && (
              <div className="ml-auto">
                <Sparkline points={summary.spark} tone={change === null ? "mute" : change >= 0 ? "up" : "down"} label={`Precio de $${symbol ?? "?"} desde la propuesta`} />
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

const SOURCE_NAMES: Record<string, string> = { pumpportal: "PumpPortal", market: "DexScreener", rugcheck: "RugCheck", ollama: "La IA local" };

/** A bot or source event: skipped block, a source going down and back, an error. */
export function SystemCard({ items, minScore }: { items: FeedItem[]; minScore: number | null }) {
  const newest = items[0];
  if (newest === undefined) return null;
  const s = step(newest);
  let title = describe(newest).text;
  let text = describe(newest).meta;

  if (newest.type === "block_skipped") {
    const d = newest.data ?? {};
    title = `Bloque de las ${time(String(d.block ?? newest.at))} sin propuesta`;
    text =
      d.reason === "below_min"
        ? `El mejor fue ${typeof d.best === "string" ? `$${d.best}` : "ninguno"} con ${int(typeof d.score === "number" ? d.score : null)} pts${minScore === null ? "" : ` y el mínimo es ${int(minScore)}`}. Se vigila como control igualmente.`
        : d.reason === "paused"
          ? "El bot estaba en pausa."
          : text;
  }
  if (isSource(newest)) {
    const downs = items.filter((i) => i.type === "source_down");
    const name = SOURCE_NAMES[sourceOf(newest)] ?? sourceOf(newest);
    if (downs.length > 0) {
      title = newest.type === "source_up" ? `${name}: ${downs.length === 1 ? "un corte" : `${downs.length} cortes`}, ya conectado` : `${name}: desconectado`;
      text = `Cortes a las ${downs.map((d) => time(d.at)).reverse().join(", ")}.`;
    }
  }

  return (
    <article className="panel flex items-start gap-3.5">
      <span className="flex w-11 shrink-0 justify-center pt-0.5">
        <s.Icon size={20} aria-hidden="true" className={toneClass[s.tone]} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-medium">{title}</span>
          <span className="num text-sm text-mute">{timeSpan(items)}</span>
        </div>
        {text !== null && text !== "" && <p className="m-0 text-sm break-words text-mute">{text}</p>}
      </div>
    </article>
  );
}
