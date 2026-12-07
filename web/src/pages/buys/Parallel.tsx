import { useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { api, type ExitMode, type ParallelAnswer, type ParallelCell, type ParallelQuery, type StrategyId, type StrategyParams, type StrategyStats } from "../../api.ts";
import { ladderSteps, windowSteps } from "../../../../src/sim/strategies.ts";
import { signTone, Tabs } from "../../components/Tabs.tsx";
import { gapNote } from "../../gap.ts";
import { TokenAvatar } from "../../components/TokenAvatar.tsx";
import { dateTime, feePct, int, money, pct, time } from "../../format.ts";
import { tag } from "../../theme.ts";

// Compras → En paralelo: the experimental ways to buy (src/sim/strategies.ts) on the same waits,
// all judged with the same exit (window, ladder or simple). NOT official: extra data for refining the rule and
// the analysis.

const ORDER: StrategyId[] = ["at_proposal", "lateral"];
const FEW = 30;

function strategyText(id: StrategyId, p: StrategyParams): { name: string; how: string } {
  switch (id) {
    case "at_proposal":
      return { name: "Al proponer", how: "compra en cuanto se propone, a ese precio" };
    case "lateral":
      return { name: "Lateral (oficial)", how: "la regla de entrada, juzgada aquí con la misma salida" };
  }
}

const KIND: { id: ParallelQuery["kind"]; label: string }[] = [
  { id: "all", label: "Todos los puestos" },
  { id: "chosen", label: "Solo elegidos" },
  { id: "control", label: "Solo control (el azar)" },
];
const EXIT: { id: ExitMode; label: string }[] = [
  { id: "window", label: "Ventana 3 h" },
  { id: "ladder", label: "Escalonada" },
  { id: "simple", label: "Simple" },
];

/** The parts of a stepped exit, e.g. "el 50 % a +200 %, el resto a +300 %". */
function stepsText(steps: { levelPct: number; share: number }[]): string {
  return steps.map((st, i, all) => `${i === all.length - 1 && i > 0 ? "el resto" : `el ${Math.round(st.share * 100)} %`} a +${st.levelPct} %`).join(", ");
}

/** How the chosen exit works, in one sentence. */
function exitText(exit: ExitMode, p: StrategyParams): string {
  if (exit === "window") {
    return `${stepsText(windowSteps(p))} (órdenes fijas, toda la ventana); a partir de las ${p.window_target_hours} h vende lo que quede al caer un ${p.window_trail_pct} % desde su máximo; corta a −${p.stop_loss_pct} % (se ve cada 5 min, puede vender bastante más abajo); a las ${p.window_hours} h desde la compra se vende todo`;
  }
  return exit === "ladder"
    ? `${stepsText(ladderSteps(p))} (órdenes fijas); corta lo que quede a −${p.stop_loss_pct} % (se ve cada 5 min, puede vender bastante más abajo) o lo vende a las ${p.max_hold_hours} h`
    : `+${p.take_profit_pct} % (orden fija), −${p.stop_loss_pct} % (se ve cada 5 min, puede vender bastante más abajo) o a las ${p.max_hold_hours} h`;
}

const PERIOD: { id: ParallelQuery["period"]; label: string }[] = [
  { id: "trial", label: "Prueba" },
  { id: "24h", label: "24 h" },
  { id: "7d", label: "7 días" },
  { id: "all", label: "Todo" },
];

const SUMMARY_COLS = "lg:grid lg:grid-cols-[minmax(220px,1.8fr)_repeat(5,minmax(0,1fr))] lg:items-center lg:gap-4";
const ROW_COLS = "lg:grid lg:grid-cols-[minmax(200px,1.5fr)_repeat(2,minmax(0,1fr))] lg:items-center lg:gap-4";

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="label lg:hidden">{tag(label)}</span>
      {children}
    </div>
  );
}

