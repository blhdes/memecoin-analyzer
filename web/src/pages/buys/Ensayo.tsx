import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { api, type ExecAnswer, type ExecFill, type ExecPlan, type ExecPosition } from "../../api.ts";
import { signTone } from "../../components/Tabs.tsx";
import { TokenAvatar } from "../../components/TokenAvatar.tsx";
import { ago, dateTime, int, pct, sol, time } from "../../format.ts";
import { tag } from "../../theme.ts";
import { gapNote } from "../../gap.ts";

// Compras → Ensayo: the executor (service memecoin-exec) following the official buys as if with real
// money, priced with real Jupiter quotes, but with no wallet: nothing is signed or sent. Read-only.

const COLS = "lg:grid lg:grid-cols-[minmax(200px,1.6fr)_repeat(4,minmax(0,1fr))] lg:items-center lg:gap-4";

const NB = "\u00a0"; // keeps a number and its unit on the same line
const whole = (n: number): string => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n))}${NB}%`;

function planText(p: ExecPlan): string {
  const tail = `corte a −${p.stop_loss_pct}${NB}% · lo que quede se vende a las ${p.max_hold_hours}${NB}h`;
  if (p.exit === "simple") return `salida simple: todo a +${p.take_profit_pct}${NB}% · ${tail}`;
  const list = p.exit === "window" ? (p.window?.steps ?? []) : p.ladder;
  const steps = list.map((s, i) => `${i === list.length - 1 ? "el resto" : `${s.sell_pct}${NB}%`} a +${s.at_pct}${NB}%`).join(", ");
  if (p.exit === "window" && p.window !== undefined) {
    return `salida ventana ${p.window.hours}${NB}h: ${steps} · desde las ${p.window.target_hours}${NB}h vende al caer un ${p.window.trail_pct}${NB}% desde su máximo · ${tail}`;
  }
  return `salida escalonada: ${steps} · ${tail}`;
}

const CLOSE_TEXT: Record<NonNullable<ExecPosition["closeReason"]>, string> = {
  take_profit: "todo vendido con beneficio",
  stop_loss: "corte",
  time: "vendida por tiempo",
  peak: "vendida en la última fase, al caer desde su máximo",
  no_route: "Jupiter no encontró ruta para venderla: se da por perdida",
};

function fillText(f: ExecFill): string {
  if (f.side === "buy") {
    const impact = f.impactPct === null ? "" : ` · impacto ${pct(Math.abs(f.impactPct), false)}`;
    const fee = f.feeBps === null ? "" : ` · comisión Jupiter ${pct(f.feeBps / 100, false)}`;
    return `${dateTime(f.at)} compra ${sol(f.sol)}${impact}${fee}${f.router === null ? "" : ` · ${f.router}`}`;
  }
  const why = f.reason === "stop_loss" ? "corte" : f.reason === "time" ? "por tiempo" : f.reason === "peak" ? "última fase" : f.reason === "no_route" ? "sin ruta" : "venta";
  return `${dateTime(f.at)} ${why} del ${int(f.sharePct)}${NB}% a ${f.returnPct === null ? "·" : whole(f.returnPct)} → ${sol(f.sol)}`;
}

function Cell({ label, value, note, tone = "" }: { label: string; value: string; note?: string; tone?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="label">{tag(label)}</span>
      <span className={`num ${tone}`}>{value}</span>
      {note !== undefined && <span className="text-xs text-mute">{note}</span>}
    </div>
  );
}

function Position({ p, currentPlan }: { p: ExecPosition; currentPlan: string | null }) {
  const open = p.status === "open";
  const status = open
    ? `abierta desde ${dateTime(p.openedAt)}${p.leftPct < 99.95 ? ` · queda el ${int(p.leftPct)} %` : ""}`
    : `${dateTime(p.openedAt)} → ${dateTime(p.closedAt)} · ${p.closeReason === null ? "cerrada" : CLOSE_TEXT[p.closeReason]}`;
  const ownPlan = planText(p.plan);
  return (
    <article className="panel flex flex-col gap-3">
      <div className={`flex flex-wrap items-start gap-x-6 gap-y-3 ${COLS}`}>
        <div className="flex min-w-0 basis-full items-center gap-3 lg:basis-auto">
          <Link href={`/t/${p.address}`} className="shrink-0 no-underline">
            <TokenAvatar address={p.address} symbol={p.symbol} image={p.image} size={36} />
          </Link>
          <div className="flex min-w-0 flex-col">
            <Link href={`/t/${p.address}`} className="truncate font-semibold no-underline">
              ${p.symbol ?? "?"}
            </Link>
            <span className="text-sm text-mute">{status}</span>
            {p.gap !== null && <span className="text-xs text-mute">{gapNote(p.gap)}</span>}
          </div>
        </div>
        <Cell label="coste" value={sol(p.costSol)} />
        {open ? (
          <Cell label="lo que queda vale" value={sol(p.valueSol)} note={p.checkedAt === null ? "sin precio aún" : `Jupiter ${time(p.checkedAt)}`} />
        ) : (
          <Cell label="recuperado" value={sol(p.soldSol)} />
        )}
        <Cell label={open ? "si vendieras ahora" : "resultado"} value={sol(p.pnlSol, true)} note={pct(p.pnlPct)} tone={signTone(p.pnlSol)} />
        <Cell label="máximo · mínimo" value={`${p.peakPct === null ? "·" : whole(p.peakPct)} · ${p.lowPct === null ? "·" : whole(p.lowPct)}`} note="de lo que se tenía, en cada revisión" />
      </div>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm text-mute">
        {p.fills.map((f, i) => (
          <li key={`${f.at}-${i}`} className="num">
            {fillText(f)}
          </li>
        ))}
        {currentPlan !== null && ownPlan !== currentPlan && <li>abrió con otra {ownPlan}</li>}
      </ul>
    </article>
  );
}

function Totals({ d }: { d: ExecAnswer }) {
  const t = d.totals;
  const max = d.settings?.max_loss_sol ?? null;
  // No limit (max_loss_sol null): an old stop in the executor's state no longer blocks anything.
  const unlimited = d.settings !== null && d.settings.max_loss_sol === null;
  const stopped = !unlimited && d.loss.stoppedAt !== null;
  const bankroll = d.settings?.bankroll_sol ?? null;
  const stats = [
    {
      label: "cartera",
      value: sol(bankroll === null ? null : bankroll + t.walletPnlSol, false, false),
      unit: true,
      note: `empezó con ${sol(bankroll)} · libre ${sol(t.freeSol)}`,
    },
    {
      label: "resultado",
      value: sol(t.pnlSol, true, false),
      unit: true,
      tone: signTone(t.pnlSol),
      note: `${pct(t.investedSol > 0 ? (t.pnlSol / t.investedSol) * 100 : null)} sobre ${sol(t.investedSol)} en ${int(t.open + t.closed)} ${t.open + t.closed === 1 ? "compra" : "compras"} · abiertas al último precio${t.leftOut > 0 ? ` · ${int(t.leftOut)} sin contar por el apagón` : ""}`,
    },
    {
      label: "cerradas",
      value: int(t.closed),
      note: t.winRatePct === null ? "ninguna aún" : `ganan ${pct(t.winRatePct, false)} · ${sol(t.closedPnlSol, true)}`,
    },
    {
      label: "límite de pérdida",
      value: stopped ? "parado" : sol(d.loss.pnlSol, true, false),
      unit: !stopped,
      tone: stopped ? "text-down" : signTone(d.loss.pnlSol),
      note: stopped
        ? `desde ${dateTime(d.loss.stoppedAt)}: no compra más (las abiertas siguen)`
        : unlimited
          ? `sin límite: sigue comprando aunque pierda · cuenta desde ${dateTime(d.loss.sinceAt)}`
          : `de −${sol(max)} · cuenta desde ${dateTime(d.loss.sinceAt)}`,
    },
  ];
  return (
    <div className="grid grid-cols-2 gap-(--gap) md:grid-cols-4">
      {stats.map((x) => (
        <div key={x.label} className="panel flex flex-col gap-1">
          <span className="label">{tag(x.label)}</span>
          <span className={`num text-2xl ${x.tone ?? ""}`}>
            {x.value}
            {x.unit === true && <span className="text-base text-mute">{NB}SOL</span>}
          </span>
          <span className="text-sm text-mute">{x.note}</span>
        </div>
      ))}
    </div>
  );
}

function Group({ title, items, currentPlan }: { title: string; items: ExecPosition[]; currentPlan: string | null }) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-(--gap)">
      <h2 className="m-0 text-lg font-semibold">
        {title} <span className="num text-base font-normal text-mute">{int(items.length)}</span>
      </h2>
      {items.map((p) => (
        <Position key={p.id} p={p} currentPlan={currentPlan} />
      ))}
    </section>
  );
}

export function Ensayo() {
  const [data, setData] = useState<ExecAnswer | null>(null);

  const load = useCallback((): void => {
    api.exec().then(setData, (err: unknown) => console.error("[panel] executor ensayo failed:", err));
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  if (data === null) return <p className="text-mute">Cargando…</p>;
  const s = data.settings;
  const currentPlan = s === null ? null : planText(s.plan);
  const open = data.positions.filter((p) => p.status === "open");
  const closed = data.positions.filter((p) => p.status === "closed");

  return (
    <div className="flex flex-col gap-(--sec)">
      <div className="-mt-3 flex max-w-[75ch] flex-col gap-1.5 text-mute">
        <p className="m-0">
          <span className="font-medium text-ink">Ensayo, sin dinero.</span> El ejecutor sigue cada compra oficial como si fuera de verdad, con precios y rutas reales de Jupiter (comisiones e impacto incluidos), pero no hay cartera: nada se firma ni se envía.
        </p>
        {s !== null && (
          <p className="m-0 text-sm">
            Cartera simulada de {sol(s.bankroll_sol)} · {sol(s.size_sol)} por compra{s.priority_fee_sol !== undefined && s.priority_fee_sol > 0 && <> + {sol(s.priority_fee_sol)} de tarifa de prioridad en cada compra y venta</>} · {s.max_open === null ? "sin máximo de abiertas (hasta agotar el saldo)" : <>máx. {int(s.max_open)} abiertas</>} · {s.max_loss_sol === null ? "sin límite de pérdida" : <>deja de comprar a −{sol(s.max_loss_sol)}</>} · {currentPlan} · mira el precio cada {int(s.check_seconds)} s. Se cambia en <code>executor.json</code>; cada posición sigue con la salida con la que abrió.
          </p>
        )}
        {data.settingsError !== null && <p className="m-0 text-sm text-down">No se pudo leer executor.json: {data.settingsError}</p>}
        {open.length > 0 && !data.watching && (
          <p className="m-0 text-sm text-down">
            Las abiertas no tienen precio nuevo desde {data.lastCheckAt === null ? "que se abrieron" : ago(data.lastCheckAt)}: ¿está parado el servicio memecoin-exec? (Estado)
          </p>
        )}
      </div>

      {data.positions.length === 0 && data.skips.length === 0 ? (
        <p className="text-mute">Aún no hay ninguna. La primera llegará con la próxima compra oficial (la regla de entrada del token elegido).</p>
      ) : (
        <>
          <Totals d={data} />
          <Group title="Abiertas" items={open} currentPlan={currentPlan} />
          <Group title="Cerradas" items={closed} currentPlan={currentPlan} />
          {data.skips.length > 0 && (
            <section aria-label="No compradas" className="flex flex-col gap-(--gap)">
              <h2 className="m-0 text-lg font-semibold">
                No compradas <span className="num text-base font-normal text-mute">{int(data.skips.length)}</span>
              </h2>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {data.skips.map((k) => (
                  <li key={`${k.at}-${k.address}`} className="text-sm">
                    <span className="num text-mute">{dateTime(k.at)}</span>{" "}
                    <Link href={`/t/${k.address}`} className="font-semibold no-underline">
                      ${k.symbol ?? "?"}
                    </Link>{" "}
                    <span className="text-mute">· {k.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
