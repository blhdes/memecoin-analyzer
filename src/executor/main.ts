import { DatabaseSync } from "node:sqlite";
import { loadExecConfig, type ExecConfig } from "./config.ts";
import { decide, returnPct, stepsOf, type ExitPlan, type PositionState, type SellReason } from "./exit.ts";
import { createJupiter, NoRouteError, type Jupiter, type Quote } from "./jupiter.ts";
import { EXEC_SCHEMA } from "./schema.ts";

// The executor: follows the official buys (the entry rule's, chosen token only) and manages them
// with real Jupiter quotes: buy, stop loss, take profit (simple, ladder or the 3 h window), time limit.
// Mode "ensayo" only, for now: real prices and routes, NOTHING is signed or sent, there is no wallet.
// Node built-ins only (no npm packages): this is the process that will one day hold the key.
// Telegram: it writes messages to exec_events and the bot relays them (no bot token here).
//
//   node src/executor/main.ts             run (systemd: deploy/memecoin-exec.service)
//   node src/executor/main.ts --reanudar  after the loss limit: count losses from now on again

const NO_ROUTE_GIVE_UP_MS = 30 * 60_000; // a position Jupiter can't sell for this long counts as lost
const BUY_QUOTE_GIVE_UP_MS = 3 * 60_000; // an official buy we couldn't quote in this time is skipped

type PositionRow = {
  id: number;
  token_address: string;
  opened_at: string;
  cost_lamports: number;
  token_amount: string;
  token_left: string;
  exit_json: string;
  steps_done: number;
  peak_return_pct: number | null;
  low_return_pct: number | null;
  trail_top_pct: number | null;
};

const sol = (lamports: number | bigint): string =>
  (Number(lamports) / 1e9).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const pct = (n: number): string => {
  const r = Math.round(n);
  return r > 0 ? `+${r} %` : `${r} %`.replace("-", "−");
};
const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function planOf(config: ExecConfig): ExitPlan {
  const { exit, take_profit_pct, stop_loss_pct, ladder, max_hold_hours, window } = config;
  if (exit === "window") return { exit, take_profit_pct, stop_loss_pct, ladder, max_hold_hours: window.hours, window };
  return { exit, take_profit_pct, stop_loss_pct, ladder, max_hold_hours };
}

function planText(p: ExitPlan): string {
  const tail = `corte ${pct(-p.stop_loss_pct)} · vende lo que quede a las ${p.max_hold_hours} h`;
  if (p.exit === "simple") return `salida simple: todo a ${pct(p.take_profit_pct)} · ${tail}`;
  const list = stepsOf(p);
  const steps = list.map((s, i) => `${i === list.length - 1 ? "resto" : `${s.sell_pct} %`} a ${pct(s.at_pct)}`).join(", ");
  if (p.exit === "window" && p.window !== undefined) {
    return `salida ventana ${p.window.hours} h: ${steps} · desde las ${p.window.target_hours} h vende al caer ${p.window.trail_pct} % desde su máximo · ${tail}`;
  }
  return `salida escalonada: ${steps} · ${tail}`;
}

/** Adds a column to a table created before it existed (SQLite has no ADD COLUMN IF NOT EXISTS). */
function ensureColumn(db: DatabaseSync, table: string, column: string, definition: string): void {
  const has = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

function openExecDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(EXEC_SCHEMA);
  ensureColumn(db, "exec_positions", "trail_top_pct", "REAL");
  return db;
}

