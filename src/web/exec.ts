import type { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { loadExecConfig, type ExecConfig } from "../executor/config.ts";
import type { ExitPlan } from "../executor/exit.ts";
import type { Db } from "../db.ts";
import { createGapMarks, type GapMark } from "./gapMarks.ts";
import { mayHaveImage } from "./images.ts";

// Compras → Ensayo: what the executor (src/executor/, service memecoin-exec) is doing with the
// official buys, priced with real Jupiter quotes. Read-only: the panel never tells the executor to
// buy or sell. Amounts in SOL here (the database keeps lamports).

const LAMPORTS = 1e9;
const ALIVE_MS = 2 * 60_000; // an open position priced less than this ago = the executor is watching

export type ExecFillView = {
  at: string;
  side: "buy" | "sell";
  reason: string | null;
  sol: number;
  sharePct: number; // of the tokens bought
  returnPct: number | null; // sells: over what that part cost
  impactPct: number | null;
  feeBps: number | null;
  router: string | null;
};
export type ExecPositionView = {
  id: number;
  address: string;
  symbol: string | null;
  image: boolean;
  openedAt: string;
  status: "open" | "closed";
  closedAt: string | null;
  closeReason: "take_profit" | "stop_loss" | "time" | "peak" | "no_route" | null; // "peak" read from the closing fill (see executor/schema.ts)
  costSol: number;
  soldSol: number; // sells so far
  leftPct: number; // share of the tokens still held
  valueSol: number | null; // open: what is left, as if sold at the last quote
  pnlSol: number | null; // sold + value − cost
  pnlPct: number | null;
  gap: GapMark | null; // a hole in the data (power cut) could have changed it: kept in the wallet, out of the results
  peakPct: number | null; // best and worst return of the tokens held, seen at each check
  lowPct: number | null;
  checkedAt: string | null;
  plan: ExitPlan;
  fills: ExecFillView[];
};
export type ExecSkipView = { at: string; address: string; symbol: string | null; reason: string };
export type ExecAnswer = {
  settings: Pick<ExecConfig, "mode" | "bankroll_sol" | "size_sol" | "max_open" | "max_loss_sol" | "check_seconds" | "priority_fee_sol"> & { plan: ExitPlan } | null;
  settingsError: string | null;
  watching: boolean;
  lastCheckAt: string | null;
  loss: { sinceAt: string | null; pnlSol: number; stoppedAt: string | null };
  // Results (open … winRatePct) leave out positions a hole in the data could have changed (gap).
  // walletPnlSol counts them all: every buy spent simulated money. leftOut = how many were left out.
  totals: {
    open: number;
    closed: number;
    investedSol: number;
    pnlSol: number;
    closedPnlSol: number;
    winRatePct: number | null;
    freeSol: number | null;
    walletPnlSol: number;
    leftOut: number;
  };
  positions: ExecPositionView[];
  skips: ExecSkipView[];
};

function readSettings(): { settings: ExecAnswer["settings"]; error: string | null } {
  try {
    const c = loadExecConfig();
    const { mode, bankroll_sol, size_sol, max_open, max_loss_sol, check_seconds, priority_fee_sol, exit, take_profit_pct, stop_loss_pct, ladder, max_hold_hours, window } = c;
    // Same as planOf() in the executor: a window plan's time limit is window.hours.
    const plan: ExitPlan =
      exit === "window"
        ? { exit, take_profit_pct, stop_loss_pct, ladder, max_hold_hours: window.hours, window }
        : { exit, take_profit_pct, stop_loss_pct, ladder, max_hold_hours };
    return { settings: { mode, bankroll_sol, size_sol, max_open, max_loss_sol, check_seconds, priority_fee_sol, plan }, error: null };
  } catch (err) {
    console.error("[web] can't read executor.json:", err);
    return { settings: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The stored close reason, except the window exit's last-phase sale: stored as "time", its fill says "peak". */
function closeReasonOf(stored: unknown, fills: Record<string, unknown>[]): ExecPositionView["closeReason"] {
  if (stored === null || stored === undefined) return null;
  const lastSell = fills.filter((f) => f.side === "sell").at(-1);
  if (stored === "time" && lastSell?.reason === "peak") return "peak";
  return String(stored) as ExecPositionView["closeReason"];
}

export function createExecView(db: DatabaseSync) {
  const positions = db.prepare(
    `SELECT p.id, p.token_address, p.opened_at, p.status, p.closed_at, p.close_reason, p.cost_lamports, p.token_amount,
            p.token_left, p.exit_json, p.last_value_lamports, p.last_checked_at, p.peak_return_pct, p.low_return_pct,
            t.symbol, t.image_url, t.metadata_uri
     FROM exec_positions p LEFT JOIN tokens t ON t.address = p.token_address
     ORDER BY p.opened_at DESC LIMIT 200`,
  );
  const fills = db.prepare(
    `SELECT position_id, at, side, reason, token_amount, lamports, return_pct, impact_pct, fee_bps, router
     FROM exec_fills WHERE position_id IN (SELECT id FROM exec_positions ORDER BY opened_at DESC LIMIT 200) ORDER BY at, id`,
  );
  const skips = db.prepare(
    `SELECT s.at, s.token_address, s.reason, t.symbol FROM exec_skips s LEFT JOIN tokens t ON t.address = s.token_address
     ORDER BY s.at DESC LIMIT 50`,
  );
  const state = db.prepare("SELECT key, value FROM exec_state");
  const cashFlows = db.prepare(`SELECT COALESCE(SUM(CASE WHEN side = 'sell' THEN lamports ELSE -lamports END), 0) AS flow FROM exec_fills`);
  const lastCheck = db.prepare("SELECT MAX(last_checked_at) AS at FROM exec_positions WHERE status = 'open'");
  const gapMarks = createGapMarks(db);

  return {
    list(now = Date.now()): ExecAnswer {
      const { settings, error } = readSettings();
      const st = new Map(state.all().map((r) => [String(r.key), String(r.value)]));
      const marks = gapMarks.load();

      const fillsBy = new Map<number, (Record<string, unknown>)[]>();
      for (const f of fills.all()) {
        const id = Number(f.position_id);
        const list = fillsBy.get(id) ?? [];
        list.push(f);
        fillsBy.set(id, list);
      }

      const out = positions.all().map((r): ExecPositionView => {
        const id = Number(r.id);
        const bought = BigInt(String(r.token_amount));
        const share = (tokens: bigint): number => (bought > 0n ? Number((tokens * 100_000n) / bought) / 1000 : 0);
        const costSol = Number(r.cost_lamports) / LAMPORTS;
        const own = fillsBy.get(id) ?? [];
        const soldSol = own.filter((f) => f.side === "sell").reduce((s, f) => s + Number(f.lamports) / LAMPORTS, 0);
        const open = r.status === "open";
        const valueSol = open && r.last_value_lamports !== null ? Number(r.last_value_lamports) / LAMPORTS : null;
        const pnlSol = open ? (valueSol === null ? null : soldSol + valueSol - costSol) : soldSol - costSol;
        return {
          id,
          address: String(r.token_address),
          symbol: r.symbol === null ? null : String(r.symbol),
          image: mayHaveImage({ image_url: r.image_url === null ? null : String(r.image_url), metadata_uri: r.metadata_uri === null ? null : String(r.metadata_uri) }),
          openedAt: String(r.opened_at),
          status: open ? "open" : "closed",
          closedAt: r.closed_at === null ? null : String(r.closed_at),
          closeReason: closeReasonOf(r.close_reason, own),
          costSol,
          soldSol,
          leftPct: share(BigInt(String(r.token_left))),
          valueSol,
          pnlSol,
          pnlPct: pnlSol === null || costSol === 0 ? null : (pnlSol / costSol) * 100,
          peakPct: r.peak_return_pct === null ? null : Number(r.peak_return_pct),
          lowPct: r.low_return_pct === null ? null : Number(r.low_return_pct),
          checkedAt: r.last_checked_at === null ? null : String(r.last_checked_at),
          plan: JSON.parse(String(r.exit_json)) as ExitPlan,
          gap: marks.exec(id),
          fills: own.map((f) => ({
            at: String(f.at),
            side: f.side === "buy" ? "buy" : "sell",
            reason: f.reason === null ? null : String(f.reason),
            sol: Number(f.lamports) / LAMPORTS,
            sharePct: share(BigInt(String(f.token_amount))),
            returnPct: f.return_pct === null ? null : Number(f.return_pct),
            impactPct: f.impact_pct === null ? null : Number(f.impact_pct),
            feeBps: f.fee_bps === null ? null : Number(f.fee_bps),
            router: f.router === null ? null : String(f.router),
          })),
        };
      });

      const counted = out.filter((p) => p.gap === null);
      const closed = counted.filter((p) => p.status === "closed");
      // The loss limit is the executor's own rule: it counts every position, as the executor does.
      const sinceAt = st.get("loss_since") ?? null;
      const lossPnl = out
        .filter((p) => sinceAt === null || p.openedAt >= sinceAt)
        .reduce((s, p) => s + (p.pnlSol ?? 0), 0);
      const last = lastCheck.get()?.at;
      const lastCheckAt = last === null || last === undefined ? null : String(last);

      return {
        settings,
        settingsError: error,
        watching: lastCheckAt !== null && now - Date.parse(lastCheckAt) < ALIVE_MS,
        lastCheckAt,
        loss: { sinceAt, pnlSol: lossPnl, stoppedAt: st.get("loss_stop") ?? null },
        totals: {
          open: counted.length - closed.length,
          closed: closed.length,
          investedSol: counted.reduce((s, p) => s + p.costSol, 0),
          pnlSol: counted.reduce((s, p) => s + (p.pnlSol ?? 0), 0),
          closedPnlSol: closed.reduce((s, p) => s + (p.pnlSol ?? 0), 0),
          winRatePct: closed.length === 0 ? null : (closed.filter((p) => (p.pnlSol ?? 0) > 0).length / closed.length) * 100,
          freeSol: settings === null ? null : settings.bankroll_sol + Number(cashFlows.get()?.flow ?? 0) / LAMPORTS,
          walletPnlSol: out.reduce((s, p) => s + (p.pnlSol ?? 0), 0),
          leftOut: out.length - counted.length,
        },
        positions: out,
        skips: skips.all().map((s) => ({
          at: String(s.at),
          address: String(s.token_address),
          symbol: s.symbol === null ? null : String(s.symbol),
          reason: String(s.reason),
        })),
      };
    },
  };
}

export function registerExec(app: Hono, deps: { db: Db }): void {
  const view = createExecView(deps.db.raw);
  app.get("/api/exec", (c) => c.json(view.list()));
}
