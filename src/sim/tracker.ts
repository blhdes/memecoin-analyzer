// Phase 7: performance of a simulated buy, from the saved price snapshots. Pure functions.
// There is no sell simulator yet (v2): PnL is "if you were still holding". "Reached +50 %" is the
// stand-in for a take-profit exit.

export type PricePoint = { at: number; price: number };

export type Performance = {
  /** Latest known price vs entry, in % (undefined: no price after the entry yet). */
  pnlPct: number | undefined;
  pnlUsd: number | undefined;
  currentPrice: number | undefined;
  /** Best price reached after the entry, in % over the entry price (≥ 0 only if it ever went up). */
  peakPct: number | undefined;
  minutesToPeak: number | undefined;
  /** Worst price after the entry, in % (negative = below the entry). */
  maxDrawdownPct: number | undefined;
  reached50: boolean;
  reached100: boolean;
  /** Price at the end of the horizon (or latest if the horizon hasn't passed yet). */
  horizonPnlPct: number | undefined;
  matured: boolean; // the horizon has fully passed, so it can be compared with others fairly
  points: number;
};

const pct = (price: number, entry: number): number => (price / entry - 1) * 100;

/**
 * @param entryPrice effective entry price (fees and impact included)
 * @param horizonMs peaks, drawdown and "reached" are measured only inside [entry, entry + horizon],
 *   so a 2-hour-old buy and a 40-hour-old one are compared over the same time span.
 */
export function performance(
  entryPrice: number,
  sizeUsd: number,
  entryAt: number,
  points: PricePoint[],
  now: number,
  horizonMs: number,
): Performance {
  const after = points.filter((p) => p.at > entryAt && p.price > 0);
  const inHorizon = after.filter((p) => p.at <= entryAt + horizonMs);
  const latest = after.at(-1);
  const horizonEnd = inHorizon.at(-1);
  const empty = inHorizon.length === 0;

  let peak = inHorizon[0];
  let low = inHorizon[0];
  for (const p of inHorizon) {
    if (peak === undefined || p.price > peak.price) peak = p;
    if (low === undefined || p.price < low.price) low = p;
  }
  const peakPct = peak === undefined ? undefined : pct(peak.price, entryPrice);
  const pnlPct = latest === undefined ? undefined : pct(latest.price, entryPrice);

  return {
    pnlPct,
    pnlUsd: pnlPct === undefined ? undefined : (sizeUsd * pnlPct) / 100,
    currentPrice: latest?.price,
    peakPct,
    minutesToPeak: peak === undefined ? undefined : Math.round((peak.at - entryAt) / 60_000),
    maxDrawdownPct: low === undefined ? undefined : pct(low.price, entryPrice),
    reached50: !empty && (peakPct ?? -100) >= 50,
    reached100: !empty && (peakPct ?? -100) >= 100,
    horizonPnlPct: horizonEnd === undefined ? undefined : pct(horizonEnd.price, entryPrice),
    matured: now >= entryAt + horizonMs,
    points: after.length,
  };
}
