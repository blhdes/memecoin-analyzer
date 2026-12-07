import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { api, type BuyItem, type BuysAnswer, type BuysQuery } from "../../api.ts";
import { Sparkline } from "../../components/Sparkline.tsx";
import { signTone, SortSelect, Tabs } from "../../components/Tabs.tsx";
import { TokenAvatar } from "../../components/TokenAvatar.tsx";
import { dateTime, int, minutes, pct, price, time, usd } from "../../format.ts";
import { gapNote } from "../../gap.ts";
import { tag } from "../../theme.ts";

// Compras → Oficial: the entry rule's simulated buys, the only official results, plus the waits
// that never bought (what buying at the proposal would have done). No sell here: "if you were
// still holding". The other ways to buy and my manual trades live in their own tabs.

const STATUS: { id: BuysQuery["status"]; label: string }[] = [
  { id: "bought", label: "Compradas" },
  { id: "no_entry", label: "Sin entrada" },
  { id: "waiting", label: "Esperando" },
  { id: "all", label: "Todas" },
];
const KIND: { id: BuysQuery["kind"]; label: string }[] = [
  { id: "all", label: "Todos los puestos" },
  { id: "chosen", label: "Elegidos" },
  { id: "others", label: "No elegidos" },
];
const PERIOD: { id: BuysQuery["period"]; label: string }[] = [
  { id: "24h", label: "24 h" },
  { id: "7d", label: "7 días" },
  { id: "all", label: "Todo" },
];
const SORT: { id: BuysQuery["sort"]; label: string }[] = [
  { id: "recent", label: "Más recientes" },
  { id: "pnl", label: "Mejor resultado" },
  { id: "pnl_low", label: "Peor resultado" },
  { id: "peak", label: "Mayor máximo" },
];

const COLS = "lg:grid lg:grid-cols-[minmax(180px,1.5fr)_repeat(4,minmax(0,1fr))_140px] lg:items-center lg:gap-4";