function closedText(s: StrategyStats, exit: ExitMode, p: StrategyParams): string {
  if (s.closed === 0) return "·";
  if (exit === "simple") return `${int(s.takeProfit)} objetivo · ${int(s.stopLoss)} corte · ${int(s.timeExit)} tiempo`;
  if (exit === "window") {
    return `${int(s.firstSold)} llegaron a +${windowSteps(p)[0]?.levelPct ?? 0} % · ${int(s.takeProfit)} todo vendido · ${int(s.peakExit)} última fase · ${int(s.stopLoss)} corte · ${int(s.timeExit)} a las ${p.window_hours} h`;
  }
  const steps = ladderSteps(p);
  return `${int(s.firstSold)} llegaron a +${steps[0]?.levelPct ?? 0} % · ${int(s.takeProfit)} todo vendido · ${int(s.stopLoss)} corte · ${int(s.timeExit)} tiempo`;
}

function SummaryRow({ id, s, p, exit, leftOut }: { id: StrategyId; s: StrategyStats; p: StrategyParams; exit: ExitMode; leftOut: number }) {
  const t = strategyText(id, p);
  const official = id === "lateral";
  return (
    <div className={`panel flex flex-wrap items-start gap-x-6 gap-y-3 ${SUMMARY_COLS}`}>
      <div className="flex basis-full flex-col lg:basis-auto">
        <span className={`font-semibold ${official ? "text-accent" : ""}`}>{t.name}</span>
        <span className="text-sm text-mute">{t.how}</span>
        {leftOut > 0 && <span className="text-sm text-mute">{`${int(leftOut)} sin contar: el apagón pudo cambiarlas`}</span>}
      </div>
      <Cell label="compró">
        <span className="num">
          {int(s.bought)} <span className="text-mute">de {int(s.watches)}</span>
        </span>
      </Cell>
      <Cell label="cerradas">
        <span className="num">{int(s.closed)}</span>
        <span className="text-xs text-mute">
          {closedText(s, exit, p)}
        </span>
      </Cell>
      <Cell label="media por operación">
        <span className={`num ${signTone(s.meanReturnPct)}`}>{pct(s.meanReturnPct)}</span>
        <span className="text-xs text-mute">{s.closed > 0 && s.closed < FEW ? "pocos datos" : s.closed >= FEW ? `mediana ${pct(s.medianReturnPct)}` : "·"}</span>
      </Cell>
      <Cell label="ganan">
        <span className="num">{pct(s.winRatePct, false)}</span>
      </Cell>
      <Cell label="resultado">
        <span className={`num ${signTone(s.pnlUsd)}`}>{s.closed === 0 ? "·" : money(s.pnlUsd)}</span>
        <span className="text-xs text-mute">{s.open > 0 ? `${int(s.open)} abiertas ${money(s.openPnlUsd)}` : "·"}</span>
      </Cell>
    </div>
  );
}

function outcomeText(c: ParallelCell, p: StrategyParams, exit: ExitMode): string {
  const first = c.sold.map((x) => `+${x.levelPct} % ${time(x.at)} · `).join("");
  if (c.status === "open") return `${first}abierta · compra ${time(c.entryAt)}`;
  if (c.reason === "take_profit") {
    return exit === "simple" ? `+${p.take_profit_pct} % a las ${time(c.exitAt)}` : `${first}todo vendido`;
  }
  if (c.reason === "stop_loss") return `${first}corte a las ${time(c.exitAt)}`;
  if (c.reason === "peak") return `${first}cayó ${p.window_trail_pct} % desde su máximo, vendida a las ${time(c.exitAt)}`;
  return `${first}vendida a las ${exit === "window" ? p.window_hours : p.max_hold_hours} h`;
}

function Outcome({ c, p, exit }: { c: ParallelCell; p: StrategyParams; exit: ExitMode }) {
  const note = c.gap === null ? null : <span className="text-xs text-mute">{gapNote(c.gap)}</span>;
  if (c.status === "waiting") return <><span className="text-sm text-mute">esperando</span>{note}</>;
  if (c.status === "no_entry") return <><span className="text-sm text-mute">no compró</span>{note}</>;
  const how = outcomeText(c, p, exit);
  return (
    <>
      <span className={`num ${c.gap === null ? signTone(c.returnPct) : "text-mute line-through"}`}>{c.returnPct === null ? "sin precio aún" : pct(c.returnPct)}</span>
      <span className="text-xs text-mute">{how}</span>
      {c.gap !== null && <span className="text-xs text-mute">{gapNote(c.gap)}</span>}
    </>
  );
}

