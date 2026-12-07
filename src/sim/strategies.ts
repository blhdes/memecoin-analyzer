// Ways to buy ("formas de comprar"), simulated in parallel on the same tokens and judged with the
// same exit: the simple one (sell at +X % or cut at −Y %, or sell after N hours), the ladder one
// (sell in up to three parts at rising levels, same cut and time limit) or the window one (3 h from
// the buy: targets, then the last hour's top, then sell whatever is left). Pure functions over the
// saved 5-min price snapshots, with no imports, so the web panel can run them in the browser too.
// Nothing is stored: every result is recomputed from the snapshots with the current settings, so a
// change in Ajustes also changes the past (handy for comparing, but easy to over-fit: be careful).
// Every decision only looks at snapshots up to that moment, never ahead.

// "limit" (order X % below the proposal price) and "rebound" (first rise after a V-shaped drop) were
// removed on 2026-12-07: both lost more than buying at the proposal (code in git, commit bd485ef).
export type StrategyId = "at_proposal" | "lateral";
export const STRATEGY_IDS: StrategyId[] = ["at_proposal", "lateral"];

export type Snap = { at: number; price: number; liquidity: number; buysM5: number; sellsM5: number };

export type StrategyParams = {
  take_profit_pct: number;
  stop_loss_pct: number;
  max_hold_hours: number;
  ladder_1_pct: number; // ladder exit: sell a part at +X %...
  ladder_1_sell_pct: number; // ...this share of the whole buy...
  ladder_2_pct: number; // ...another part at +Y %...
  ladder_2_sell_pct: number; // ...this share of the whole buy...
  ladder_3_pct: number; // ...and the rest at +Z % (same stop loss and time limit as the simple exit)
  // Window exit (user's rule, 2026-12-07): everything is sold within window_hours of the buy, so the
  // slot frees up for the next proposals. Same stop loss as the other exits.
  window_hours: number; // sell whatever is left at this point
  window_target_hours: number; // until then only the targets (and the cut) can sell...
  window_1_pct: number; // ...a part at +X %...
  window_1_sell_pct: number; // ...this share of the whole buy...
  window_2_pct: number; // ...and the rest at +Y % (both targets stay on the whole window)
  window_trail_pct: number; // after window_target_hours: sell the rest when it falls this much from its top since then
  max_wait_hours: number; // how long a strategy may wait to buy (same as the entry rule's wait)
  fee_pct: number; // paid on the buy and again on the sell
  size_usd: number;
};

/** One wait for an entry (chosen token or block peer), as the strategies need it. */
export type WatchInput = {
  kind: "chosen" | "control";
  startedAt: number; // the proposal (block close)
  startPrice: number | null; // market price at that moment
  /** The entry rule's own buy ("lateral"), if it bought. */
  lateral: { at: number; marketPrice: number | null; entryPrice: number; sizeUsd: number } | null;
  lateralClosed: boolean; // the entry rule stopped waiting (bought or gave up)
};

export type Entry = { at: number; marketPrice: number; price: number; sizeUsd: number };
export type ExitMode = "simple" | "ladder" | "window";
/**
 * returnPct is the whole position's result. In the ladder and window exits, `sold` lists the parts
 * sold on the way (level reached and when; empty in the simple exit), and the final reason is about
 * the rest. "peak" = window exit, last hour: the price fell window_trail_pct from its top.
 */
export type SoldPart = { at: number; levelPct: number };
export type ExitReason = "take_profit" | "stop_loss" | "time" | "peak";
export type Exit = { at: number; marketPrice: number; reason: ExitReason; returnPct: number; sold: SoldPart[] };

export type Trade =
  | { status: "waiting" } // may still buy
  | { status: "no_entry" } // never bought within the wait
  | { status: "open"; entry: Entry; returnPct: number | null; sold?: SoldPart[] } // bought, no exit yet (latest price, after selling costs; ladder: some parts may be sold)
  | { status: "closed"; entry: Entry; exit: Exit };

const HOUR = 3_600_000;

