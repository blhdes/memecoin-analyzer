import { readFileSync } from "node:fs";

// executor.json, checked by hand (no zod here: the executor uses Node built-ins only, so no npm
// package can ever reach the wallet key it will hold). A wrong value stops it with a clear error.

export type LadderStep = { at_pct: number; sell_pct: number };

export type ExecConfig = {
  /** "ensayo": real Jupiter prices and routes, nothing signed or sent. "real" is not built yet. */
  mode: "ensayo";
  /** The (simulated) wallet: a buy needs this much free SOL, counting what open positions hold and what sells brought back. */
  bankroll_sol: number;
  /** SOL spent on each official buy. */
  size_sol: number;
  /** Positions open at the same time; more official buys are skipped. */
  max_open: number;
  /** Total loss (realized + open, since the executor started) that stops new buys. */
  max_loss_sol: number;
  exit: "simple" | "ladder";
  /** Simple exit: sell everything at +X %. */
  take_profit_pct: number;
  /** Both exits: sell what is left at −X %. */
  stop_loss_pct: number;
  /** Ladder exit: each step sells sell_pct % of the whole buy when the price is at +at_pct %; the last step sells what is left. */
  ladder: LadderStep[];
  /** Both exits: sell what is left after this. */
  max_hold_hours: number;
  /** How often open positions are priced (each one is a Jupiter quote). */
  check_seconds: number;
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
  if (o.exit !== "simple" && o.exit !== "ladder") throw new Error('executor.json: "exit" must be "simple" or "ladder"');
  if (typeof o.database !== "string" || o.database.length === 0) throw new Error('executor.json: "database" must be a path');

  if (!Array.isArray(o.ladder) || o.ladder.length === 0 || o.ladder.length > 5) {
    throw new Error('executor.json: "ladder" must list 1 to 5 steps');
  }
  const ladder = o.ladder.map((step: unknown, i: number): LadderStep => {
    if (typeof step !== "object" || step === null) throw new Error(`executor.json: ladder step ${i + 1} must be an object`);
    const s = step as Record<string, unknown>;
    return { at_pct: num(s, "at_pct", 1, 10_000), sell_pct: num(s, "sell_pct", 1, 100) };
  });
  for (let i = 1; i < ladder.length; i++) {
    if ((ladder[i]?.at_pct ?? 0) <= (ladder[i - 1]?.at_pct ?? 0)) {
      throw new Error("executor.json: ladder steps must go up (each at_pct above the one before)");
    }
  }

  const bankroll = num(o, "bankroll_sol", 0.01, 1000);
  const size = num(o, "size_sol", 0.001, 10);
  if (size > bankroll) throw new Error('executor.json: "size_sol" can\'t be more than "bankroll_sol"');
  return {
    mode: "ensayo",
    bankroll_sol: bankroll,
    size_sol: size,
    max_open: num(o, "max_open", 1, 20),
    max_loss_sol: num(o, "max_loss_sol", 0.001, 100),
    exit: o.exit,
    take_profit_pct: num(o, "take_profit_pct", 1, 10_000),
    stop_loss_pct: num(o, "stop_loss_pct", 1, 99),
    ladder,
    max_hold_hours: num(o, "max_hold_hours", 0.1, 168),
    check_seconds: num(o, "check_seconds", 3, 300),
    slippage_bps: num(o, "slippage_bps", 10, 5000),
    database: o.database,
  };
}
