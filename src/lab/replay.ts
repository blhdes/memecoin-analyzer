// Replays a lab rule over the points (src/lab/points.ts) with the SAME exits as the simulator
// (src/sim/strategies.ts), and builds its yardstick: random points of the same age, same universe,
// same period, same exit. A rule only says something if it beats that yardstick, on tokens that
// migrated after it was frozen. Pure functions; scripts/lab.ts prints and stores the results.
import { ladderExit, simpleExit, simulatedFill, windowExit, type Snap, type StrategyParams, type Trade } from "../sim/strategies.ts";
import type { Point } from "./points.ts";
import { passes, type Rule, type RuleExit } from "./rules.ts";

const HOUR = 3_600_000;

export type Gap = { start: number; end: number };
export type LabTrade = { point: Point; returnPct: number; reason: string };

export function exitHours(exit: RuleExit, p: StrategyParams): number {
  if (exit.mode === "window") return p.window_hours;
  if (exit.mode === "hold") return exit.hours ?? 3;
  return exit.hours ?? p.max_hold_hours;
}

const toSnaps = (p: Point): Snap[] =>
  p.token.snaps.map((s) => ({ at: s.at, price: s.price, liquidity: s.liquidity, buysM5: s.buysM5, sellsM5: s.sellsM5 }));

/**
 * Buys at the point's price (fee + impact, as the simulator does) and sells with the exit. Null when
 * the result isn't known yet, prices don't cover the whole trade, or a data hole falls inside it.
 */
export function tradeAt(point: Point, exit: RuleExit, p: StrategyParams, gaps: Gap[], now: number): LabTrade | null {
  const hours = exitHours(exit, p);
  const end = point.at + hours * HOUR;
  if (end > now || end > point.coveredUntil) return null;
  if (gaps.some((g) => g.start < end && g.end > point.at)) return null;
  const fill = simulatedFill(point.snap.price, point.snap.liquidity, p.size_usd, p.fee_pct);
  const entry = { at: point.at, marketPrice: point.snap.price, price: fill.price, sizeUsd: p.size_usd };
  const snaps = toSnaps(point);
  let trade: Trade;
  if (exit.mode === "window") trade = windowExit(entry, snaps, now, p);
  else if (exit.mode === "ladder") trade = ladderExit(entry, snaps, now, { ...p, max_hold_hours: hours, stop_loss_pct: exit.stop_loss_pct ?? p.stop_loss_pct });
  else if (exit.mode === "hold") trade = simpleExit(entry, snaps, now, { ...p, max_hold_hours: hours, take_profit_pct: 1e12, stop_loss_pct: 100 });
  else
    trade = simpleExit(entry, snaps, now, {
      ...p,
      max_hold_hours: hours,
      take_profit_pct: exit.take_profit_pct ?? p.take_profit_pct,
      stop_loss_pct: exit.stop_loss_pct ?? p.stop_loss_pct,
    });
  if (trade.status !== "closed") return null;
  return { point, returnPct: trade.exit.returnPct, reason: trade.exit.reason };
}

/** The rule's buys: the first allowed age where the token is in the universe and passes `when`. */
export function ruleTrades(rule: Rule, points: Point[], p: StrategyParams, gaps: Gap[], now: number): LabTrade[] {
  const ages = new Set(rule.ages_min);
  const bought = new Set<string>();
  const trades: LabTrade[] = [];
  const ordered = points.filter((pt) => ages.has(pt.ageMin)).sort((a, b) => a.ageMin - b.ageMin);
  for (const pt of ordered) {
    if (bought.has(pt.token.address)) continue;
    if (!passes(rule.universe, pt) || !passes(rule.when, pt)) continue;
    bought.add(pt.token.address);
    const t = tradeAt(pt, rule.exit, p, gaps, now);
    if (t !== null) trades.push(t);
  }
  return trades;
}

/** Every universe point at each age, traded with the rule's exit: the random buys to beat. */
export function baselineByAge(rule: Rule, points: Point[], p: StrategyParams, gaps: Gap[], now: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const pt of points) {
    if (!rule.ages_min.includes(pt.ageMin) || !passes(rule.universe, pt)) continue;
    const t = tradeAt(pt, rule.exit, p, gaps, now);
    if (t === null) continue;
    const list = out.get(pt.ageMin) ?? [];
    list.push(t.returnPct);
    out.set(pt.ageMin, list);
  }
  return out;
}

export type Stats = { n: number; mean: number; median: number; winPct: number; meanWithoutBest: number | null };

export function stats(returns: number[]): Stats | null {
  if (returns.length === 0) return null;
  const s = [...returns].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const median = s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2;
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    n: s.length,
    mean: sum / s.length,
    median,
    winPct: (s.filter((r) => r > 0).length / s.length) * 100,
    meanWithoutBest: s.length > 1 ? (sum - (s.at(-1) ?? 0)) / (s.length - 1) : null,
  };
}

/** Random buys of the same ages, weighted like the rule's buys (each rule buy brings all its age's random buys). */
export function matchedBaseline(trades: LabTrade[], byAge: Map<number, number[]>): number[] {
  return trades.flatMap((t) => byAge.get(t.point.ageMin) ?? []);
}

/** How many different random buys stand behind matchedBaseline (each age counted once). */
export function baselineCount(trades: LabTrade[], byAge: Map<number, number[]>): number {
  return [...new Set(trades.map((t) => t.point.ageMin))].reduce((sum, age) => sum + (byAge.get(age)?.length ?? 0), 0);
}

/** Seeded random numbers, so the same data always gives the same interval. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 90 % interval for "rule mean − random mean of the same ages", resampling the rule's buys (the
 * random side has many more buys and is taken as fixed). Buys of the same hour share the market,
 * so the real uncertainty is wider than this: treat it as the minimum.
 */
export function edgeInterval(trades: LabTrade[], byAge: Map<number, number[]>, runs = 2000): [number, number] | null {
  if (trades.length < 5) return null;
  const ageMean = new Map<number, number>();
  for (const [age, list] of byAge) ageMean.set(age, list.reduce((a, b) => a + b, 0) / list.length);
  const diffs = trades.map((t) => t.returnPct - (ageMean.get(t.point.ageMin) ?? 0));
  const rand = mulberry32(20261208);
  const means: number[] = [];
  for (let i = 0; i < runs; i++) {
    let sum = 0;
    for (let j = 0; j < diffs.length; j++) sum += diffs[Math.floor(rand() * diffs.length)] ?? 0;
    means.push(sum / diffs.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(runs * 0.05)] ?? 0, means[Math.floor(runs * 0.95)] ?? 0];
}