/** Price impact of our size on a constant-product pool, in %. */
function impactPct(liquidityUsd: number, sizeUsd: number): number {
  return liquidityUsd > 0 ? (sizeUsd / (liquidityUsd / 2)) * 100 : 100;
}

/** Simulated buy fill: market price + fee + price impact. */
export function simulatedFill(price: number, liquidityUsd: number, sizeUsd: number, feePct: number) {
  const impact = impactPct(liquidityUsd, sizeUsd);
  return { price: price * (1 + (feePct + impact) / 100), impactPct: impact };
}

/** What a sell at `marketPrice` returns over the effective entry price, in % (fee and impact paid again). */
function sellReturnPct(marketPrice: number, liquidityUsd: number, entry: Entry, feePct: number): number {
  const net = marketPrice * (1 - (feePct + impactPct(liquidityUsd, entry.sizeUsd)) / 100);
  return (net / entry.price - 1) * 100;
}

function entryAt(at: number, marketPrice: number, liquidity: number, p: StrategyParams): Entry {
  return { at, marketPrice, price: simulatedFill(marketPrice, liquidity, p.size_usd, p.fee_pct).price, sizeUsd: p.size_usd };
}

/** Latest snapshot at or before `at` (the market as it was then). */
function snapAt(snaps: Snap[], at: number): Snap | undefined {
  let found: Snap | undefined;
  for (const s of snaps) {
    if (s.at > at) break;
    found = s;
  }
  return found;
}

type EntryResult = Entry | "waiting" | "no_entry";

/** Buy right when the token is proposed, at that moment's price. */
function atProposal(w: WatchInput, snaps: Snap[], p: StrategyParams): EntryResult {
  const before = snapAt(snaps, w.startedAt);
  const price = w.startPrice ?? before?.price;
  if (price === undefined || price <= 0) return "no_entry";
  return entryAt(w.startedAt, price, before?.liquidity ?? 0, p);
}

/** The entry rule that already runs live ("price goes sideways after the drop"), renamed. */
function lateral(w: WatchInput): EntryResult {
  if (w.lateral !== null) {
    const { at, marketPrice, entryPrice, sizeUsd } = w.lateral;
    return { at, marketPrice: marketPrice ?? entryPrice, price: entryPrice, sizeUsd };
  }
  return w.lateralClosed ? "no_entry" : "waiting";
}

/**
 * Simple exit. Take profit is a resting sell order: it fills at its level as the price goes
 * through it. Stop loss is checked on each snapshot: memecoins fall in jumps, so it fills at the
 * snapshot's price, often well below the stop (that's the honest, pessimistic reading).
 */
export function simpleExit(entry: Entry, snaps: Snap[], now: number, p: StrategyParams): Trade {
  const end = entry.at + p.max_hold_hours * HOUR;
  const tpLevel = entry.price * (1 + p.take_profit_pct / 100);
  const slLevel = entry.price * (1 - p.stop_loss_pct / 100);
  let last: Snap | undefined;
  for (const s of snaps) {
    if (s.at <= entry.at) continue;
    if (s.at > end) break;
    if (s.price >= tpLevel) {
      return { status: "closed", entry, exit: { at: s.at, marketPrice: tpLevel, reason: "take_profit", returnPct: sellReturnPct(tpLevel, s.liquidity, entry, p.fee_pct), sold: [] } };
    }
    if (s.price <= slLevel) {
      return { status: "closed", entry, exit: { at: s.at, marketPrice: s.price, reason: "stop_loss", returnPct: sellReturnPct(s.price, s.liquidity, entry, p.fee_pct), sold: [] } };
    }
    last = s;
  }
  const returnPct = last === undefined ? null : sellReturnPct(last.price, last.liquidity, entry, p.fee_pct);
  if (now < end || last === undefined) return { status: "open", entry, returnPct };
  return { status: "closed", entry, exit: { at: last.at, marketPrice: last.price, reason: "time", returnPct: returnPct ?? 0, sold: [] } };
}

type LadderStep = { levelPct: number; share: number };

