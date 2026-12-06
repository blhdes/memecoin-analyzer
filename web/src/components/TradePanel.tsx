import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type TokenTrades, type Trade } from "../api.ts";
import { feePct, money, pct, price, time } from "../format.ts";
import { tag } from "../theme.ts";
import { Tabs } from "./Tabs.tsx";
import { button, TradeLine } from "./TradeLine.tsx";

// The ticker page's manual simulator: buy now or "buy if it drops to…", then sell half or all.
// Paper trading only, and not official. The server sets every price (DexScreener right now).

type Mode = "now" | "limit";
const VALID: { id: "1" | "6" | "24"; label: string }[] = [
  { id: "1", label: "1 h" },
  { id: "6", label: "6 h" },
  { id: "24", label: "24 h" },
];
const input = "num min-h-11 w-28 rounded-(--radius) bg-bg px-3 text-ink placeholder:text-mute";

export function TradePanel({ address, symbol, onTrades }: { address: string; symbol: string | null; onTrades: (trades: Trade[]) => void }) {
  const [data, setData] = useState<TokenTrades | null>(null);
  const [mode, setMode] = useState<Mode>("now");
  const [size, setSize] = useState<string>("");
  const [drop, setDrop] = useState<string>("10");
  const [valid, setValid] = useState<"1" | "6" | "24">("6");
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "up" | "down" } | null>(null);

  const load = useCallback((): void => {
    api.tokenTrades(address).then(
      (d) => {
        setData(d);
        onTrades(d.trades);
      },
      (err: unknown) => console.error("[panel] token trades failed:", err),
    );
  }, [address, onTrades]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30_000); // open positions move: refresh every 30 s
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  if (data === null) return <p className="text-mute">Cargando el simulador…</p>;

  const sizeUsd = size === "" ? data.defaultSizeUsd : Number(size.replace(",", "."));
  const dropPct = Number(drop.replace(",", "."));
  const sizeOk = Number.isFinite(sizeUsd) && sizeUsd >= 1 && sizeUsd <= 1000;
  const dropOk = Number.isFinite(dropPct) && dropPct >= 1 && dropPct <= 90;
  const q = data.quote;
  const impact = q !== null && q.liquidity > 0 ? (sizeUsd / (q.liquidity / 2)) * 100 : null;
  const level = q === null ? null : q.price * (1 - dropPct / 100);
  const canSubmit = sizeOk && (mode === "now" || dropOk) && q !== null && !busy;

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!canSubmit) return;
    if (!armed) {
      setArmed(true); // two steps: a misclick shouldn't add a trade
      return;
    }
    setBusy(true);
    setMessage(null);
    const req = mode === "now" ? ({ mode, sizeUsd } as const) : ({ mode, sizeUsd, dropPct, validHours: Number(valid) as 1 | 6 | 24 } as const);
    api
      .buy(address, req)
      .then(
        () => {
          setMessage({ text: mode === "now" ? "Comprado (simulado)." : "Orden puesta. El bot la mira cada 5 min y te avisa por Telegram si se ejecuta.", tone: "up" });
          load();
        },
        (err: unknown) => {
          console.error("[panel] manual buy failed:", err);
          setMessage({ text: err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : "No se pudo comprar. Mira la consola.", tone: "down" });
        },
      )
      .finally(() => {
        setBusy(false);
        setArmed(false);
      });
  };

  const active = data.trades.filter((t) => t.status === "open" || t.status === "pending");
  const done = data.trades.filter((t) => t.status !== "open" && t.status !== "pending");
  const verb = mode === "now" ? `Comprar ${money(sizeUsd, false)} ahora` : `Poner orden de ${money(sizeUsd, false)}`;

  return (
    <div className="flex flex-col gap-(--gap)">
      <form onSubmit={submit} className="panel flex flex-col gap-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <Tabs<Mode>
            label="Forma de comprar"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setArmed(false);
            }}
            options={[
              { id: "now", label: "Comprar ahora" },
              { id: "limit", label: "Comprar si baja a…" },
            ]}
          />
          <span className="text-sm text-mute">
            {q === null ? "sin precio ahora" : `${price(q.price)} · ${q.live ? `DexScreener ${time(q.at)}` : `última foto del bot ${time(q.at)}`}`}
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <label className="flex flex-col gap-1">
            <span className="label">{tag("importe")}</span>
            <span className="flex items-center gap-2">
              <input inputMode="decimal" value={size} placeholder={String(data.defaultSizeUsd)} onChange={(e) => setSize(e.target.value)} className={input} aria-invalid={!sizeOk} />
              <span className="text-mute">$</span>
            </span>
          </label>
          {mode === "limit" && (
            <>
              <label className="flex flex-col gap-1">
                <span className="label">{tag("si baja un")}</span>
                <span className="flex items-center gap-2">
                  <input inputMode="decimal" value={drop} onChange={(e) => setDrop(e.target.value)} className={input} aria-invalid={!dropOk} />
                  <span className="text-mute">%</span>
                </span>
              </label>
              <div className="flex flex-col gap-1">
                <span className="label">{tag("válida")}</span>
                <Tabs label="Validez de la orden" value={valid} onChange={setValid} options={VALID} />
              </div>
            </>
          )}
          <button type="submit" disabled={!canSubmit} className={`${button} ${armed ? "bg-accent" : "bg-ink"} text-bg disabled:cursor-not-allowed disabled:opacity-50`}>
            {busy ? "Un momento…" : armed ? `Confirmar: ${verb.charAt(0).toLowerCase()}${verb.slice(1)}` : verb}
          </button>
        </div>

        <p className="m-0 text-sm text-mute">
          {mode === "limit" && level !== null && dropOk ? `Se compra si el precio baja a ${price(level)} (el servidor fija el nivel con su precio al poner la orden). ` : ""}
          Comisión {feePct(data.feePct)} al comprar y al vender{impact !== null && sizeOk ? `, impacto ~${pct(impact, false)} con esta liquidez` : ""}. Simulación: no se envía nada a ninguna cartera y no cuenta en los resultados oficiales.
        </p>
        {!sizeOk && <p className="m-0 text-sm text-down">El importe va de 1 a 1.000 $.</p>}
        {mode === "limit" && !dropOk && <p className="m-0 text-sm text-down">La caída va de 1 a 90 %.</p>}
        {message !== null && <p className={`m-0 text-sm ${message.tone === "up" ? "text-up" : "text-down"}`}>{message.text}</p>}
      </form>

      {active.map((t) => (
        <TradeLine key={t.id} t={t} showToken={false} onChanged={load} />
      ))}
      {done.length > 0 && (
        <details className="flex flex-col gap-(--gap)">
          <summary className="min-h-11 cursor-pointer text-sm text-mute">
            {done.length} {done.length === 1 ? "operación terminada" : "operaciones terminadas"} con ${symbol ?? "?"}
          </summary>
          <div className="mt-2 flex flex-col gap-(--gap)">
            {done.map((t) => (
              <TradeLine key={t.id} t={t} showToken={false} onChanged={load} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
