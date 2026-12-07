import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { api, detailCsvUrl, type DetailAnswer, type DetailQuery, type DetailRow } from "../../api.ts";
import { signTone, Tabs } from "../../components/Tabs.tsx";
import { TokenAvatar } from "../../components/TokenAvatar.tsx";
import { capUsd, dateTime, int, pct } from "../../format.ts";
import { gapNote } from "../../gap.ts";
import { tag } from "../../theme.ts";

// Compras → Detalle: the test week's data, one row per proposal (chosen and control): the market at
// the proposal (market cap, liquidity, volume, buys/sells), the next 3 hours (top, bottom, what came
// first, value at 3 h), the official rule's buy and the window exit. Downloadable as CSV for charts.

const KIND: { id: DetailQuery["kind"]; label: string }[] = [
  { id: "all", label: "Todos" },
  { id: "chosen", label: "Elegidos" },
  { id: "control", label: "Control" },
];
const PERIOD: { id: DetailQuery["period"]; label: string }[] = [
  { id: "trial", label: "Prueba" },
  { id: "24h", label: "24 h" },
  { id: "7d", label: "7 días" },
  { id: "all", label: "Todo" },
];

const COLS = "lg:grid lg:grid-cols-[minmax(180px,1.3fr)_repeat(4,minmax(0,1fr))] lg:items-start lg:gap-4";

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="label lg:hidden">{tag(label)}</span>
      {children}
    </div>
  );
}

