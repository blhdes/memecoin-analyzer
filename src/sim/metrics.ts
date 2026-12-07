import { simFeePct, type Config } from "../config.ts";
import type { Snap, StrategyId, StrategyParams, StrategyStats, WatchInput } from "./strategies.ts";
import { compareStrategies } from "./strategies.ts";
import type { Performance, PricePoint } from "./tracker.ts";
import { performance } from "./tracker.ts";

// Phase 7: the comparisons decided along the way (improvement 9). Only "matured" entries count
// (their horizon has passed), so every token is judged over the same time span.

export type GroupStats = {
  n: number;
  medianPeakPct: number | undefined;
  reached50Pct: number | undefined; // share of the group that reached +50 % at some point
  reached100Pct: number | undefined;
  meanHorizonPnlPct: number | undefined; // holding until the end of the horizon
  medianMinutesToPeak: number | undefined;
};

/** One entry watch (chosen or not) with its simulated buy, if any. */
export type WatchRow = {
  token_address: string;
  block_id: string;
  kind: "chosen" | "control";
  rank: number | null;
  started_at: string;
  start_price_usd: number | null;
  status: "waiting" | "bought" | "no_entry";
  whales_exited_pp: number | null;
  bought_at: string | null;
  market_price: number | null;
  entry_price: number | null;
  size_usd: number | null;
};

export type Comparisons = {
  algorithm: { chosen: GroupStats; secondThird: GroupStats; randomPeer: GroupStats; rest: GroupStats };
  rule: { atProposal: GroupStats; withRule: GroupStats; notBoughtByRule: GroupStats; bought: number; closed: number };
  minScore: { chosen: GroupStats; bestOfSkippedBlocks: GroupStats };
  whales: { exited: GroupStats; stayed: GroupStats };
};

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function groupStats(perfs: Performance[]): GroupStats {
  const ok = perfs.filter((p) => p.matured && p.peakPct !== undefined);
  const share = (f: (p: Performance) => boolean): number | undefined =>
    ok.length === 0 ? undefined : (ok.filter(f).length / ok.length) * 100;
  const horizon = ok.map((p) => p.horizonPnlPct).filter((v): v is number => v !== undefined);
  return {
    n: ok.length,
    medianPeakPct: median(ok.map((p) => p.peakPct ?? 0)),
    reached50Pct: share((p) => p.reached50),
    reached100Pct: share((p) => p.reached100),
    meanHorizonPnlPct: horizon.length === 0 ? undefined : horizon.reduce((s, v) => s + v, 0) / horizon.length,
    medianMinutesToPeak: median(ok.map((p) => p.minutesToPeak).filter((v): v is number => v !== undefined)),
  };
}

/** Same block → same pick, so the "random peer" doesn't change between briefings. */
function stablePick<T>(items: T[], seed: string): T | undefined {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return items[h % Math.max(1, items.length)];
}

export function computeComparisons(
  rows: WatchRow[],
  pointsByToken: Map<string, PricePoint[]>,
  now: number,
  horizonMs: number,
  feePct: number,
): Comparisons {
  const perfOf = (price: number, at: string, address: string): Performance =>
    performance(price, 1, Date.parse(at), pointsByToken.get(address) ?? [], now, horizonMs);
  // "Buy at proposal": the price when the wait started, with the same fee, for every entry.
  const atProposal = (r: WatchRow): Performance | undefined =>
    r.start_price_usd === null ? undefined : perfOf(r.start_price_usd * (1 + feePct / 100), r.started_at, r.token_address);
  const withRule = (r: WatchRow): Performance | undefined =>
    r.entry_price === null || r.bought_at === null ? undefined : perfOf(r.entry_price, r.bought_at, r.token_address);
  const collect = (list: WatchRow[], f: (r: WatchRow) => Performance | undefined): Performance[] =>
    list.map(f).filter((p): p is Performance => p !== undefined);

  const bought = rows.filter((r) => r.status === "bought");
  const chosen = bought.filter((r) => r.kind === "chosen");
  const others = bought.filter((r) => r.kind === "control");

  const randomPeers = [...new Set(chosen.map((r) => r.block_id))]
    .map((block) => stablePick(others.filter((r) => r.block_id === block), block))
    .filter((r): r is WatchRow => r !== undefined);

  const blocksWithChosen = new Set(rows.filter((r) => r.kind === "chosen").map((r) => r.block_id));
  const bestOfSkipped = rows.filter((r) => r.rank === 1 && !blocksWithChosen.has(r.block_id));
  const whalesKnown = bought.filter((r) => r.whales_exited_pp !== null);

  return {
    algorithm: {
      chosen: groupStats(collect(chosen, withRule)),
      secondThird: groupStats(collect(others.filter((r) => r.rank === 2 || r.rank === 3), withRule)),
      randomPeer: groupStats(collect(randomPeers, withRule)),
      rest: groupStats(collect(others.filter((r) => (r.rank ?? 99) >= 4), withRule)),
    },
    rule: {
      atProposal: groupStats(collect(rows, atProposal)),
      withRule: groupStats(collect(bought, withRule)),
      notBoughtByRule: groupStats(collect(rows.filter((r) => r.status === "no_entry"), atProposal)),
      bought: bought.length,
      closed: rows.filter((r) => r.status !== "waiting").length,
    },
    minScore: {
      chosen: groupStats(collect(rows.filter((r) => r.kind === "chosen"), atProposal)),
      bestOfSkippedBlocks: groupStats(collect(bestOfSkipped, atProposal)),
    },
    whales: {
      exited: groupStats(collect(whalesKnown.filter((r) => (r.whales_exited_pp ?? 0) > 0), withRule)),
      stayed: groupStats(collect(whalesKnown.filter((r) => (r.whales_exited_pp ?? 0) <= 0), withRule)),
    },
  };
}

// The parallel ways to buy (src/sim/strategies.ts), fed from the same rows as the comparisons.

export function strategyParams(config: Config): StrategyParams {
  return {
    ...config.strategies,
    max_wait_hours: config.entry.max_wait_hours,
    fee_pct: simFeePct(config),
    size_usd: config.simulation.buy_usd,
  };
}

export function toWatchInput(r: WatchRow): WatchInput {
  return {
    kind: r.kind,
    startedAt: Date.parse(r.started_at),
    startPrice: r.start_price_usd,
    lateral:
      r.bought_at === null || r.entry_price === null
        ? null
        : { at: Date.parse(r.bought_at), marketPrice: r.market_price, entryPrice: r.entry_price, sizeUsd: r.size_usd ?? 0 },
    lateralClosed: r.status !== "waiting",
  };
}

export function computeStrategies(
  rows: WatchRow[],
  snapsByToken: Map<string, Snap[]>,
  now: number,
  params: StrategyParams,
  onlyChosen = false,
): Record<StrategyId, StrategyStats> {
  const watches = rows
    .filter((r) => !onlyChosen || r.kind === "chosen")
    .map((r) => ({ input: toWatchInput(r), snaps: snapsByToken.get(r.token_address) ?? [] }));
  return compareStrategies(watches, now, params);
}