function createStore(db: DatabaseSync) {
  const getState = db.prepare("SELECT value FROM exec_state WHERE key = ?");
  const setState = db.prepare("INSERT INTO exec_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  const delState = db.prepare("DELETE FROM exec_state WHERE key = ?");
  const event = db.prepare("INSERT INTO exec_events (at, html) VALUES (?, ?)");
  const symbol = db.prepare("SELECT symbol FROM tokens WHERE address = ?");
  return {
    get: (key: string): string | undefined => {
      const row = getState.get(key);
      return row === undefined ? undefined : String(row.value);
    },
    set: (key: string, value: string): void => void setState.run(key, value),
    del: (key: string): void => void delState.run(key),
    event: (html: string): void => {
      event.run(new Date().toISOString(), html);
      console.log(`[exec] ${html.replace(/<[^>]+>/g, "").replace(/\n/g, " · ")}`);
    },
    name: (address: string): string => {
      const s = symbol.get(address)?.symbol;
      return escapeHtml(typeof s === "string" && s.length > 0 ? `$${s}` : `${address.slice(0, 6)}…`);
    },
  };
}

function createExecutor(config: ExecConfig, db: DatabaseSync, jupiter: Jupiter) {
  const store = createStore(db);
  const priorityLamports = Math.round(config.priority_fee_sol * 1e9);
  /** What a sale really brings back: Jupiter's quote minus the priority fee of the transaction. */
  const net = (out: bigint): bigint => (out > BigInt(priorityLamports) ? out - BigInt(priorityLamports) : 0n);
  const noRouteSince = new Map<number, number>();

  const newBuys = db.prepare(
    "SELECT id, token_address, bought_at FROM sim_buys WHERE kind = 'chosen' AND id > ? ORDER BY id",
  );
  const openPositions = db.prepare(
    `SELECT id, token_address, opened_at, cost_lamports, token_amount, token_left, exit_json, steps_done,
            peak_return_pct, low_return_pct, trail_top_pct
     FROM exec_positions WHERE status = 'open' ORDER BY id`,
  );
  const openOnToken = db.prepare("SELECT 1 FROM exec_positions WHERE status = 'open' AND token_address = ?");
  const insertPosition = db.prepare(
    `INSERT INTO exec_positions (mode, sim_buy_id, token_address, opened_at, cost_lamports, token_amount, token_left, exit_json, status)
     VALUES ('ensayo', ?, ?, ?, ?, ?, ?, ?, 'open')`,
  );
  const insertFill = db.prepare(
    `INSERT INTO exec_fills (position_id, at, side, reason, token_amount, lamports, return_pct, impact_pct, fee_bps, router)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertSkip = db.prepare("INSERT OR IGNORE INTO exec_skips (at, sim_buy_id, token_address, reason) VALUES (?, ?, ?, ?)");
  const mark = db.prepare(
    "UPDATE exec_positions SET last_value_lamports = ?, last_checked_at = ?, peak_return_pct = ?, low_return_pct = ?, trail_top_pct = ? WHERE id = ?",
  );
  const afterSell = db.prepare(
    "UPDATE exec_positions SET token_left = ?, steps_done = ?, status = ?, closed_at = ?, close_reason = ? WHERE id = ?",
  );
  const soldSoFar = db.prepare("SELECT COALESCE(SUM(lamports), 0) AS l FROM exec_fills WHERE position_id = ? AND side = 'sell'");
  // Free SOL in the simulated wallet: what it started with, minus every buy, plus every sell.
  const cashFlows = db.prepare(
    `SELECT COALESCE(SUM(CASE WHEN side = 'sell' THEN lamports ELSE -lamports END), 0) AS flow FROM exec_fills`,
  );
  const pnlSince = db.prepare(
    `SELECT COALESCE(SUM(
       (SELECT COALESCE(SUM(lamports), 0) FROM exec_fills f WHERE f.position_id = p.id AND f.side = 'sell')
       + CASE WHEN p.status = 'open' THEN COALESCE(p.last_value_lamports, p.cost_lamports) ELSE 0 END
       - p.cost_lamports), 0) AS pnl
     FROM exec_positions p WHERE p.opened_at >= ?`,
  );

  function skip(buyId: number, address: string, reason: string): void {
    insertSkip.run(new Date().toISOString(), buyId, address, reason);
    store.event(`🧪 Ensayo · no compra ${store.name(address)}: ${reason}`);
  }

  function lossStopped(): boolean {
    // With no limit, an old stop left in exec_state doesn't block anything either.
    return config.max_loss_sol !== null && store.get("loss_stop") !== undefined;
  }

  function checkLossLimit(): void {
    const max = config.max_loss_sol;
    if (max === null || lossStopped()) return;
    const since = store.get("loss_since") ?? "1970-01-01T00:00:00.000Z";
    const pnl = Number(pnlSince.get(since)?.pnl ?? 0);
    if (pnl > -max * 1e9) return;
    store.set("loss_stop", new Date().toISOString());
    store.event(
      `🛑 <b>Ensayo · límite de pérdida</b>: ${sol(pnl)} SOL desde ${since.slice(0, 10)}. No compra más; las abiertas siguen con su salida.\nPara reanudar: <code>node src/executor/main.ts --reanudar</code> en la torre.`,
    );
  }

  async function takeNewBuys(): Promise<void> {
    const last = Number(store.get("last_sim_buy_id") ?? 0);
    for (const row of newBuys.all(last)) {
      const buyId = Number(row.id);
      const address = String(row.token_address);
      const done = (): void => store.set("last_sim_buy_id", String(buyId));
      const open = openPositions.all().length;
      if (openOnToken.get(address) !== undefined) {
        skip(buyId, address, "ya hay una posición abierta en este token");
      } else if (lossStopped()) {
        skip(buyId, address, "límite de pérdida alcanzado");
      } else if (config.max_open !== null && open >= config.max_open) {
        skip(buyId, address, `ya hay ${config.max_open} abiertas`);
      } else if (config.bankroll_sol * 1e9 + Number(cashFlows.get()?.flow ?? 0) < config.size_sol * 1e9 + priorityLamports) {
        skip(buyId, address, `sin saldo libre en la cartera simulada (${sol(config.bankroll_sol * 1e9 + Number(cashFlows.get()?.flow ?? 0))} SOL)`);
      } else {
        const lamports = BigInt(Math.round(config.size_sol * 1e9));
        try {
          const q = await jupiter.buyQuote(address, lamports);
          if (q.outAmount <= 0n) throw new NoRouteError("quote gives 0 tokens");
          const now = new Date().toISOString();
          const plan = planOf(config);
          const cost = Number(lamports) + priorityLamports; // what the buy really takes from the wallet
          const r = insertPosition.run(buyId, address, now, cost, q.outAmount.toString(), q.outAmount.toString(), JSON.stringify(plan));
          insertFill.run(r.lastInsertRowid, now, "buy", null, q.outAmount.toString(), cost, null, q.priceImpactPct, q.feeBps, q.router);
          const impact = q.priceImpactPct === null ? "?" : `${Math.abs(q.priceImpactPct).toLocaleString("es-ES", { maximumFractionDigits: 2 })} %`;
          const fee = q.feeBps === null ? "?" : `${(q.feeBps / 100).toLocaleString("es-ES")} %`;
          store.event(`🧪 <b>Ensayo · compra</b> ${store.name(address)}\n${sol(lamports)} SOL + ${sol(priorityLamports)} de prioridad · impacto ${impact} · comisión Jupiter ${fee} · ruta ${escapeHtml(q.router ?? "?")}`);
        } catch (err) {
          if (err instanceof NoRouteError) {
            skip(buyId, address, "Jupiter no tiene ruta para comprarlo");
          } else if (Date.now() - Date.parse(String(row.bought_at)) > BUY_QUOTE_GIVE_UP_MS) {
            console.error(`[exec] buy quote for ${address} kept failing, skipping:`, err);
            skip(buyId, address, "Jupiter no respondió a tiempo");
          } else {
            console.error(`[exec] buy quote for ${address} failed, retrying next round:`, err);
            return; // keep this buy (and the ones after it) for the next round
          }
        }
      }
      done();
    }
  }

  function recordSell(row: PositionRow, state: PositionState, plan: ExitPlan, tokens: bigint, lamports: bigint, reason: SellReason | "no_route", closes: boolean, extra: { impact: number | null; feeBps: number | null; router: string | null }): PositionState {
    const now = new Date().toISOString();
    const r = returnPct(state, tokens, lamports);
    insertFill.run(row.id, now, "sell", reason, tokens.toString(), Number(lamports), r, extra.impact, extra.feeBps, extra.router);
    const left = closes ? 0n : state.tokenLeft - tokens;
    const steps = plan.exit !== "simple" && reason === "take_profit" ? state.stepsDone + 1 : state.stepsDone;
    const closeReason = reason === "peak" ? "time" : reason; // see schema.ts: the fill keeps "peak"
    afterSell.run(left.toString(), steps, closes ? "closed" : "open", closes ? now : null, closes ? closeReason : null, row.id);
    const name = store.name(row.token_address);
    if (!closes) {
      const share = Number((tokens * 1000n) / state.tokenAmount) / 10;
      store.event(`🧪 <b>Ensayo · venta ${share.toLocaleString("es-ES")} %</b> ${name} a ${pct(r)}\n→ ${sol(lamports)} SOL`);
    } else {
      const sold = BigInt(Number(soldSoFar.get(row.id)?.l ?? 0));
      const total = (Number(sold) / state.costLamports - 1) * 100;
      const how = reason === "stop_loss" ? `corte a ${pct(r)}` : reason === "peak" ? `última fase: cayó ${plan.window?.trail_pct ?? "?"} % desde su máximo (${pct(row.trail_top_pct ?? r)}), vendida a ${pct(r)}` : reason === "time" ? `${plan.max_hold_hours} h, vendida a ${pct(r)}` : reason === "no_route" ? "Jupiter no encuentra ruta para venderla: se da por perdida" : `todo vendido (último tramo a ${pct(r)})`;
      store.event(
        `🧪 <b>Ensayo · cerrada</b> ${name} · ${how}\nResultado ${sol(Number(sold) - state.costLamports)} SOL (${pct(total)}) · máximo visto ${pct(row.peak_return_pct ?? r)}`,
      );
    }
    return { ...state, tokenLeft: left, stepsDone: steps };
  }

  async function manage(row: PositionRow): Promise<void> {
    const plan = JSON.parse(row.exit_json) as ExitPlan;
    let state: PositionState = {
      openedAt: Date.parse(row.opened_at),
      costLamports: row.cost_lamports,
      tokenAmount: BigInt(row.token_amount),
      tokenLeft: BigInt(row.token_left),
      stepsDone: row.steps_done,
      trailTopPct: row.trail_top_pct,
    };
    // A ladder (or the window's targets) can pass several steps in one jump: sell them one by one,
    // re-pricing what is left.
    for (let round = 0; round <= stepsOf(plan).length; round++) {
      let q: Quote;
      try {
        q = await jupiter.sellQuote(row.token_address, state.tokenLeft);
        noRouteSince.delete(row.id);
      } catch (err) {
        if (!(err instanceof NoRouteError)) {
          console.error(`[exec] pricing position ${row.id} failed, retrying next round:`, err);
          return;
        }
        const since = noRouteSince.get(row.id) ?? Date.now();
        noRouteSince.set(row.id, since);
        console.warn(`[exec] position ${row.id}: Jupiter has no route to sell (${Math.round((Date.now() - since) / 60_000)} min)`);
        if (Date.now() - since >= NO_ROUTE_GIVE_UP_MS) {
          recordSell(row, state, plan, state.tokenLeft, 0n, "no_route", true, { impact: null, feeBps: null, router: null });
          noRouteSince.delete(row.id);
        }
        return;
      }
      const now = Date.now();
      const value = net(q.outAmount); // selling now would also pay the priority fee
      const d = decide(state, plan, value, now);
      const peak = Math.max(row.peak_return_pct ?? d.returnPct, d.returnPct);
      const low = Math.min(row.low_return_pct ?? d.returnPct, d.returnPct);
      row.peak_return_pct = peak;
      row.low_return_pct = low;
      row.trail_top_pct = d.trailTopPct;
      state = { ...state, trailTopPct: d.trailTopPct };
      mark.run(Number(value), new Date(now).toISOString(), peak, low, d.trailTopPct, row.id);
      if (d.action === "hold") return;

      let out = value;
      let extra = { impact: q.priceImpactPct, feeBps: q.feeBps, router: q.router };
      if (d.tokens !== state.tokenLeft) {
        try {
          const part = await jupiter.sellQuote(row.token_address, d.tokens);
          out = net(part.outAmount);
          extra = { impact: part.priceImpactPct, feeBps: part.feeBps, router: part.router };
        } catch (err) {
          console.error(`[exec] quoting a partial sale of position ${row.id} failed, retrying next round:`, err);
          return;
        }
      }
      state = recordSell(row, state, plan, d.tokens, out, d.reason, d.closes, extra);
      if (d.closes) return;
    }
  }

  async function tick(): Promise<void> {
    await takeNewBuys();
    for (const r of openPositions.all()) {
      await manage({
        id: Number(r.id),
        token_address: String(r.token_address),
        opened_at: String(r.opened_at),
        cost_lamports: Number(r.cost_lamports),
        token_amount: String(r.token_amount),
        token_left: String(r.token_left),
        exit_json: String(r.exit_json),
        steps_done: Number(r.steps_done),
        peak_return_pct: r.peak_return_pct === null ? null : Number(r.peak_return_pct),
        low_return_pct: r.low_return_pct === null ? null : Number(r.low_return_pct),
        trail_top_pct: r.trail_top_pct === null || r.trail_top_pct === undefined ? null : Number(r.trail_top_pct),
      });
    }
    checkLossLimit();
  }

  return { store, tick };
}

async function main(): Promise<void> {
  const config = loadExecConfig(process.env.EXECUTOR_CONFIG ?? "executor.json");
  const db = openExecDb(config.database);
  const store = createStore(db);

  if (process.argv.includes("--reanudar")) {
    store.del("loss_stop");
    store.set("loss_since", new Date().toISOString());
    store.event("🧪 Ensayo · límite de pérdida reiniciado: vuelve a comprar y cuenta pérdidas desde ahora.");
    db.close();
    return;
  }

  const apiKey = process.env.JUPITER_API_KEY?.trim() || undefined;
  const executor = createExecutor(config, db, createJupiter(apiKey));

  // First start: follow only the official buys from now on, never the ones already made.
  if (store.get("last_sim_buy_id") === undefined) {
    const max = db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM sim_buys").get();
    store.set("last_sim_buy_id", String(Number(max?.m ?? 0)));
    store.set("loss_since", new Date().toISOString());
  }
  store.event(
    `🧪 <b>Ejecutor en marcha · modo ensayo</b>\nPrecios y rutas reales de Jupiter; no hay cartera y nada se firma ni se envía.\nCartera simulada de ${sol(config.bankroll_sol * 1e9)} SOL · ${sol(config.size_sol * 1e9)} SOL por compra oficial + ${sol(config.priority_fee_sol * 1e9)} SOL de prioridad por operación · ${config.max_open === null ? "sin máximo de abiertas (hasta agotar el saldo)" : `máx. ${config.max_open} abiertas`} · ${config.max_loss_sol === null ? "sin límite de pérdida" : `para a −${sol(config.max_loss_sol * 1e9)} SOL`}\n${planText(planOf(config))}${apiKey === undefined ? "\n(sin clave de Jupiter: precios cada ~2 s como mucho)" : ""}`,
  );

  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  const loop = async (): Promise<void> => {
    try {
      await executor.tick();
    } catch (err) {
      console.error("[exec] round failed, next round continues:", err);
    }
    if (!stopping) timer = setTimeout(() => void loop(), config.check_seconds * 1000);
  };
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`[exec] ${signal} received, stopping`);
    if (timer !== undefined) clearTimeout(timer);
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  void loop();
}

main().catch((err: unknown) => {
  console.error("[exec] fatal error during startup:", err);
  process.exit(1);
});