export function Parallel() {
  const [q, setQ] = useState<ParallelQuery>({ kind: "all", period: "trial", exit: "window" });
  const [data, setData] = useState<ParallelAnswer | null>(null);

  useEffect(() => {
    let current = true;
    const load = (): void => {
      api.parallel(q).then(
        (r) => current && setData(r),
        (err: unknown) => console.error("[panel] parallel strategies failed:", err),
      );
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [q]);

  const p = data?.params;
  const exit = data?.exit ?? q.exit;
  return (
    <div className="flex flex-col gap-(--sec)">
      <div className="flex max-w-[75ch] flex-col gap-1.5 text-mute">
        <p className="m-0">
          <span className="font-medium text-ink">Experimental, no oficial.</span> La única compra oficial es la de la regla de entrada (pestaña Oficial). Aquí se compara con comprar en cuanto se propone, sobre los mismos tokens y con la misma salida, para ver si la regla aporta algo. (Límite y Rebote se quitaron el 7-dic: perdían más que comprar al proponer.)
        </p>
        {p !== undefined && (
          <p className="m-0 text-sm">
            Todas con {money(p.size_usd, false)} y comisión {feePct(p.fee_pct)} en cada compra y cada venta. La misma salida para todas: {exitText(exit, p)}. Se recalcula con los ajustes actuales (Ajustes → Formas de comprar en paralelo).
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-x-8">
        <Tabs label="Puesto en el bloque" value={q.kind} onChange={(kind) => setQ({ ...q, kind })} options={KIND} />
        <Tabs label="Periodo" value={q.period} onChange={(period) => setQ({ ...q, period })} options={PERIOD} />
        <Tabs label="Salida" value={q.exit} onChange={(exit) => setQ({ ...q, exit })} options={EXIT} />
      </div>

      {data === null && <p className="text-mute">Cargando…</p>}
      {data !== null && p !== undefined && (
        <>
          <section aria-label="Resumen por forma de comprar" className="flex flex-col gap-(--gap)">
            <div className={`hidden px-(--panel-pad) ${SUMMARY_COLS}`} aria-hidden="true">
              {["forma de comprar", "compró", "cerradas", "media por operación", "ganan", "resultado"].map((h) => (
                <span key={h} className="label">
                  {tag(h)}
                </span>
              ))}
            </div>
            {ORDER.map((id) => (
              <SummaryRow key={id} id={id} s={data.summary[id]} p={p} exit={exit} leftOut={data.leftOut[id]} />
            ))}
          </section>

          <section aria-label="Cada espera" className="flex flex-col gap-(--gap)">
            <h2 className="m-0 text-lg font-semibold">
              Cada token <span className="num text-base font-normal text-mute">{int(data.rows.length)}</span>
            </h2>
            {data.rows.length === 0 && <p className="text-mute">Nada con estos filtros todavía.</p>}
            {data.rows.length > 0 && (
              <div className={`hidden px-(--panel-pad) ${ROW_COLS}`} aria-hidden="true">
                {["token", ...ORDER.map((id) => strategyText(id, p).name)].map((h) => (
                  <span key={h} className="label">
                    {tag(h)}
                  </span>
                ))}
              </div>
            )}
            {data.rows.map((r) => (
              <Link key={r.watchId} href={`/t/${r.address}`} className={`panel flex flex-wrap items-start gap-x-6 gap-y-3 no-underline ${ROW_COLS}`}>
                <div className="flex min-w-0 basis-full items-center gap-3 lg:basis-auto">
                  <TokenAvatar address={r.address} symbol={r.symbol} image={r.image} size={32} />
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold">
                      ${r.symbol ?? "?"}{" "}
                      <span className={`text-sm font-normal ${r.kind === "chosen" ? "text-accent" : "text-mute"}`}>{r.kind === "chosen" ? "elegido" : `puesto ${int(r.rank)}`}</span>
                    </span>
                    <span className="text-sm text-mute">bloque de las {dateTime(r.startedAt)}</span>
                  </div>
                </div>
                {ORDER.map((id) => (
                  <Cell key={id} label={strategyText(id, p).name}>
                    <Outcome c={r.cells[id]} p={p} exit={exit} />
                  </Cell>
                ))}
              </Link>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
