// Holes in the 5-min snapshots (power cuts, the tower switched off, every source down) and the
// results they could have changed. A result only stops counting when the hole could have changed
// it: the same calculation runs again with the hole filled from GeckoTerminal 1-min candles and
// the two are compared. If they match, the hole didn't matter and the result keeps counting.
// Pure functions (no imports with side effects): scripts/gap-effects.ts reads the database,
// fetches the candles and stores the verdicts in gap_effects, which the panel reads.
import type { Config } from "../config.ts";
import { runStrategy, STRATEGY_IDS, type ExitMode, type Snap, type StrategyId, type StrategyParams, type Trade, type WatchInput } from "./strategies.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const SNAPSHOT_EVERY_MS = 5 * MIN; // the tracker's rhythm (detection.check_minutes)
/** A pause longer than this between snapshot rounds is a hole (rounds come every ~5 min). */
export const MIN_GAP_MS = 12 * MIN;
export const EXIT_MODES: ExitMode[] = ["window", "simple", "ladder"];
const EXEC_COSTS_PCT = 12; // the executor's round-trip costs, in points of return (generous on purpose)

export const GAPS_SCHEMA = `
CREATE TABLE IF NOT EXISTS data_gaps (
  start_at TEXT PRIMARY KEY, -- last snapshot before the hole
  end_at   TEXT NOT NULL     -- first snapshot after it
);
CREATE TABLE IF NOT EXISTS gap_candles (
  token_address TEXT NOT NULL,
  gap_start     TEXT NOT NULL,
  candles_json  TEXT NOT NULL, -- GeckoTerminal 1-min candles around the hole: [[unix, high, low, close], ...]
  fetched_at    TEXT NOT NULL,
  PRIMARY KEY (token_address, gap_start)
);
-- One row per result that stops counting. target 'watch' = entry_watch.id: arm lateral or
-- at_proposal with exit simple | ladder | window (that trade), arm lateral with exit 'all' (the
-- entry rule itself is in doubt), arm peak with exit 'all' (Compras → Oficial's best moment).
-- target 'exec' = exec_positions.id (arm exec, exit 'all').
CREATE TABLE IF NOT EXISTS gap_effects (
  target     TEXT NOT NULL CHECK (target IN ('watch', 'exec')),
  ref_id     INTEGER NOT NULL,
  arm        TEXT NOT NULL,
  exit       TEXT NOT NULL,
  gap_start  TEXT NOT NULL,
  reason     TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (target, ref_id, arm, exit)
);
`;

export type Gap = { start: number; end: number };
export type Candle = { t: number; high: number; low: number; close: number }; // t = start of the minute (ms)
export type GapReason = "entry" | "exit" | "peak" | "exec_time" | "exec_cut" | "exec_target" | "exec_trail";

/** Holes between snapshot rounds. `rounds` = [first, last] snapshot time of each minute that has any. */
export function findGaps(rounds: [number, number][], minGapMs = MIN_GAP_MS): Gap[] {
  const sorted = [...rounds].sort((a, b) => a[0] - b[0]);
  const out: Gap[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const before = sorted[i - 1];
    const after = sorted[i];
    if (before !== undefined && after !== undefined && after[0] - before[1] > minGapMs) out.push({ start: before[1], end: after[0] });
  }
  return out;
}

/** Was the token being followed when the hole began? (a snapshot shortly before it) */
export function trackedAt(real: Snap[], gap: Gap): boolean {
  return real.some((s) => s.at <= gap.start && s.at >= gap.start - 2 * SNAPSHOT_EVERY_MS);
}

/**
 * The snapshots the tracker would have taken during the hole: every 5 min from the token's last
 * real one, at the close of the last finished minute (no trade in a minute = same price as before).
 * Liquidity and trade counts can't be rebuilt from candles: liquidity stays at its last value.
 */
export function fillGap(real: Snap[], candles: Candle[], gap: Gap): Snap[] {
  const base = real.filter((s) => s.at <= gap.start).at(-1);
  if (base === undefined) return real;
  const next = real.find((s) => s.at > gap.start)?.at ?? gap.end;
  const sorted = [...candles].sort((a, b) => a.t - b.t);
  const added: Snap[] = [];
  let price = base.price;
  let i = 0;
  for (let at = base.at + SNAPSHOT_EVERY_MS; at < next - MIN; at += SNAPSHOT_EVERY_MS) {
    for (let c = sorted[i]; c !== undefined && c.t + MIN <= at; c = sorted[++i]) {
      if (c.t + MIN > base.at) price = c.close; // a minute that finished after the last real snapshot
    }
    added.push({ at, price, liquidity: base.liquidity, buysM5: 0, sellsM5: 0 });
  }
  return [...real, ...added].sort((a, b) => a.at - b.at);
}

/**
 * The entry rule's price conditions at time t, as src/sim/entry.ts checks them (peak since the
 * first snapshot, sideways window, last price above the window's low). Buys and liquidity are
 * left out: candles can't rebuild them.
 */
