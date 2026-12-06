import type { DatabaseSync } from "node:sqlite";
import { simulatedFill } from "./strategies.ts";

// Manual simulator: my own paper trades from the ticker page. Never touches a wallet. Prices
// always come from the server (DexScreener at that moment, or the bot's snapshots for limit
// orders), never from the browser. Not part of the official results: the entry rule is.
//
// A position is a number of token units: size / effective entry price. Selling half sells half of
// what is left. Selling pays fee + impact again.

export type ManualStatus = "pending" | "open" | "closed" | "cancelled" | "expired";
export type Market = { price: number; liquidity: number };

export type ManualSell = { at: string; units: number; marketPrice: number; proceedsUsd: number };
export type ManualTrade = {
  id: number;
  address: string;
  createdAt: string;
  kind: "market" | "limit";
  status: ManualStatus;
  sizeUsd: number;
  limitPrice: number | null;
  expiresAt: string | null;
  boughtAt: string | null;
  marketPrice: number | null; // price at the buy, before costs
  entryPrice: number | null; // effective: fee + impact included
  feePct: number;
  impactPct: number | null;
  units: number | null;
  unitsLeft: number | null;
  closedAt: string | null;
  sells: ManualSell[];
};

export const MANUAL_SCHEMA = `
-- Manual simulator (ticker page): my own paper trades. Not official results.
CREATE TABLE IF NOT EXISTS manual_trades (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  token_address  TEXT NOT NULL REFERENCES tokens(address),
  created_at     TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('market', 'limit')),
  status         TEXT NOT NULL, -- pending | open | closed | cancelled | expired
  size_usd       REAL NOT NULL,
  limit_price    REAL,          -- "buy if it drops to…" (market price level)
  expires_at     TEXT,          -- when a pending limit order gives up
  bought_at      TEXT,
  market_price   REAL,
  entry_price    REAL,          -- effective, fee + impact included
  fee_pct        REAL NOT NULL,
  impact_pct     REAL,
  units          REAL,          -- size_usd / entry_price
  units_left     REAL,
  closed_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_manual_status ON manual_trades(status);
CREATE TABLE IF NOT EXISTS manual_sells (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  trade_id       INTEGER NOT NULL REFERENCES manual_trades(id),
  at             TEXT NOT NULL,
  units          REAL NOT NULL,
  market_price   REAL NOT NULL,
  fee_pct        REAL NOT NULL,
  impact_pct     REAL NOT NULL,
  proceeds_usd   REAL NOT NULL
);
`;

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const STATUSES: ManualStatus[] = ["pending", "open", "closed", "cancelled", "expired"];

/** Below this share of the original units a position counts as fully sold (float dust). */
const DUST = 1e-9;

