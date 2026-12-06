import { Check, Copy } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, LoginRequired, type TokenDetail, type Trade } from "../api.ts";
import { AffinityBlock } from "../components/AffinityBlock.tsx";
import { CandleChart, type Mark } from "../components/CandleChart.tsx";
import { ManualBanner, UnknownToken } from "../components/ManualAnalysis.tsx";
import { SaveMenu } from "../components/SaveMenu.tsx";
import { StarButton } from "../components/StarButton.tsx";
import { EntryBlock, HistoryBlock, NarrativeBlock, ProposalsBlock, ScoreBlock, SecurityBlock } from "../components/TickerBlocks.tsx";
import { TokenAvatar } from "../components/TokenAvatar.tsx";
import { TradePanel } from "../components/TradePanel.tsx";
import { ago, dateTime, int, pct, price, shortAddress, time, usd } from "../format.ts";
import { tokenLinks } from "../links.ts";
import { isDark, tag } from "../theme.ts";

function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "up" | "down" }) {
  return (
    <div className="panel flex flex-col gap-1">
      <span className="label">{tag(label)}</span>
      <span className={`num text-2xl ${tone === "up" ? "text-up" : tone === "down" ? "text-down" : ""}`}>{value}</span>
      {note !== undefined && <span className="text-sm text-mute">{note}</span>}
    </div>
  );
}

function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    navigator.clipboard.writeText(address).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      },
      (err: unknown) => console.error("[panel] copy failed:", err),
    );
  };
  return (
    <button type="button" onClick={copy} className="num flex min-h-8 cursor-pointer items-center gap-1.5 text-sm text-mute">
      {shortAddress(address)}
      {copied ? <Check size={14} aria-hidden="true" className="text-up" /> : <Copy size={14} aria-hidden="true" />}
      <span className="sr-only">{copied ? "Dirección copiada" : "Copiar la dirección"}</span>
    </button>
  );
}

const SECTIONS: { id: string; label: string }[] = [
  { id: "grafico", label: "Gráfico" },
  { id: "simulador", label: "Simulador" },
  { id: "seguridad", label: "Seguridad" },
  { id: "puntuacion", label: "Puntuación" },
  { id: "afinidad", label: "Afinidad ⭐" },
  { id: "ia", label: "IA" },
  { id: "entrada", label: "Entrada" },
  { id: "bloques", label: "Bloques" },
  { id: "historial", label: "Historial" },
];