function Cell({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-0.5 ${className}`}>
      <span className="label lg:hidden">{tag(label)}</span>
      {children}
    </div>
  );
}

function role(b: BuyItem): string {
  return b.kind === "chosen" ? "elegido" : `puesto ${int(b.rank)}`;
}

function statusNote(b: BuyItem): string {
  if (b.status === "bought") return `compra a las ${dateTime(b.boughtAt)}`;
  if (b.status === "waiting") return `esperando la regla hasta las ${time(b.deadline)}`;
  return "la regla no compró";
}

function Row({ b }: { b: BuyItem }) {
  const p = b.perf;
  const bought = b.basis === "entry";
  const tone = p?.pnlPct === null || p?.pnlPct === undefined ? "mute" : p.pnlPct >= 0 ? "up" : "down";
  const gap = b.gap.entry ?? b.gap.peak; // a hole in the data (power cut) could have changed it
  return (
    <Link href={`/t/${b.address}`} className={`panel flex flex-wrap items-start gap-x-6 gap-y-3 no-underline ${COLS}`}>
      <div className="flex min-w-0 basis-full items-center gap-3 lg:basis-auto">
        <TokenAvatar address={b.address} symbol={b.symbol} image={b.image} size={36} />
        <div className="flex min-w-0 flex-col">
          <span className="truncate font-semibold">
            ${b.symbol ?? "?"} <span className={`text-sm font-normal ${b.kind === "chosen" ? "text-accent" : "text-mute"}`}>{role(b)}</span>
          </span>
          <span className="text-sm text-mute">{statusNote(b)}</span>
          {gap !== null && <span className="text-xs text-mute">{gapNote(gap)}</span>}
        </div>
      </div>
      <Cell label={bought ? "entrada" : "al proponer"}>
        <span className="num">{price(bought ? b.entryPrice : b.startPrice)}</span>
        <span className="text-xs text-mute">{bought ? `${usd(b.sizeUsd)} simulados` : `bloque de las ${time(b.blockId)}`}</span>
      </Cell>
      <Cell label="ahora">
        <span className={`num ${signTone(p?.pnlPct)}`}>{pct(p?.pnlPct)}</span>
        <span className="text-xs text-mute">{bought && p?.pnlUsd != null ? `${p.pnlUsd >= 0 ? "+" : "−"}${Math.abs(p.pnlUsd).toFixed(2).replace(".", ",")} $` : price(p?.currentPrice)}</span>
      </Cell>
      <Cell label="máximo">
        <span className={`num ${signTone(p?.peakPct)}`}>{pct(p?.peakPct)}</span>
        <span className="text-xs text-mute">
          {p?.minutesToPeak != null ? `a los ${minutes(p.minutesToPeak)}` : "·"}
          {p?.reached100 === true ? " · llegó a +100 %" : p?.reached50 === true ? " · llegó a +50 %" : ""}
        </span>
      </Cell>
      <Cell label="peor caída">
        <span className={`num ${signTone(p?.maxDrawdownPct)}`}>{pct(p?.maxDrawdownPct)}</span>
      </Cell>
      <div className="basis-full lg:basis-auto">
        {b.spark !== null ? (
          <Sparkline points={b.spark} tone={tone} label={`Precio de $${b.symbol ?? "?"} desde la ${bought ? "compra" : "propuesta"}`} stretch />
        ) : (
          <span className="text-xs text-mute">sin precios aún</span>
        )}
      </div>
    </Link>
  );
}

type Stat = { label: string; value: string; valueTone?: string; note: string; noteTone?: string };

function Summary({ data, q }: { data: BuysAnswer; q: BuysQuery }) {
  const s = data.summary;
  const pnl = s.invested > 0 ? (s.valueNow / s.invested - 1) * 100 : null;
  const stats: Stat[] =
    q.status === "bought"
      ? [
          {
            label: "invertido",
            value: usd(s.invested),
            note: `${int(s.shown)} ${s.shown === 1 ? "compra simulada" : "compras simuladas"}${s.leftOut > 0 ? ` · ${int(s.leftOut)} sin contar por el apagón` : ""}`,
          },
          { label: "valor ahora", value: pnl === null ? "·" : `${s.valueNow.toFixed(2).replace(".", ",")} $`, note: pct(pnl), noteTone: signTone(pnl) },
        ]
      : [{ label: "filas", value: int(s.shown), note: q.status === "all" ? "compradas y sin comprar" : "medidas desde la propuesta" }];
  stats.push(
    { label: "llegan a +50 %", value: pct(s.reached50, false), note: s.leftOut > 0 && q.status !== "bought" ? `en algún momento · ${int(s.leftOut)} sin contar por el apagón` : "en algún momento" },
    { label: "máximo mediano", value: pct(s.medianPeakPct), valueTone: signTone(s.medianPeakPct), note: "la mitad subió más que esto" },
  );
  return (
    <div className="grid grid-cols-2 gap-(--gap) md:grid-cols-4">
      {stats.map((x) => (
        <div key={x.label} className="panel flex flex-col gap-1">
          <span className="label">{tag(x.label)}</span>
          <span className={`num text-2xl ${x.valueTone ?? ""}`}>{x.value}</span>
          <span className={`text-sm ${x.noteTone ?? "text-mute"}`}>{x.note}</span>
        </div>
      ))}
    </div>
  );
}

export function Official() {
  const [q, setQ] = useState<BuysQuery>({ status: "bought", kind: "all", period: "7d", sort: "recent" });
  const [data, setData] = useState<BuysAnswer | null>(null);

  useEffect(() => {
    let current = true;
    const load = (): void => {
      api.buys(q).then(
        (r) => current && setData(r),
        (err: unknown) => console.error("[panel] buys failed:", err),
      );
    };
    load();
    const timer = setInterval(load, 60_000); // prices move: refresh every minute
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [q]);

  const set = <K extends keyof BuysQuery>(k: K) => (v: BuysQuery[K]): void => setQ((old) => ({ ...old, [k]: v }));
  const counts = data?.summary.counts;

  return (
    <div className="flex flex-col gap-(--sec)">
      <p className="m-0 -mt-3 max-w-[70ch] text-mute">
        Las compras de la regla de entrada: los únicos resultados oficiales. Sin venta: el resultado es «si siguieras dentro». Las que la regla no compró se miden desde el precio al proponer, con la misma comisión.
      </p>

      <div className="flex flex-col gap-1">
        <Tabs label="Estado" value={q.status} onChange={set("status")} options={STATUS.map((o) => ({ ...o, count: o.id === "all" || counts === undefined ? undefined : counts[o.id] }))} />
        <div className="flex flex-wrap items-center justify-between gap-x-8">
          <div className="flex flex-wrap gap-x-8">
            <Tabs label="Puesto en el bloque" value={q.kind} onChange={set("kind")} options={KIND} />
            <Tabs label="Periodo" value={q.period} onChange={set("period")} options={PERIOD} />
          </div>
          <SortSelect value={q.sort} options={SORT} onChange={set("sort")} />
        </div>
      </div>

      {data !== null && data.items.length > 0 && <Summary data={data} q={q} />}

      <section aria-label="Lista" className="flex flex-col gap-(--gap)">
        {data !== null && data.items.length > 0 && (
          <div className={`hidden px-(--panel-pad) ${COLS}`} aria-hidden="true">
            {["token", q.status === "bought" ? "entrada" : "referencia", "ahora", "máximo", "peor caída", "precio"].map((h) => (
              <span key={h} className="label">
                {tag(h)}
              </span>
            ))}
          </div>
        )}
        {data === null && <p className="text-mute">Cargando…</p>}
        {data !== null && data.items.length === 0 && (
          <p className="text-mute">
            {q.status === "bought" ? "Ninguna compra simulada con estos filtros todavía. La regla de entrada espera hasta 6 h por token." : "Nada con estos filtros."}
          </p>
        )}
        {data?.items.map((b) => <Row key={b.watchId} b={b} />)}
      </section>
    </div>
  );
}
