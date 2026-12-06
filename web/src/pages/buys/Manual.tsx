import { useCallback, useEffect, useState } from "react";
import { api, type Trade, type TradeTotals } from "../../api.ts";
import { signTone } from "../../components/Tabs.tsx";
import { TradeLine } from "../../components/TradeLine.tsx";
import { int, money, pct } from "../../format.ts";
import { tag } from "../../theme.ts";

// Compras → Manuales: my own paper trades from the ticker pages. Not official.

function Totals({ t }: { t: TradeTotals }) {
  const pnlPct = t.investedUsd > 0 ? (t.pnlUsd / t.investedUsd) * 100 : null;
  const stats = [
    { label: "invertido", value: money(t.investedUsd, false), note: `${int(t.open + t.closed)} ${t.open + t.closed === 1 ? "compra" : "compras"}` },
    { label: "resultado", value: money(t.pnlUsd), tone: signTone(t.pnlUsd), note: `${pct(pnlPct)} · abiertas a precio de ahora` },
    { label: "abiertas", value: int(t.open), note: `valen ${money(t.valueUsd, false)} si vendieras ahora${t.pending > 0 ? ` · ${int(t.pending)} ${t.pending === 1 ? "orden" : "órdenes"} esperando` : ""}` },
    { label: "cerradas", value: int(t.closed), note: t.winRatePct === null ? "ninguna aún" : `ganan ${pct(t.winRatePct, false)} · ${money(t.closedPnlUsd)}` },
  ];
  return (
    <div className="grid grid-cols-2 gap-(--gap) md:grid-cols-4">
      {stats.map((x) => (
        <div key={x.label} className="panel flex flex-col gap-1">
          <span className="label">{tag(x.label)}</span>
          <span className={`num text-2xl ${x.tone ?? ""}`}>{x.value}</span>
          <span className="text-sm text-mute">{x.note}</span>
        </div>
      ))}
    </div>
  );
}

function Group({ title, trades, onChanged }: { title: string; trades: Trade[]; onChanged: () => void }) {
  if (trades.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-(--gap)">
      <h2 className="m-0 text-lg font-semibold">
        {title} <span className="num text-base font-normal text-mute">{int(trades.length)}</span>
      </h2>
      {trades.map((t) => (
        <TradeLine key={t.id} t={t} showToken onChanged={onChanged} />
      ))}
    </section>
  );
}

export function Manual() {
  const [data, setData] = useState<{ trades: Trade[]; totals: TradeTotals } | null>(null);

  const load = useCallback((): void => {
    api.trades().then(setData, (err: unknown) => console.error("[panel] manual trades failed:", err));
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000);
    return () => clearInterval(timer);
  }, [load]);

  if (data === null) return <p className="text-mute">Cargando…</p>;
  const by = (...s: Trade["status"][]): Trade[] => data.trades.filter((t) => s.includes(t.status));

  return (
    <div className="flex flex-col gap-(--sec)">
      <p className="m-0 -mt-3 max-w-[70ch] text-mute">
        Tus operaciones del simulador de la ficha de cada token. No cuentan en los resultados oficiales. Precios de DexScreener (como mucho de hace un minuto) con comisión e impacto al comprar y al vender.
      </p>
      {data.trades.length === 0 ? (
        <p className="text-mute">Aún no has hecho ninguna operación. Abre la ficha de un token y usa el simulador manual, debajo del gráfico.</p>
      ) : (
        <>
          <Totals t={data.totals} />
          <Group title="Abiertas" trades={by("open")} onChanged={load} />
          <Group title="Órdenes esperando" trades={by("pending")} onChanged={load} />
          <Group title="Cerradas" trades={by("closed")} onChanged={load} />
          <Group title="Órdenes sin ejecutar" trades={by("cancelled", "expired")} onChanged={load} />
        </>
      )}
    </div>
  );
}
