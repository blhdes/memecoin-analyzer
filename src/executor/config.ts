import { readFileSync } from "node:fs";

// executor.json, checked by hand (no zod here: the executor uses Node built-ins only, so no npm
// package can ever reach the wallet key it will hold). A wrong value stops it with a clear error.

export type LadderStep = { at_pct: number; sell_pct: number };

/**
 * Window exit (user's rule, 2026-12-07): everything is sold within `hours` of the buy, so the slot
 * frees up for new proposals. Until `target_hours` only the targets (`steps`, resting all the window)
 * and the stop loss sell; after that it also sells what is left once it falls `trail_pct` % from its
 * top since then (the top itself is only known afterwards).
 */
export type WindowSettings = { hours: number; target_hours: number; steps: LadderStep[]; trail_pct: number };

export type ExecConfig = {
  /** "ensayo": real Jupiter prices and routes, nothing signed or sent. "real" is not built yet. */
  mode: "ensayo";
  /** The (simulated) wallet: a buy needs this much free SOL, counting what open positions hold and what sells brought back. */
  bankroll_sol: number;
  /** SOL spent on each official buy. */
  size_sol: number;
  /**
   * Positions open at the same time; more official buys are skipped. null = no cap: it buys while
   * the wallet has free SOL (user's call, 2026-12-07, for the ensayo).
   */
  max_open: number | null;
  /**
   * Total loss (realized + open, since the executor started) that stops new buys. null = no limit:
   * losses never stop new buys (user's call, 2026-12-07, for the ensayo).
   */
  max_loss_sol: number | null;
  exit: "simple" | "ladder" | "window";
  /** Simple exit: sell everything at +X %. */
  take_profit_pct: number;
  /** Every exit: sell what is left at −X %. */
  stop_loss_pct: number;
  /** Ladder exit: each step sells sell_pct % of the whole buy when the price is at +at_pct %; the last step sells what is left. */
  ladder: LadderStep[];
  /** Simple and ladder exits: sell what is left after this (the window exit uses window.hours). */
  max_hold_hours: number;
  /** Window exit settings (read even when another exit is active, so switching is one word). */
  window: WindowSettings;
  /** How often open positions are priced (each one is a Jupiter quote). */
  check_seconds: number;
  /**
   * Solana priority fee paid on every transaction (each buy and each sell), in SOL. Jupiter's quotes
   * don't include it; with 0.1 SOL buys, 0.003 SOL is ~3 % a side. Counted in "ensayo" as if paid.
   */
  priority_fee_sol: number;
  /** Max slippage for the real swaps (not used in "ensayo"). */
  slippage_bps: number;
  database: string;
};

function num(o: Record<string, unknown>, key: string, min: number, max: number): number {
  const v = o[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
    throw new Error(`executor.json: "${key}" must be a number from ${min} to ${max} (got ${JSON.stringify(v)})`);
  }
  return v;
}

/** A list of rising sell steps (ladder or window targets). */
function steps(list: unknown, name: string): LadderStep[] {
  if (!Array.isArray(list) || list.length === 0 || list.length > 5) {
    throw new Error(`executor.json: "${name}" must list 1 to 5 steps`);
  }
  const out = list.map((step: unknown, i: number): LadderStep => {
    if (typeof step !== "object" || step === null) throw new Error(`executor.json: ${name} step ${i + 1} must be an object`);
    const s = step as Record<string, unknown>;
    return { at_pct: num(s, "at_pct", 1, 10_000), sell_pct: num(s, "sell_pct", 1, 100) };
  });
  for (let i = 1; i < out.length; i++) {
    if ((out[i]?.at_pct ?? 0) <= (out[i - 1]?.at_pct ?? 0)) {
      throw new Error(`executor.json: ${name} steps must go up (each at_pct above the one before)`);
    }
  }
  return out;
}

export function loadExecConfig(path = "executor.json"): ExecConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`executor.json: can't read or parse ${path}`, { cause: err });
  }
  if (typeof raw !== "object" || raw === null) throw new Error("executor.json: must be an object");
  const o = raw as Record<string, unknown>;

  if (o.mode === "real") {
    throw new Error('executor.json: "real" mode is not built yet (no wallet, no signing). Use "ensayo".');
  }
  if (o.mode !== "ensayo") throw new Error(`executor.json: "mode" must be "ensayo" (got ${JSON.stringify(o.mode)})`);
  if (o.exit !== "simple" && o.exit !== "ladder" && o.exit !== "window") throw new Error('executor.json: "exit" must be "simple", "ladder" or "window"');
  if (typeof o.database !== "string" || o.database.length === 0) throw new Error('executor.json: "database" must be a path');

  const ladder = steps(o.ladder, "ladder");

  if (typeof o.window !== "object" || o.window === null) throw new Error('executor.json: "window" must be an object');
  const w = o.window as Record<string, unknown>;
  const window: WindowSettings = {
    hours: num(w, "hours", 0.5, 24),
    target_hours: num(w, "target_hours", 0, 24),
    steps: steps(w.steps, "window.steps"),
    trail_pct: num(w, "trail_pct", 1, 90),
  };
  if (window.target_hours > window.hours) throw new Error('executor.json: "window.target_hours" can\'t be more than "window.hours"');

  const bankroll = num(o, "bankroll_sol", 0.01, 1000);
  const size = num(o, "size_sol", 0.001, 10);
  if (size > bankroll) throw new Error('executor.json: "size_sol" can\'t be more than "bankroll_sol"');
  return {
    mode: "ensayo",
    bankroll_sol: bankroll,
    size_sol: size,
    max_open: o.max_open === null ? null : num(o, "max_open", 1, 20),
    max_loss_sol: o.max_loss_sol === null ? null : num(o, "max_loss_sol", 0.001, 100),
    exit: o.exit,
    take_profit_pct: num(o, "take_profit_pct", 1, 10_000),
    stop_loss_pct: num(o, "stop_loss_pct", 1, 99),
    ladder,
    max_hold_hours: num(o, "max_hold_hours", 0.1, 168),
    window,
    check_seconds: num(o, "check_seconds", 3, 300),
    priority_fee_sol: num(o, "priority_fee_sol", 0, 0.05),
    slippage_bps: num(o, "slippage_bps", 10, 5000),
    database: o.database,
  };
}