export function priceConditions(series: Snap[], t: number, rules: Config["entry"]): boolean {
  const upTo = series.filter((s) => s.at <= t);
  const window = upTo.filter((s) => s.at >= t - rules.window_minutes * MIN);
  const needed = Math.max(2, Math.floor(rules.window_minutes / 5) - 1);
  const last = window.at(-1);
  if (last === undefined || window.length < needed) return false;
  const peak = Math.max(...upTo.map((s) => s.price));
  const low = Math.min(...window.map((s) => s.price));
  const high = Math.max(...window.map((s) => s.price));
  if (peak <= 0 || low <= 0) return false;
  return (
    ((peak - last.price) / peak) * 100 >= rules.min_drop_from_peak_pct &&
    ((high - low) / low) * 100 <= rules.max_range_pct &&
    last.price > low
  );
}

/**
 * Could the hole have changed what the entry rule did between `from` and `until`? Compared at every
 * moment the rule looked (real snapshots) or would have looked (the filled ones). During the hole
 * the real rule didn't look at all. Also catches a peak hidden in the hole, which changes the
 * "dropped from its peak" condition for the rest of the wait.
 */
export function entryChanged(real: Snap[], filled: Snap[], gap: Gap, from: number, until: number, rules: Config["entry"]): boolean {
  const ticks = [...new Set(filled.map((s) => s.at))].filter((t) => t >= Math.max(from, gap.start) && t <= until).sort((a, b) => a - b);
  for (const t of ticks) {
    const looked = !(t > gap.start && t < gap.end);
    const a = looked && priceConditions(real, t, rules);
    const b = priceConditions(filled, t, rules);
    if (a !== b) return true;
  }
  return false;
}

/** What a trade ends up being worth, for comparing two runs (the exit time alone doesn't matter). */
function outcome(t: Trade): string {
  if (t.status === "closed") return `closed ${t.exit.reason} ${t.exit.returnPct.toFixed(1)} ${t.exit.sold.length}`;
  if (t.status === "open") return `open ${t.returnPct?.toFixed(1) ?? "-"} ${t.sold?.length ?? 0}`;
  return t.status;
}

/** The parallel trades (both ways to buy × every exit) whose result changes when the hole is filled. */
export function tradesChanged(input: WatchInput, real: Snap[], filled: Snap[], now: number, p: StrategyParams): { arm: StrategyId; exit: ExitMode }[] {
  const out: { arm: StrategyId; exit: ExitMode }[] = [];
  for (const arm of STRATEGY_IDS)
    for (const exit of EXIT_MODES)
      if (outcome(runStrategy(arm, input, real, now, p, exit)) !== outcome(runStrategy(arm, input, filled, now, p, exit))) out.push({ arm, exit });
  return out;
}

/**
 * Compras → Oficial measures each wait's best moment from its 5-min snapshots (buy or proposal
 * onwards). Did the hole hide a higher price than any snapshot shows?
 */
export function peakHidden(real: Snap[], candles: Candle[], gap: Gap, from: number): boolean {
  if (from >= gap.end) return false;
  const seen = real.filter((s) => s.at > from).map((s) => s.price);
  const hidden = candles.filter((c) => c.t + 60_000 > Math.max(from, gap.start) && c.t < gap.end).map((c) => c.high);
  if (hidden.length === 0) return false;
  return Math.max(...hidden) > (seen.length === 0 ? 0 : Math.max(...seen));
}

export type ExecPlan = { stop_loss_pct: number; window: { hours: number; target_hours: number; steps: { at_pct: number }[] } };

/**
 * An executor position (quotes every 10 s) open during the hole: did the hole hide anything its
 * window exit acts on? Checked on 1-min highs and lows, so a quick dip or spike counts too.
 */
export function execChanged(openedAt: number, closedAt: number | null, entryPrice: number, plan: ExecPlan, candles: Candle[], gap: Gap): GapReason | null {
  if (openedAt >= gap.end || (closedAt !== null && closedAt <= gap.start)) return null;
  const end = openedAt + plan.window.hours * HOUR;
  if (end <= gap.start) return null;
  if (end < gap.end) return "exec_time";
  const inGap = candles.filter((c) => c.t + MIN > Math.max(openedAt, gap.start) && c.t < gap.end);
  // The executor's cut is on its net value (priority fee 0.003 SOL a side on 0.1 SOL, impact, Jupiter
  // fee: ~10-12 % round trip), so it fires on a smaller market drop than stop_loss_pct.
  const cut = entryPrice * (1 - Math.max(0, plan.stop_loss_pct - EXEC_COSTS_PCT) / 100);
  if (inGap.some((c) => c.low <= cut)) return "exec_cut";
  const firstTarget = plan.window.steps[0];
  if (firstTarget !== undefined && inGap.some((c) => c.high >= entryPrice * (1 + firstTarget.at_pct / 100))) return "exec_target";
  if (openedAt + plan.window.target_hours * HOUR < gap.end) return "exec_trail"; // its last phase follows a top it couldn't see
  return null;
}
