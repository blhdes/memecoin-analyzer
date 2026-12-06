import { useEffect, useState } from "react";
import { Link } from "wouter";
import { api, type BlockCandidate, type BlockItem, type BlocksAnswer, type BlocksQuery } from "../api.ts";
import { signTone, Tabs } from "../components/Tabs.tsx";
import { TokenAvatar } from "../components/TokenAvatar.tsx";
import { dateTime, int, pct, time } from "../format.ts";

// Every closed 30-min block: who was sent (or why nothing was), every ranked candidate with its
// score, and how each price moved after the block closed. The question it answers: did the
// algorithm pick the one that went up most?

const BLOCK_MS = 30 * 60_000;
const SKIP: Record<string, string> = { below_min: "ninguno llegó a la puntuación mínima", paused: "el bot estaba en pausa" };
const WATCH: Record<string, string> = { bought: "comprado", no_entry: "sin entrada", waiting: "esperando" };
const PERIOD: { id: BlocksQuery["period"]; label: string }[] = [
  { id: "24h", label: "24 h" },
  { id: "7d", label: "7 días" },
  { id: "all", label: "Todo" },
];

/** One line on whether the chosen (or the best scored) candidate was also the one that rose most. */
function verdict(b: BlockItem): string | null {
  const measured = b.candidates.filter((c) => c.peakPct !== null);
  if (measured.length < 2) return null;
  const top = b.candidates.find((c) => c.rank === 1);
  const best = measured.reduce((a, c) => ((c.peakPct ?? -Infinity) > (a.peakPct ?? -Infinity) ? c : a));
  if (top === undefined || top.peakPct === null) return null;
  const who = b.chosen !== null ? "El elegido" : "El mejor puntuado";
  if (best.address === top.address) return `${who} fue también el que más subió (${pct(top.peakPct)}).`;
  return `Subió más $${best.symbol ?? "?"}, puesto ${int(best.rank)}: ${pct(best.peakPct)} frente a ${pct(top.peakPct)}.`;
}

function CandidateRow({ c, sent, minScore }: { c: BlockCandidate; sent: boolean; minScore: number | null }) {
  return (
    <Link href={`/t/${c.address}`} className="grid grid-cols-[2ch_32px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-(--radius) py-1.5 no-underline sm:grid-cols-[2ch_32px_minmax(0,1.4fr)_repeat(3,minmax(0,1fr))]">
      <span className="num text-sm text-mute">{c.rank}</span>
      <TokenAvatar address={c.address} symbol={c.symbol} image={c.image} size={32} />
      <span className="min-w-0 truncate">
        <span className={`font-semibold ${sent ? "text-accent" : ""}`}>${c.symbol ?? "?"}</span>
        {sent && <span className="ml-2 hidden text-sm text-accent sm:inline">enviado</span>}
        {!sent && c.watch !== null && <span className="ml-2 text-sm text-mute">{WATCH[c.watch]}</span>}
      </span>
      <span className="flex items-center gap-2">
        <span className="hidden h-1.5 w-14 rounded-full bg-grid sm:block" aria-hidden="true">
          <span className={`block h-1.5 rounded-full ${minScore !== null && c.score >= minScore ? "bg-accent" : "bg-mute"}`} style={{ width: `${Math.min(100, Math.max(2, c.score))}%` }} />
        </span>
        <span className="num text-sm">{int(c.score)} pts</span>
      </span>
      <span className={`num col-start-3 text-sm sm:col-start-auto ${signTone(c.peakPct)}`}>
        <span className="text-mute sm:hidden">máx. </span>
        {pct(c.peakPct)}
      </span>
      <span className={`num text-sm ${signTone(c.changePct)}`}>
        <span className="text-mute sm:hidden">ahora </span>
        {pct(c.changePct)}
      </span>
    </Link>
  );
}

function Block({ b, minScore }: { b: BlockItem; minScore: number | null }) {
  const end = new Date(Date.parse(b.blockId) + BLOCK_MS).toISOString();
  const v = verdict(b);
  return (
    <article className="panel flex flex-col gap-2">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="m-0 text-base font-semibold">
          Bloque {dateTime(b.blockId)}–{time(end)}
        </h2>
        {b.sentAt !== null ? (
          <span className="text-sm text-accent">enviado a Telegram a las {time(b.sentAt)}</span>
        ) : (
          <span className="text-sm text-mute">sin envío: {SKIP[b.skipReason ?? ""] ?? b.skipReason}</span>
        )}
      </header>
      <div className="flex flex-col">
        {b.candidates.map((c) => (
          <CandidateRow key={c.address} c={c} sent={c.address === b.chosen} minScore={minScore} />
        ))}
      </div>
      {v !== null && <p className="m-0 text-sm text-mute">{v}</p>}
    </article>
  );
}

export function Blocks() {
  const [q, setQ] = useState<BlocksQuery>({ show: "all", period: "7d" });
  const [data, setData] = useState<BlocksAnswer | null>(null);
  const [minScore, setMinScore] = useState<number | null>(null);

  useEffect(() => {
    api.rules().then((r) => setMinScore(r.minScore), (err: unknown) => console.error("[panel] rules failed:", err));
  }, []);

  useEffect(() => {
    let current = true;
    const load = (): void => {
      api.blocks(q).then(
        (r) => current && setData(r),
        (err: unknown) => console.error("[panel] blocks failed:", err),
      );
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [q]);

  const c = data?.counts;
  return (
    <div className="flex flex-col gap-(--sec)">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold">Propuestas</h1>
        <p className="m-0 max-w-[70ch] text-mute">
          Cada 30 min se cierra un bloque con los candidatos puntuados. Gana el mejor si llega a {minScore === null ? "la puntuación mínima" : `${int(minScore)} pts`}; los demás se siguen igual para comparar. Los porcentajes cuentan desde el cierre del bloque.
        </p>
      </header>

      <div className="flex flex-wrap gap-x-8">
        <Tabs
          label="Bloques"
          value={q.show}
          onChange={(show) => setQ((old) => ({ ...old, show }))}
          options={[
            { id: "all", label: "Todos", count: c === undefined ? undefined : c.sent + c.skipped },
            { id: "sent", label: "Enviados", count: c?.sent },
            { id: "skipped", label: "Sin envío", count: c?.skipped },
          ]}
        />
        <Tabs label="Periodo" value={q.period} onChange={(period) => setQ((old) => ({ ...old, period }))} options={PERIOD} />
      </div>

      <section aria-label="Bloques" className="flex flex-col gap-(--gap)">
        {data !== null && data.items.length > 0 && (
          <div className="hidden grid-cols-[2ch_32px_minmax(0,1.4fr)_repeat(3,minmax(0,1fr))] gap-x-3 px-(--panel-pad) sm:grid" aria-hidden="true">
            <span />
            <span />
            <span className="label">puesto · token</span>
            <span className="label">puntuación</span>
            <span className="label">máximo tras el cierre</span>
            <span className="label">ahora</span>
          </div>
        )}
        {data === null && <p className="text-mute">Cargando…</p>}
        {data !== null && data.items.length === 0 && <p className="text-mute">Ningún bloque con estos filtros.</p>}
        {data?.items.map((b) => <Block key={b.blockId} b={b} minScore={minScore} />)}
      </section>
    </div>
  );
}
