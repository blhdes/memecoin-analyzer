import {
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  LineSeries,
  LineStyle,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { api, type CandlesAnswer } from "../api.ts";
import { capUsd, madridOffsetSeconds, price } from "../format.ts";
import { isDark, themeColors } from "../theme.ts";

// Candles from GeckoTerminal drawn with Lightweight Charts (TradingView's open library), plus our own
// marks: migration, proposal, simulated buy, DEX paid. Falls back to our 5-min snapshots as a line.
// "1 min" uses our saved copy when GeckoTerminal no longer has it (test week, src/sim/archive.ts).
// Price or market cap: pump.fun supply is fixed, so market cap = price × (market cap / price).

export type Mark = { at: string; label: string; tone: "accent" | "mute" | "up" | "down" };
const TF = [
  { id: "1m", label: "1 min", seconds: 60 },
  { id: "5m", label: "5 min", seconds: 300 },
  { id: "1h", label: "1 h", seconds: 3600 },
  { id: "1d", label: "1 día", seconds: 86400 },
] as const;
type TfId = (typeof TF)[number]["id"];

const local = (unix: number): UTCTimestamp => (unix + madridOffsetSeconds(unix)) as UTCTimestamp;

export function CandleChart({ address, marks, refPrice }: { address: string; marks: Mark[]; refPrice: number | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [tf, setTf] = useState<TfId>("5m");
  const [unit, setUnit] = useState<"price" | "cap">("price");
  const [answer, setAnswer] = useState<CandlesAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setAnswer(null);
    setError(null);
    api.candles(address, tf).then(setAnswer, (err: unknown) => {
      console.error("[panel] candles failed:", err);
      setError("No he podido cargar el gráfico.");
    });
  }, [address, tf]);

  useEffect(() => {
    const el = box.current;
    if (el === null || answer === null) return;
    const c = themeColors(isDark());
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: c.mute, fontFamily: getComputedStyle(el).fontFamily },
      grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: c.mute }, horzLine: { color: c.mute } },
    });
    const supply = answer.supply ?? null;
    const k = unit === "cap" && supply !== null ? supply : 1; // price → market cap
    const priceFormat =
      k === 1
        ? { type: "custom" as const, formatter: (p: number) => (Math.abs(p) < 1e-15 ? "0" : price(p).replace(" $", "")), minMove: 1e-12 } // ~0 is float noise for 0
        : { type: "custom" as const, formatter: (n: number) => capUsd(n), minMove: 1 };

    let times: number[] = [];
    let step = 300;
    const series =
      answer.source === "geckoterminal"
        ? chart.addSeries(CandlestickSeries, {
            upColor: c.up,
            downColor: c.down,
            wickUpColor: c.up,
            wickDownColor: c.down,
            borderVisible: false,
            priceFormat,
          })
        : chart.addSeries(LineSeries, { color: c.ink, lineWidth: 2, priceFormat });

    if (answer.source === "geckoterminal") {
      step = TF.find((t) => t.id === tf)?.seconds ?? 300;
      times = answer.candles.map((k) => k.time);
      series.setData(answer.candles.map((c) => ({ time: local(c.time), open: c.open * k, high: c.high * k, low: c.low * k, close: c.close * k })));
    } else {
      const seen = new Set<number>();
      const points = answer.points
        .map((p) => ({ unix: Math.floor(Date.parse(p.at) / 1000), price: p.price * k }))
        .filter((p) => (seen.has(p.unix) ? false : (seen.add(p.unix), true)));
      times = points.map((p) => p.unix);
      step = 1;
      series.setData(points.map((p) => ({ time: local(p.unix), value: p.price })));
    }

    // A mark sits on the candle that contains its moment; marks outside the chart's range are skipped.
    const first = times[0];
    const last = times[times.length - 1];
    const markers: SeriesMarker<Time>[] = [];
    for (const m of [...marks].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
      const unix = Math.floor(Date.parse(m.at) / 1000);
      if (first === undefined || last === undefined || unix < first || unix > last + step) continue;
      const bucket = step === 1 ? (times.find((t) => t >= unix) ?? last) : Math.floor(unix / step) * step;
      markers.push({ time: local(bucket), position: "aboveBar", shape: "arrowDown", color: c[m.tone], text: m.label });
    }
    createSeriesMarkers(series, markers);
    if (refPrice !== null) {
      series.createPriceLine({ price: refPrice * k, color: c.accent, lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: "al proponer" });
    }
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [answer, marks, refPrice, tf, unit]);

  const canCap = (answer?.supply ?? null) !== null;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <div className="flex gap-4">
          {TF.map((t) => (
            <button key={t.id} type="button" onClick={() => setTf(t.id)} className={`min-h-11 cursor-pointer ${tf === t.id ? "underline underline-offset-4" : "text-mute"}`}>
              {t.label}
            </button>
          ))}
          {canCap && (
            <>
              <span aria-hidden="true" className="self-center text-mute">·</span>
              {(["price", "cap"] as const).map((u) => (
                <button key={u} type="button" onClick={() => setUnit(u)} className={`min-h-11 cursor-pointer ${unit === u ? "underline underline-offset-4" : "text-mute"}`}>
                  {u === "price" ? "Precio" : "Capitalización"}
                </button>
              ))}
            </>
          )}
        </div>
        <span className="flex items-center gap-1.5 text-mute">
          {answer?.source === "snapshots" ? (
            "Nuestras fotos de precio (GeckoTerminal no respondió)"
          ) : answer?.archived === true ? (
            "Copia guardada de GeckoTerminal (1 min)"
          ) : (
            <>
              <img src="/logos/geckoterminal.png" alt="" width={16} height={16} className="rounded-[4px]" />
              GeckoTerminal
            </>
          )}{" "}
          · hora de Madrid
        </span>
      </div>
      {error !== null && <p className="text-down">{error}</p>}
      <div ref={box} className="h-80 w-full" aria-label={unit === "cap" && canCap ? "Gráfico de capitalización" : "Gráfico de precio"} role="img" />
    </div>
  );
}