/** The ladder's parts, in rising order, each a share of the whole buy; the last one takes what is left. */
export function ladderSteps(p: StrategyParams): LadderStep[] {
  return toSteps([
    { levelPct: p.ladder_1_pct, sellPct: p.ladder_1_sell_pct },
    { levelPct: p.ladder_2_pct, sellPct: p.ladder_2_sell_pct },
    { levelPct: p.ladder_3_pct, sellPct: 100 },
  ]);
}

/** The window exit's two targets, same shape as the ladder's parts. */
export function windowSteps(p: StrategyParams): LadderStep[] {
  return toSteps([
    { levelPct: p.window_1_pct, sellPct: p.window_1_sell_pct },
    { levelPct: p.window_2_pct, sellPct: 100 },
  ]);
}

function toSteps(raw: { levelPct: number; sellPct: number }[]): LadderStep[] {
  const steps: LadderStep[] = [];
  let left = 1;
  let level = -Infinity;
  for (const r of raw) {
    if (left <= 1e-9) break;
    level = Math.max(level, r.levelPct);
    const share = Math.min(Math.max(r.sellPct, 0) / 100, left);
    if (share <= 0) continue;
    steps.push({ levelPct: level, share });
    left -= share;
  }
  return steps;
}

/**
 * Ladder exit: resting sell orders for each part at its level, and the same stop loss as the simple
 * exit for whatever is still held (checked on each snapshot, so it can fill lower). The result is
 * the whole position's: each part weighted by its share, with fee and impact paid on every sell.
 */
export function ladderExit(entry: Entry, snaps: Snap[], now: number, p: StrategyParams): Trade {
  return steppedExit(entry, snaps, now, p, { steps: ladderSteps(p), holdHours: p.max_hold_hours, trail: null });
}

/**
 * Window exit: the same resting orders, now the two targets, for the whole window, and the same
 * stop loss. After window_target_hours it also follows the top price since then and sells the rest
 * when the price falls window_trail_pct from it (the top itself is only known afterwards, so this is
 * the live way to sell "near the top"; checked on each snapshot, so it can fill lower). At
 * window_hours whatever is left is sold, so the slot frees up for new proposals.
 */
export function windowExit(entry: Entry, snaps: Snap[], now: number, p: StrategyParams): Trade {
  const holdHours = Math.max(p.window_hours, 0.1);
  const trail = { fromHours: Math.min(p.window_target_hours, holdHours), pct: p.window_trail_pct };
  return steppedExit(entry, snaps, now, p, { steps: windowSteps(p), holdHours, trail });
}

type SteppedPlan = { steps: LadderStep[]; holdHours: number; trail: { fromHours: number; pct: number } | null };

function steppedExit(entry: Entry, snaps: Snap[], now: number, p: StrategyParams, plan: SteppedPlan): Trade {
  const end = entry.at + plan.holdHours * HOUR;
  const steps = plan.steps;
  const trailFrom = plan.trail === null ? Infinity : entry.at + plan.trail.fromHours * HOUR;
  let top: number | null = null; // highest price since trailFrom
  const slLevel = entry.price * (1 - p.stop_loss_pct / 100);
  const sold: SoldPart[] = [];
  let soldShare = 0;
  let realized = 0; // share-weighted returns of the parts already sold
  const whole = (restPct: number): number => realized + (1 - soldShare) * restPct;
  const close = (s: Snap, marketPrice: number, reason: Exit["reason"], restPct: number): Trade => ({
    status: "closed",
    entry,
    exit: { at: s.at, marketPrice, reason, returnPct: whole(restPct), sold },
  });
  let last: Snap | undefined;
  for (const s of snaps) {
    if (s.at <= entry.at) continue;
    if (s.at > end) break;
    for (const step of steps.slice(sold.length)) {
      const level = entry.price * (1 + step.levelPct / 100);
      if (s.price < level) break;
      realized += step.share * sellReturnPct(level, s.liquidity, entry, p.fee_pct);
      soldShare += step.share;
      sold.push({ at: s.at, levelPct: step.levelPct });
      if (sold.length === steps.length) return close(s, level, "take_profit", 0);
    }
    if (s.price <= slLevel) return close(s, s.price, "stop_loss", sellReturnPct(s.price, s.liquidity, entry, p.fee_pct));
    if (plan.trail !== null && s.at >= trailFrom) {
      top = Math.max(top ?? s.price, s.price);
      if (s.price <= top * (1 - plan.trail.pct / 100)) return close(s, s.price, "peak", sellReturnPct(s.price, s.liquidity, entry, p.fee_pct));
    }
    last = s;
  }
  if (last === undefined) return { status: "open", entry, returnPct: null, sold };
  const restPct = sellReturnPct(last.price, last.liquidity, entry, p.fee_pct);
  if (now < end) return { status: "open", entry, returnPct: whole(restPct), sold };
  return close(last, last.price, "time", restPct);
}

