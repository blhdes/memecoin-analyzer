import type { LadderStep, WindowSettings } from "./config.ts";

// When to sell an open position. Pure: no network, no database, so it can be tested on its own.
// "Return" is always the tokens still held, valued with a real sell quote (fees and price impact
// already out), against what those same tokens cost.

/**
 * Frozen into each position when it opens: changing executor.json never changes an open position.
 * Window plans set max_hold_hours to window.hours, so the time limit below works for every exit.
 */
export type ExitPlan = {
  exit: "simple" | "ladder" | "window";
  take_profit_pct: number;
  stop_loss_pct: number;
  ladder: LadderStep[];
  max_hold_hours: number;
  window?: WindowSettings; // only in window plans (older positions don't have it)
};

export type PositionState = {
  openedAt: number;
  costLamports: number;
  tokenAmount: bigint; // bought
  tokenLeft: bigint; // still held
  stepsDone: number; // ladder or window steps already sold
  trailTopPct: number | null; // window exit: best return seen since target_hours (null until then)
};

/** "peak" = window exit, last phase: fell trail_pct from its top since target_hours. */
export type SellReason = "take_profit" | "stop_loss" | "time" | "peak";

export type Decision =
  | { action: "hold"; returnPct: number; trailTopPct: number | null }
  | { action: "sell"; tokens: bigint; reason: SellReason; closes: boolean; returnPct: number; trailTopPct: number | null };

const HOUR = 3_600_000;

/** The resting sell levels of a plan: the ladder's, the window's targets, or none (simple). */
export function stepsOf(plan: ExitPlan): LadderStep[] {
  if (plan.exit === "simple") return [];
  return plan.exit === "window" ? (plan.window?.steps ?? []) : plan.ladder;
}

/** What `tokens` of this position cost, in lamports (a share of the buy). */
export function costOf(p: PositionState, tokens: bigint): number {
  if (p.tokenAmount <= 0n) return 0;
  return (p.costLamports * Number((tokens * 1_000_000n) / p.tokenAmount)) / 1_000_000;
}

export function returnPct(p: PositionState, tokens: bigint, lamports: bigint): number {
  const cost = costOf(p, tokens);
  return cost > 0 ? (Number(lamports) / cost - 1) * 100 : 0;
}

export function decide(p: PositionState, plan: ExitPlan, valueLeft: bigint, now: number): Decision {
  const r = returnPct(p, p.tokenLeft, valueLeft);
  const w = plan.exit === "window" ? plan.window : undefined;
  const top = w !== undefined && now >= p.openedAt + w.target_hours * HOUR ? Math.max(p.trailTopPct ?? r, r) : p.trailTopPct;
  const hold: Decision = { action: "hold", returnPct: r, trailTopPct: top };
  const all = (reason: SellReason): Decision => ({ action: "sell", tokens: p.tokenLeft, reason, closes: true, returnPct: r, trailTopPct: top });

  if (p.tokenLeft <= 0n) return hold;
  if (now >= p.openedAt + plan.max_hold_hours * HOUR) return all("time");
  if (r <= -plan.stop_loss_pct) return all("stop_loss");
  if (plan.exit === "simple") return r >= plan.take_profit_pct ? all("take_profit") : hold;

  const steps = stepsOf(plan);
  const step = steps[p.stepsDone];
  if (step !== undefined && r >= step.at_pct) {
    if (p.stepsDone === steps.length - 1) return all("take_profit");
    const part = (p.tokenAmount * BigInt(Math.round(step.sell_pct * 100))) / 10_000n;
    if (part >= p.tokenLeft) return all("take_profit");
    return { action: "sell", tokens: part, reason: "take_profit", closes: false, returnPct: r, trailTopPct: top };
  }
  // Window, last phase: the top is only known afterwards, so sell once it has fallen trail_pct from it.
  if (w !== undefined && top !== null && 1 + r / 100 <= (1 + top / 100) * (1 - w.trail_pct / 100)) return all("peak");
  return hold;
}