export function createManual(db: DatabaseSync) {
  const sellsOf = db.prepare("SELECT at, units, market_price, proceeds_usd FROM manual_sells WHERE trade_id = ? ORDER BY at");
  const byId = db.prepare("SELECT * FROM manual_trades WHERE id = ?");

  function toTrade(r: Record<string, unknown>): ManualTrade {
    const status = STATUSES.find((s) => s === r.status) ?? "closed";
    return {
      id: Number(r.id),
      address: String(r.token_address),
      createdAt: String(r.created_at),
      kind: r.kind === "limit" ? "limit" : "market",
      status,
      sizeUsd: Number(r.size_usd),
      limitPrice: num(r.limit_price),
      expiresAt: str(r.expires_at),
      boughtAt: str(r.bought_at),
      marketPrice: num(r.market_price),
      entryPrice: num(r.entry_price),
      feePct: Number(r.fee_pct),
      impactPct: num(r.impact_pct),
      units: num(r.units),
      unitsLeft: num(r.units_left),
      closedAt: str(r.closed_at),
      sells: sellsOf.all(Number(r.id)).map((s) => ({
        at: String(s.at),
        units: Number(s.units),
        marketPrice: Number(s.market_price),
        proceedsUsd: Number(s.proceeds_usd),
      })),
    };
  }

  const get = (id: number): ManualTrade | undefined => {
    const r = byId.get(id);
    return r === undefined ? undefined : toTrade(r);
  };

  const fill = db.prepare(
    `UPDATE manual_trades SET status = 'open', bought_at = ?, market_price = ?, entry_price = ?, impact_pct = ?,
       units = ?, units_left = ? WHERE id = ? AND status = 'pending'`,
  );

  /** Turns a pending order (or a new market one) into an open position at `marketPrice`. */
  function fillAt(id: number, at: Date, marketPrice: number, liquidity: number, sizeUsd: number, feePct: number): void {
    const f = simulatedFill(marketPrice, liquidity, sizeUsd, feePct);
    const units = sizeUsd / f.price;
    fill.run(at.toISOString(), marketPrice, f.price, f.impactPct, units, units, id);
  }

  const insert = db.prepare(
    `INSERT INTO manual_trades (token_address, created_at, kind, status, size_usd, limit_price, expires_at, fee_pct)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)`,
  );

  return {
    get,

    buyNow(address: string, sizeUsd: number, market: Market, feePct: number, now = new Date()): ManualTrade {
      const id = Number(insert.run(address, now.toISOString(), "market", sizeUsd, null, null, feePct).lastInsertRowid);
      fillAt(id, now, market.price, market.liquidity, sizeUsd, feePct);
      const trade = get(id);
      if (trade === undefined) throw new Error(`manual trade ${id} vanished right after the insert`);
      return trade;
    },

    placeLimit(address: string, sizeUsd: number, limitPrice: number, expiresAt: Date, feePct: number, now = new Date()): ManualTrade {
      const id = Number(
        insert.run(address, now.toISOString(), "limit", sizeUsd, limitPrice, expiresAt.toISOString(), feePct).lastInsertRowid,
      );
      const trade = get(id);
      if (trade === undefined) throw new Error(`manual order ${id} vanished right after the insert`);
      return trade;
    },

    /** Only a pending order can be cancelled. */
    cancel(id: number, now = new Date()): boolean {
      const r = db.prepare("UPDATE manual_trades SET status = 'cancelled', closed_at = ? WHERE id = ? AND status = 'pending'").run(now.toISOString(), id);
      return Number(r.changes) > 0;
    },

    /** Sells half of what is left, or all of it. Returns the updated trade, or null if not open. */
    sell(id: number, part: "half" | "all", market: Market, now = new Date()): ManualTrade | null {
      const trade = get(id);
      if (trade === undefined || trade.status !== "open" || trade.unitsLeft === null || trade.units === null) return null;
      const units = part === "all" ? trade.unitsLeft : trade.unitsLeft / 2;
      const gross = units * market.price;
      const impact = market.liquidity > 0 ? (gross / (market.liquidity / 2)) * 100 : 100;
      const proceeds = gross * Math.max(0, 1 - (trade.feePct + impact) / 100);
      const left = trade.unitsLeft - units;
      const closed = part === "all" || left <= trade.units * DUST;
      db.exec("BEGIN");
      try {
        db.prepare(
          "INSERT INTO manual_sells (trade_id, at, units, market_price, fee_pct, impact_pct, proceeds_usd) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(id, now.toISOString(), units, market.price, trade.feePct, impact, proceeds);
        db.prepare("UPDATE manual_trades SET units_left = ?, status = ?, closed_at = ? WHERE id = ?").run(
          closed ? 0 : left,
          closed ? "closed" : "open",
          closed ? now.toISOString() : null,
          id,
        );
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw new Error(`selling manual trade ${id} failed`, { cause: err });
      }
      return get(id) ?? null;
    },

    /** Newest first. With an address: only that token's trades. */
    list(address?: string, limit = 500): ManualTrade[] {
      const rows =
        address === undefined
          ? db.prepare("SELECT * FROM manual_trades ORDER BY created_at DESC LIMIT ?").all(limit)
          : db.prepare("SELECT * FROM manual_trades WHERE token_address = ? ORDER BY created_at DESC LIMIT ?").all(address, limit);
      return rows.map(toTrade);
    },

    pending(): ManualTrade[] {
      return db.prepare("SELECT * FROM manual_trades WHERE status = 'pending' ORDER BY created_at").all().map(toTrade);
    },

    expire(id: number, now: Date): void {
      db.prepare("UPDATE manual_trades SET status = 'expired', closed_at = ? WHERE id = ? AND status = 'pending'").run(now.toISOString(), id);
    },

    fillAt,
  };
}

export type Manual = ReturnType<typeof createManual>;

/** Current value of what is left, as if sold now at `price` (fee + impact paid). */
export function openValueUsd(t: ManualTrade, price: number, liquidity: number): number {
  if (t.unitsLeft === null || t.unitsLeft <= 0) return 0;
  const gross = t.unitsLeft * price;
  const impact = liquidity > 0 ? (gross / (liquidity / 2)) * 100 : 100;
  return gross * Math.max(0, 1 - (t.feePct + impact) / 100);
}

/** Money back so far from sells, and the cost of what was sold. */
export function realized(t: ManualTrade): { proceedsUsd: number; costUsd: number } {
  const soldUnits = t.sells.reduce((s, x) => s + x.units, 0);
  return {
    proceedsUsd: t.sells.reduce((s, x) => s + x.proceedsUsd, 0),
    costUsd: t.units === null || t.units === 0 ? 0 : (t.sizeUsd * soldUnits) / t.units,
  };
}

type Snapshot = { at: number; price: number; liquidity: number };

/**
 * Bot side, every detection round: a pending limit order fills on the first snapshot (after it was
 * placed) at or below its level, at the level itself (a resting order fills as the price goes
 * through it). Past its expiry it gives up.
 */
export async function processManualOrders(
  manual: Manual,
  snapshotsOf: (address: string) => Snapshot[],
  onFill: (trade: ManualTrade) => Promise<unknown>,
  now = new Date(),
): Promise<void> {
  for (const order of manual.pending()) {
    if (order.limitPrice === null) continue;
    const placed = Date.parse(order.createdAt);
    const expires = order.expiresAt === null ? Infinity : Date.parse(order.expiresAt);
    const hit = snapshotsOf(order.address).find((s) => s.at > placed && s.at <= expires && s.price <= (order.limitPrice ?? 0));
    if (hit !== undefined) {
      manual.fillAt(order.id, new Date(hit.at), order.limitPrice, hit.liquidity, order.sizeUsd, order.feePct);
      const filled = manual.get(order.id);
      console.log(`[manual] limit order ${order.id} filled at ${order.limitPrice}`);
      if (filled !== undefined) {
        await onFill(filled).catch((err: unknown) => console.error(`[manual] order ${order.id} filled, but the Telegram message failed:`, err));
      }
      continue;
    }
    if (now.getTime() > expires) {
      manual.expire(order.id, now);
      console.log(`[manual] limit order ${order.id} expired`);
    }
  }
}