export function runStrategy(id: StrategyId, w: WatchInput, snaps: Snap[], now: number, p: StrategyParams, exit: ExitMode = "simple"): Trade {
  const e =
    id === "at_proposal" ? atProposal(w, snaps, p) : lateral(w);
  if (e === "waiting" || e === "no_entry") return { status: e };
  if (exit === "window") return windowExit(e, snaps, now, p);
  return exit === "ladder" ? ladderExit(e, snaps, now, p) : simpleExit(e, snaps, now, p);
}

export type StrategyStats = {
  watches: number; // waits where this strategy already decided (bought or gave up)
  bought: number;
  open: number;
  closed: number;
  takeProfit: number;
  stopLoss: number;
  timeExit: number;
  peakExit: number; // window exit: sold in the last hour after falling from its top
  firstSold: number; // ladder and window exits: closed trades that sold at least their first part
  winRatePct: number | undefined; // closed trades that made money after costs
  meanReturnPct: number | undefined; // the main measure: average closed trade, costs included
  medianReturnPct: number | undefined;
  pnlUsd: number; // closed trades
  openPnlUsd: number; // open trades at their latest price, as if sold now
};

function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function strategyStats(trades: Trade[]): StrategyStats {
  const closed = trades.flatMap((t) => (t.status === "closed" ? [t] : []));
  const open = trades.flatMap((t) => (t.status === "open" ? [t] : []));
  const returns = closed.map((t) => t.exit.returnPct);
  const usd = (size: number, pct: number): number => (size * pct) / 100;
  return {
    watches: trades.filter((t) => t.status !== "waiting").length,
    bought: closed.length + open.length,
    open: open.length,
    closed: closed.length,
    takeProfit: closed.filter((t) => t.exit.reason === "take_profit").length,
    stopLoss: closed.filter((t) => t.exit.reason === "stop_loss").length,
    timeExit: closed.filter((t) => t.exit.reason === "time").length,
    peakExit: closed.filter((t) => t.exit.reason === "peak").length,
    firstSold: closed.filter((t) => t.exit.sold.length > 0).length,
    winRatePct: closed.length === 0 ? undefined : (returns.filter((r) => r > 0).length / closed.length) * 100,
    meanReturnPct: closed.length === 0 ? undefined : returns.reduce((s, r) => s + r, 0) / closed.length,
    medianReturnPct: median(returns),
    pnlUsd: closed.reduce((s, t) => s + usd(t.entry.sizeUsd, t.exit.returnPct), 0),
    openPnlUsd: open.reduce((s, t) => s + usd(t.entry.sizeUsd, t.returnPct ?? 0), 0),
  };
}

/** Every strategy over the same waits, so they are compared on exactly the same tokens. */
export function compareStrategies(
  watches: { input: WatchInput; snaps: Snap[] }[],
  now: number,
  p: StrategyParams,
  exit: ExitMode = "simple",
): Record<StrategyId, StrategyStats> {
  const out = {} as Record<StrategyId, StrategyStats>;
  for (const id of STRATEGY_IDS) {
    out[id] = strategyStats(watches.map((w) => runStrategy(id, w.input, w.snaps, now, p, exit)));
  }
  return out;
}