export function Ticker({ address }: { address: string }) {
  const [d, setD] = useState<TokenDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [view, setView] = useState<"candles" | "dex">("candles");
  const [trades, setTrades] = useState<Trade[]>([]); // my manual trades, for the chart marks
  const [version, setVersion] = useState(0); // bumped to reload (an analysis by hand finished)
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    setD(null);
    setMissing(false);
  }, [address]);

  useEffect(() => {
    api.token(address).then(
      (detail) => {
        setD(detail);
        setMissing(false);
      },
      (err: unknown) => {
        if (err instanceof LoginRequired) return; // App already switched to the login page
        console.error("[panel] token failed:", err);
        setMissing(true);
      },
    );
  }, [address, version]);

  const marks = useMemo<Mark[]>(() => {
    if (d === null) return [];
    const m: Mark[] = [];
    if (d.token.migrated_at !== null) m.push({ at: d.token.migrated_at, label: "migra", tone: "mute" });
    if (d.token.dex_paid_at !== null) m.push({ at: d.token.dex_paid_at, label: "DEX pagado", tone: "accent" });
    for (const p of d.proposals) if (p.chosen && p.sentAt !== null) m.push({ at: p.sentAt, label: "propuesta", tone: "accent" });
    const w = d.watches[0];
    if (w?.peak_at != null && w.peak_price !== null && w.start_price_usd !== null && w.peak_price > w.start_price_usd) {
      m.push({ at: w.peak_at, label: "máx.", tone: "up" });
    }
    for (const b of d.buys) m.push({ at: b.bought_at, label: "compra", tone: "up" });
    for (const tr of trades) {
      if (tr.boughtAt !== null) m.push({ at: tr.boughtAt, label: "tu compra", tone: "up" });
      for (const s of tr.sells) m.push({ at: s.at, label: "tu venta", tone: "down" });
    }
    return m;
  }, [d, trades]);

  if (missing) return <UnknownToken address={address} onCreated={reload} />;
  if (d === null) return <p className="text-mute">Cargando…</p>;

  const t = d.token;
  const snap = d.snapshot;
  const watch = d.watches[0];
  const ref = watch?.start_price_usd ?? null;
  const chosen = d.proposals.find((p) => p.chosen);
  const change = ref !== null && snap !== null ? (snap.price_usd / ref - 1) * 100 : null;
  const peak = ref !== null && watch?.peak_price != null ? (watch.peak_price / ref - 1) * 100 : null;
  const pool = t.pair_address;
  const byHand = t.status === "manual"; // analysed by hand: no blocks, entry rule or proposals
  const sections = SECTIONS.filter((s) => (s.id !== "bloques" || d.proposals.length > 0) && (s.id !== "entrada" || !byHand));

  return (
    <article className="flex flex-col gap-(--sec)">
      <header className="flex flex-wrap items-center justify-between gap-5">
        <div className="flex min-w-0 items-center gap-4">
          <TokenAvatar address={t.address} symbol={t.symbol} image={t.image} size={64} />
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="m-0 text-2xl font-semibold">
              ${t.symbol ?? "?"} <span className="font-normal text-mute">{t.name}</span>
            </h1>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-sm text-mute">
              <CopyAddress address={t.address} />
              {byHand ? (
                <span>{t.migrated_at !== null ? `primer pool ${dateTime(t.migrated_at)} · ${ago(t.migrated_at)}` : "analizado a mano"}</span>
              ) : (
                <span>
                  migró a las {time(t.migrated_at)} · {ago(t.migrated_at)}
                </span>
              )}
              {chosen?.sentAt != null && <span className="text-accent">propuesto a las {time(chosen.sentAt)}</span>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <StarButton address={t.address} starredAt={d.starredAt} onChange={(starredAt) => setD({ ...d, starredAt })} />
          <SaveMenu address={t.address} lists={d.lists} onChange={(lists) => setD({ ...d, lists })} />
          {tokenLinks(t).map((l) => (
            <a key={l.label} href={l.href} target="_blank" rel="noreferrer" className="flex min-h-11 items-center gap-2 rounded-(--radius) bg-surface px-3.5 no-underline">
              {l.logo !== undefined ? <img src={l.logo} alt="" width={18} height={18} className="rounded-[4px]" /> : l.Icon !== undefined && <l.Icon size={18} aria-hidden="true" />}
              {l.label}
            </a>
          ))}
        </div>
      </header>
      {t.description !== null && t.description !== "" && <p className="m-0 -mt-3 max-w-[70ch] text-mute">{t.description}</p>}
      {byHand && <ManualBanner d={d} onFinished={reload} />}

      <nav aria-label="Secciones de la ficha" className="sticky top-0 z-10 -my-2 flex flex-wrap gap-x-5 gap-y-1 bg-bg py-2.5 text-sm">
        {sections.map((s) => (
          <a key={s.id} href={`#${s.id}`} className="text-mute no-underline hover:text-ink">
            {s.label}
          </a>
        ))}
      </nav>

      <div className="grid grid-cols-2 gap-(--gap) md:grid-cols-4">
        <Stat label="precio" value={price(snap?.price_usd)} note={snap === null ? "sin datos de mercado" : `a las ${time(snap.taken_at)}`} />
        {change !== null ? (
          <Stat
            label="desde la propuesta"
            value={pct(change)}
            tone={change >= 0 ? "up" : "down"}
            note={peak !== null && peak > 0 ? `máximo visto ${pct(peak)} a las ${time(watch?.peak_at)}` : `al proponer ${price(ref)}`}
          />
        ) : (
          <Stat label="market cap" value={usd(snap?.market_cap_usd)} />
        )}
        <Stat label="liquidez" value={usd(snap?.liquidity_usd)} note={snap?.market_cap_usd != null ? `market cap ${usd(snap.market_cap_usd)}` : undefined} />
        <Stat
          label="puntuación"
          value={d.analysis?.score != null ? `${int(d.analysis.score)} pts` : "·"}
          note={byHand ? "a mano: nunca se propone" : chosen !== undefined ? `propuesto con ${int(chosen.score)}` : `mínimo para proponer: ${int(d.rules.minScore)}`}
        />
      </div>

      <section id="grafico" className="panel flex scroll-mt-14 flex-col gap-2.5" aria-label="Gráfico">
        <div role="tablist" aria-label="Tipo de gráfico" className="flex gap-4 text-sm">
          <button type="button" role="tab" aria-selected={view === "candles"} onClick={() => setView("candles")} className={`min-h-11 cursor-pointer ${view === "candles" ? "underline underline-offset-4" : "text-mute"}`}>
            Velas
          </button>
          {pool !== null && (
            <button type="button" role="tab" aria-selected={view === "dex"} onClick={() => setView("dex")} className={`flex min-h-11 cursor-pointer items-center gap-1.5 ${view === "dex" ? "underline underline-offset-4" : "text-mute"}`}>
              <img src="/logos/dexscreener.png" alt="" width={16} height={16} className="rounded-[4px]" />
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

      <section id="simulador" className="flex scroll-mt-14 flex-col gap-2.5" aria-label="Simulador manual">
        <h2 className="m-0 text-lg font-semibold">Simulador manual</h2>
        <TradePanel address={t.address} symbol={t.symbol} onTrades={setTrades} />
      </section>

      <div className="grid grid-cols-1 items-start gap-x-8 gap-y-(--sec) md:grid-cols-2">
        <SecurityBlock a={d.analysis} rules={d.rules.security} />
        <ScoreBlock a={d.analysis} weights={d.rules.score} />
        <AffinityBlock a={d.affinity} />
        <NarrativeBlock a={d.analysis} />
        {!byHand && <EntryBlock d={d} />}
        <ProposalsBlock d={d} />
        <HistoryBlock d={d} />
      </div>
    </article>
  );
}
