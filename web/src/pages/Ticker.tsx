import { useEffect, useMemo, useState } from "react";
import { api, LoginRequired, type TokenDetail } from "../api.ts";
import { CandleChart, type Mark } from "../components/CandleChart.tsx";
import { EntryBlock, HistoryBlock, NarrativeBlock, ProposalsBlock, ScoreBlock, SecurityBlock } from "../components/TickerBlocks.tsx";
import { dateTime, int, pct, price, shortAddress, time, usd } from "../format.ts";
import { isDark, tag } from "../theme.ts";

function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "up" | "down" }) {
  return (
    <div className="panel flex flex-col gap-1">
      <span className="label">{tag(label)}</span>
      <span className={`num text-xl ${tone === "up" ? "text-up" : tone === "down" ? "text-down" : ""}`}>{value}</span>
      {note !== undefined && <span className="text-sm text-mute">{note}</span>}
    </div>
  );
}

function SaveButton({ d, onChange }: { d: TokenDetail; onChange: (lists: string[]) => void }) {
  const saved = d.lists.includes("general");
  const toggle = (): void => {
    (saved ? api.unsave(d.token.address) : api.save(d.token.address)).then(
      (r) => onChange(r.lists),
      (err: unknown) => console.error("[panel] save failed:", err),
    );
  };
  return (
    <button type="button" onClick={toggle} aria-pressed={saved} className={`min-h-11 cursor-pointer rounded-(--radius) px-4 ${saved ? "bg-surface" : "bg-ink text-bg"}`}>
      {saved ? "Guardado" : "Guardar"}
    </button>
  );
}

const linkClass = "flex min-h-11 items-center rounded-(--radius) bg-surface px-4 no-underline";

export function Ticker({ address }: { address: string }) {
  const [d, setD] = useState<TokenDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [view, setView] = useState<"candles" | "dex">("candles");

  useEffect(() => {
    setD(null);
    setMissing(false);
    api.token(address).then(setD, (err: unknown) => {
      if (err instanceof LoginRequired) return; // App already switched to the login page
      console.error("[panel] token failed:", err);
      setMissing(true);
    });
  }, [address]);

  const marks = useMemo<Mark[]>(() => {
    if (d === null) return [];
    const m: Mark[] = [];
    if (d.token.migrated_at !== null) m.push({ at: d.token.migrated_at, label: "migra", tone: "mute" });
    if (d.token.dex_paid_at !== null) m.push({ at: d.token.dex_paid_at, label: "DEX pagado", tone: "accent" });
    for (const p of d.proposals) if (p.chosen && p.sentAt !== null) m.push({ at: p.sentAt, label: "propuesta", tone: "accent" });
    for (const b of d.buys) m.push({ at: b.bought_at, label: "compra", tone: "up" });
    return m;
  }, [d]);

  if (missing) return <p className="text-mute">No conozco este token: solo guardo los que han migrado desde que el bot está en marcha.</p>;
  if (d === null) return <p className="text-mute">Cargando…</p>;

  const t = d.token;
  const snap = d.snapshot;
  const watch = d.watches[0];
  const ref = watch?.start_price_usd ?? null;
  const chosen = d.proposals.find((p) => p.chosen);
  const change = ref !== null && snap !== null ? (snap.price_usd / ref - 1) * 100 : null;
  const pool = t.pair_address;

  return (
    <article className="flex flex-col gap-(--sec)">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="label">{tag("ticker")}</span>
          <h1 className="m-0 text-2xl font-semibold">
            ${t.symbol ?? "?"} <span className="font-normal text-mute">{t.name}</span>
          </h1>
          <p className="num m-0 text-sm text-mute">
            <button type="button" onClick={() => navigator.clipboard?.writeText(t.address)} title="Copiar la dirección" className="cursor-pointer">
              {shortAddress(t.address)}
            </button>{" "}
            · migró a las {time(t.migrated_at)} ({dateTime(t.migrated_at)})
          </p>
          {t.description !== null && t.description !== "" && <p className="m-0 max-w-[60ch] text-mute">{t.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2.5">
          <SaveButton d={d} onChange={(lists) => setD({ ...d, lists })} />
          {t.dex_url !== null && <a href={t.dex_url} target="_blank" rel="noreferrer" className={linkClass}>DexScreener</a>}
          {t.twitter !== null && <a href={t.twitter} target="_blank" rel="noreferrer" className={linkClass}>X</a>}
          {t.telegram !== null && <a href={t.telegram} target="_blank" rel="noreferrer" className={linkClass}>Telegram</a>}
          {t.website !== null && <a href={t.website} target="_blank" rel="noreferrer" className={linkClass}>Web</a>}
        </div>
      </header>

      <div className="grid grid-cols-2 gap-(--gap) md:grid-cols-4">
        <Stat label="precio" value={price(snap?.price_usd)} note={snap === null ? "sin datos de mercado" : `a las ${time(snap.taken_at)}`} />
        {change !== null ? (
          <Stat label="desde la propuesta" value={pct(change)} tone={change >= 0 ? "up" : "down"} note={`al proponer ${price(ref)}`} />
        ) : (
          <Stat label="market cap" value={usd(snap?.market_cap_usd)} />
        )}
        <Stat label="liquidez" value={usd(snap?.liquidity_usd)} note={snap?.market_cap_usd != null ? `market cap ${usd(snap.market_cap_usd)}` : undefined} />
        <Stat label="puntuación" value={d.analysis?.score != null ? `${int(d.analysis.score)} pts` : "·"} note={chosen !== undefined ? `propuesto con ${int(chosen.score)}` : undefined} />
      </div>

      <section className="panel flex flex-col gap-2.5" aria-label="Gráfico">
        <div role="tablist" aria-label="Tipo de gráfico" className="flex gap-4 text-sm">
          <button type="button" role="tab" aria-selected={view === "candles"} onClick={() => setView("candles")} className={`min-h-11 cursor-pointer ${view === "candles" ? "underline underline-offset-4" : "text-mute"}`}>
            Velas
          </button>
          {pool !== null && (
            <button type="button" role="tab" aria-selected={view === "dex"} onClick={() => setView("dex")} className={`min-h-11 cursor-pointer ${view === "dex" ? "underline underline-offset-4" : "text-mute"}`}>
              DexScreener
            </button>
          )}
        </div>
        {view === "candles" || pool === null ? (
          <CandleChart address={t.address} marks={marks} refPrice={ref} />
        ) : (
          <iframe
            title={`Gráfico de DexScreener de ${t.symbol ?? t.address}`}
            src={`https://dexscreener.com/solana/${pool}?embed=1&theme=${isDark() ? "dark" : "light"}&info=0`}
            referrerPolicy="no-referrer"
            sandbox="allow-scripts allow-same-origin allow-popups"
            className="h-[480px] w-full border-0"
          />
        )}
      </section>

      <div className="grid grid-cols-1 gap-x-10 gap-y-(--sec) md:grid-cols-2">
        <SecurityBlock a={d.analysis} />
        <ScoreBlock a={d.analysis} />
        <NarrativeBlock a={d.analysis} />
        <EntryBlock d={d} />
        <ProposalsBlock d={d} />
        <HistoryBlock d={d} />
      </div>
    </article>
  );
}
