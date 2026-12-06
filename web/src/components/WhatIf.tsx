import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { computeScore, type ScoreWeights } from "../../../src/analysis/scoreFormula.ts";
import { api, type Period, type WhatIfBlock, type WhatIfCandidate } from "../api.ts";
import { dateTime, int, pct } from "../format.ts";
import { signTone, Tabs } from "./Tabs.tsx";

// "¿Y si…?": every past block re-ranked with the weights being edited, using the bot's own formula
// (scoreFormula.ts) over each candidate's signals as they were when the block closed. Nothing is
// saved here: it only shows which tokens would have been sent and how they did afterwards.

const FEW = 30;

type Side = { sent: number; measured: number; medianPeak: number | null; reached50: number | null; meanHorizon: number | null; matured: number };
type Change = { block: WhatIfBlock; before: { c: WhatIfCandidate; score: number } | null; after: { c: WhatIfCandidate; score: number } | null; best: number };

function median(v: number[]): number | null {
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

function side(chosen: WhatIfCandidate[]): Side {
  const measured = chosen.filter((c) => c.perf?.peakPct != null);
  const matured = measured.filter((c) => c.perf?.matured === true && c.perf.horizonPnlPct !== null);
  return {
    sent: chosen.length,
    measured: measured.length,
    medianPeak: median(measured.map((c) => c.perf?.peakPct ?? 0)),
    reached50: measured.length === 0 ? null : (measured.filter((c) => c.perf?.reached50 === true).length / measured.length) * 100,
    meanHorizon: matured.length === 0 ? null : matured.reduce((s, c) => s + (c.perf?.horizonPnlPct ?? 0), 0) / matured.length,
    matured: matured.length,
  };
}

/** Best candidate of a block under these weights (ties keep the original order), and its score. */
function rank(block: WhatIfBlock, w: ScoreWeights): { c: WhatIfCandidate; score: number } | null {
  let best: { c: WhatIfCandidate; score: number } | null = null;
  for (const c of block.candidates) {
    const score = computeScore(c.input, w).score;
    if (best === null || score > best.score) best = { c, score };
  }
  return best;
}

const who = (x: { c: WhatIfCandidate; score: number } | null): string => (x === null ? "nada" : `$${x.c.symbol ?? "?"} (${int(x.score)})`);

export function WhatIf({ weights, minScore, saved }: { weights: ScoreWeights; minScore: number; saved: { weights: ScoreWeights; minScore: number } }) {
  const [period, setPeriod] = useState<Period>("7d");
  const [data, setData] = useState<{ horizonHours: number; blocks: WhatIfBlock[] } | null>(null);

  useEffect(() => {
    let current = true;
    api.whatIf(period).then(
      (r) => current && setData(r),
      (err: unknown) => console.error("[panel] what-if failed:", err),
    );
    return () => {
      current = false;
    };
  }, [period]);

  const result = useMemo(() => {
    if (data === null) return null;
    let checked = 0;
    let matching = 0;
    const actual: WhatIfCandidate[] = [];
    const next: WhatIfCandidate[] = [];
    const changes: Change[] = [];
    for (const b of data.blocks) {
      for (const c of b.candidates) {
        checked++;
        if (computeScore(c.input, saved.weights).score === c.storedScore) matching++;
      }
      const before = b.sent === null ? null : (b.candidates.find((c) => c.address === b.sent) ?? null);
      if (before !== null) actual.push(before);
      const top = rank(b, weights);
      const after = top !== null && top.score >= minScore ? top : null;
      if (after !== null) next.push(after.c);
      if ((before?.address ?? null) !== (after?.c.address ?? null)) {
        changes.push({
          block: b,
          before: before === null ? null : { c: before, score: computeScore(before.input, weights).score },
          after,
          best: top?.score ?? 0,
        });
      }
    }
    return { checked, matching, actual: side(actual), next: side(next), changes };
  }, [data, weights, minScore, saved]);

  const rows: { label: string; get: (s: Side) => string; tone?: (s: Side) => string }[] = [
    { label: "Bloques con envío", get: (s) => int(s.sent) },
    { label: "Máximo mediano del elegido", get: (s) => pct(s.medianPeak), tone: (s) => signTone(s.medianPeak) },
    { label: "Elegidos que llegan a +50 %", get: (s) => (s.reached50 === null ? "·" : pct(s.reached50, false)) },
    {
      label: `Resultado medio a ${data?.horizonHours ?? 24} h`,
      get: (s) => (s.matured === 0 ? "sin datos" : `${pct(s.meanHorizon)} (n ${int(s.matured)})`),
      tone: (s) => signTone(s.meanHorizon),
    },
  ];

  return (
    <section aria-labelledby="ysi" className="panel flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="ysi" className="m-0 text-base font-semibold">
          ¿Y si…?
        </h3>
        <Tabs label="Bloques a recalcular" value={period} onChange={setPeriod} options={[{ id: "24h", label: "24 h" }, { id: "7d", label: "7 días" }, { id: "all", label: "Todo" }]} />
      </div>
      <p className="m-0 text-sm text-mute">Los bloques pasados, puntuados otra vez con los valores de esta página. No guarda nada.</p>
      {result === null ? (
        <p className="m-0 text-mute">Cargando…</p>
      ) : data?.blocks.length === 0 ? (
        <p className="m-0 text-mute">Ningún bloque en este periodo.</p>
      ) : (
        <>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-left">
                <th className="label py-1 pr-3 font-normal">
                  <span className="sr-only">Medida</span>
                </th>
                <th className="label py-1 pr-3 text-right font-normal">Lo que pasó</th>
                <th className="label py-1 text-right font-normal text-accent">¿Y si…?</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td className="py-1.5 pr-3 text-mute">{r.label}</td>
                  <td className={`num py-1.5 pr-3 text-right ${r.tone?.(result.actual) ?? ""}`}>{r.get(result.actual)}</td>
                  <td className={`num py-1.5 text-right ${r.tone?.(result.next) ?? ""}`}>{r.get(result.next)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="m-0 text-xs text-mute">
            {result.changes.length === 0 ? "Con estos valores no cambia ningún bloque." : `Cambia el envío en ${int(result.changes.length)} de ${int(data?.blocks.length ?? 0)} bloques.`}
            {Math.min(result.actual.measured, result.next.measured) < FEW && " Pocos datos: menos de 30 elegidos medidos, las diferencias pueden ser azar."}
            {" Los % son el máximo de cada token tras el cierre del bloque."}
            {` Reconstrucción: ${int(result.matching)} de ${int(result.checked)} puntuaciones coinciden con las que el bot guardó.`}
          </p>
          {result.changes.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm">
              {result.changes.slice(0, 12).map((ch) => (
                <li key={ch.block.blockId} className="flex flex-wrap items-baseline gap-x-2">
                  <span className="num w-[11ch] shrink-0 text-mute">{dateTime(ch.block.blockId)}</span>
                  <span className="text-mute">{who(ch.before)}</span>
                  {ch.before?.c.perf?.peakPct != null && <span className={`num ${signTone(ch.before.c.perf.peakPct)}`}>{pct(ch.before.c.perf.peakPct)}</span>}
                  <span className="text-mute">→</span>
                  {ch.after === null ? (
                    <span className="text-mute">nada (el mejor saca {int(ch.best)})</span>
                  ) : (
                    <Link href={`/t/${ch.after.c.address}`}>{who(ch.after)}</Link>
                  )}
                  {ch.after?.c.perf?.peakPct != null && <span className={`num ${signTone(ch.after.c.perf.peakPct)}`}>{pct(ch.after.c.perf.peakPct)}</span>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
