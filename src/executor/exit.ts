import type { LadderStep } from "./config.ts";

// When to sell an open position. Pure: no network, no database, so it can be tested on its own.
// "Return" is always the tokens still held, valued with a real sell quote (fees and price impact
// already out), against what those same tokens cost.

/** Frozen into each position when it opens: changing executor.json never changes an open position. */
export type ExitPlan = {
  exit: "simple" | "ladder";
  take_profit_pct: number;
  stop_loss_pct: number;
  ladder: LadderStep[];
  max_hold_hours: number;
};

export type PositionState = {
  openedAt: number;
  costLamports: number;
  tokenAmount: bigint; // bought
  tokenLeft: bigint; // still held
  stepsDone: number; // ladder steps already sold
};

export type Decision =
  | { action: "hold"; returnPct: number }
  | { action: "sell"; tokens: bigint; reason: "take_profit" | "stop_loss" | "time"; closes: boolean; returnPct: number };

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
  const all = (reason: "take_profit" | "stop_loss" | "time"): Decision => ({ action: "sell", tokens: p.tokenLeft, reason, closes: true, returnPct: r });

  if (p.tokenLeft <= 0n) return { action: "hold", returnPct: r };
  if (now >= p.openedAt + plan.max_hold_hours * 3_600_000) return all("time");
  if (r <= -plan.stop_loss_pct) return all("stop_loss");
  if (plan.exit === "simple") return r >= plan.take_profit_pct ? all("take_profit") : { action: "hold", returnPct: r };

  const step = plan.ladder[p.stepsDone];
  if (step === undefined || r < step.at_pct) return { action: "hold", returnPct: r };
  if (p.stepsDone === plan.ladder.length - 1) return all("take_profit");
  const part = (p.tokenAmount * BigInt(Math.round(step.sell_pct * 100))) / 10_000n;
  if (part >= p.tokenLeft) return all("take_profit");
  return { action: "sell", tokens: part, reason: "take_profit", closes: false, returnPct: r };
}