const minutesText = (m: number | null): string => (m === null ? "·" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

function exitText(e: DetailRow["window"]["lateral"]): string {
  if (e.status === "waiting") return "esperando";
  if (e.status === "no_entry") return "no compró";
  const why =
    e.reason === "take_profit" ? "objetivos" : e.reason === "stop_loss" ? "corte" : e.reason === "peak" ? "cayó desde el máximo" : e.reason === "time" ? "a las 3 h" : "abierta";
  return `${pct(e.returnPct)} · ${why}`;
}

function Summary({ rows }: { rows: DetailRow[] }) {
  const done = rows.filter((r) => r.next3h.done);
  const up50 = done.filter((r) => (r.next3h.peakPct ?? -100) >= 50).length;
  const down30 = done.filter((r) => r.next3h.first === "down30").length;
  // Results a hole in the data (power cut) could have changed don't count.
  const closed = (pick: (r: DetailRow) => DetailRow["window"]["lateral"]): number[] =>
    rows.flatMap((r) => (pick(r).status === "closed" && pick(r).returnPct !== null && pick(r).gap === null ? [pick(r).returnPct ?? 0] : []));
  const rule = closed((r) => r.window.lateral);
  const atProp = closed((r) => r.window.atProposal);
  const mean = (v: number[]): number | null => (v.length === 0 ? null : v.reduce((s, x) => s + x, 0) / v.length);
  const items: [string, string, string][] = [
    ["propuestas con 3 h", int(done.length), `de ${int(rows.length)}`],
    ["tocaron +50 % en 3 h", int(up50), done.length === 0 ? "·" : pct((up50 / done.length) * 100, false)],
    ["primero −30 %", int(down30), done.length === 0 ? "·" : pct((down30 / done.length) * 100, false)],
    ["máximo en 3 h (mediana)", pct(median(done.flatMap((r) => (r.next3h.peakPct === null ? [] : [r.next3h.peakPct])))), "desde el precio al proponer"],
    ["a las 3 h (mediana)", pct(median(done.flatMap((r) => (r.next3h.endPct === null ? [] : [r.next3h.endPct])))), "desde el precio al proponer"],
    ["ventana · regla oficial", pct(mean(rule)), `${int(rule.length)} cerradas, media con costes`],
    ["ventana · al proponer", pct(mean(atProp)), `${int(atProp.length)} cerradas, media con costes`],
  ];
  return (
    <section aria-label="Resumen" className="grid grid-cols-2 gap-(--gap) md:grid-cols-4 xl:grid-cols-7">
      {items.map(([label, value, note]) => (
        <div key={label} className="panel flex flex-col gap-1">
          <span className="label">{tag(label)}</span>
          <span className="num text-xl">{value}</span>
          <span className="text-xs text-mute">{note}</span>
        </div>
      ))}
    </section>
  );
}

function WindowLine({ label, e }: { label: string; e: DetailRow["window"]["lateral"] }) {
  return (
    <>
      <span className={`num text-sm ${e.gap === null ? signTone(e.returnPct) : "text-mute line-through"}`}>
        {label}: {exitText(e)}
      </span>
      {e.gap !== null && e.gap.why !== "entry" && <span className="text-xs text-mute">{gapNote(e.gap)}</span>}
    </>
  );
}

function Row({ r }: { r: DetailRow }) {
  const n = r.next3h;
  const buysSells = r.at.buysM5 === null ? "·" : `${int(r.at.buysM5)} compras · ${int(r.at.sellsM5)} ventas en 5 min`;
  const rule =
    r.rule.status === "bought"
      ? `compró a los ${minutesText(r.rule.minutesAfter)} · ${pct(r.rule.vsProposalPct)} · ${capUsd(r.rule.marketCap)}`
      : r.rule.status === "waiting"
        ? "esperando la regla"
        : "no compró";
  return (
    <Link href={`/t/${r.address}`} className={`panel flex flex-wrap items-start gap-x-6 gap-y-3 no-underline ${COLS}`}>
      <div className="flex min-w-0 basis-full items-center gap-3 lg:basis-auto">
        <TokenAvatar address={r.address} symbol={r.symbol} image={r.image} size={32} />
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">${r.symbol ?? "?"}</span>
          <span className="text-xs text-mute">
            {dateTime(r.proposedAt)} · {r.kind === "chosen" ? "elegido" : `control, ${int(r.rank)}.º`} · {int(r.score)} pts
            {r.minutesFromMigration !== null && ` · a ${minutesText(r.minutesFromMigration)} de migrar`}
          </span>
        </div>
      </div>
      <Cell label="al proponer">
        <span className="num">{capUsd(r.at.marketCap)}</span>
        <span className="text-xs text-mute">
          liquidez {capUsd(r.at.liquidity)} · vol. 5 min {capUsd(r.at.volumeM5)}
        </span>
        <span className="text-xs text-mute">{buysSells}</span>
      </Cell>
      <Cell label={n.done ? "en 3 h" : "hasta ahora"}>
        <span className={`num ${signTone(n.peakPct)}`}>
          máx. {pct(n.peakPct)} <span className="text-mute">({capUsd(n.peakMarketCap)})</span>
        </span>
        <span className="text-xs text-mute">
          a los {minutesText(n.minutesToPeak)} · mín. {pct(n.lowPct)} · primero {n.first === "up50" ? "+50 %" : n.first === "down30" ? "−30 %" : "ninguno"}
        </span>
        <span className="text-xs text-mute">
          {n.done ? "a las 3 h" : "ahora"} {pct(n.endPct)} ({capUsd(n.endMarketCap)}) · {n.source === "1m" ? "velas de 1 min" : n.source === "5m" ? "fotos de 5 min" : "sin datos"}
        </span>
      </Cell>
      <Cell label="regla oficial">
        <span className="text-sm">{rule}</span>
        {r.rule.gap !== null && <span className="text-xs text-mute">{gapNote(r.rule.gap)}</span>}
      </Cell>
      <Cell label="ventana 3 h">
        <WindowLine label="regla" e={r.window.lateral} />
        <WindowLine label="al proponer" e={r.window.atProposal} />
      </Cell>
    </Link>
  );
}

export function Detail() {
  const [q, setQ] = useState<DetailQuery>({ kind: "all", period: "trial" });
  const [data, setData] = useState<DetailAnswer | null>(null);

  useEffect(() => {
    let current = true;
    const load = (): void => {
      api.detail(q).then(
        (r) => current && setData(r),
        (err: unknown) => console.error("[panel] detail failed:", err),
      );
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [q]);

  return (
    <div className="flex flex-col gap-(--sec)">
      <div className="flex max-w-[75ch] flex-col gap-1.5 text-mute">
        <p className="m-0">
          <span className="font-medium text-ink">Semana de prueba</span>
          {data !== null && <> desde {dateTime(data.trialSince)}</>}. Una fila por propuesta, elegidos y control (el control es la comparación con el azar). Todo se mide desde el precio al proponer; la capitalización sale del precio y el suministro fijo de pump.fun.
        </p>
        <p className="m-0 text-sm">
          Máximos y mínimos con velas de 1 min en cuanto se guardan (6 h después de proponer); antes, con nuestras fotos de 5 min. Las salidas de la ventana incluyen comisiones y la tarifa de prioridad. En la ficha de cada token, el gráfico «1 min» y «Capitalización» enseña el mismo detalle.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
        <Tabs label="Puesto" value={q.kind} onChange={(kind) => setQ({ ...q, kind })} options={KIND} />
        <Tabs label="Periodo" value={q.period} onChange={(period) => setQ({ ...q, period })} options={PERIOD} />
        <a href={detailCsvUrl(q)} download className="flex min-h-11 items-center text-sm underline underline-offset-4">
          Descargar CSV
        </a>
      </div>

      {data === null && <p className="text-mute">Cargando…</p>}
      {data !== null && (
        <>
          <Summary rows={data.rows} />
          <section aria-label="Cada propuesta" className="flex flex-col gap-(--gap)">
            <h2 className="m-0 text-lg font-semibold">
              Cada propuesta <span className="num text-base font-normal text-mute">{int(data.rows.length)}</span>
            </h2>
            {data.rows.length === 0 && <p className="text-mute">Nada con estos filtros todavía.</p>}
            {data.rows.length > 0 && (
              <div className={`hidden px-(--panel-pad) ${COLS}`} aria-hidden="true">
                {["token", "al proponer", "en 3 h", "regla oficial", "ventana 3 h"].map((h) => (
                  <span key={h} className="label">
                    {tag(h)}
                  </span>
                ))}
              </div>
            )}
            {data.rows.map((r) => (
              <Row key={r.watchId} r={r} />
            ))}
          </section>
        </>
      )}
    </div>
  );
}
