import type { DatabaseSync } from "node:sqlite";
import type { Creation } from "../sources/migrations.ts";

// Birth certificate of every migrated token (data only, 2026-12-08): what happened BEFORE the
// migration, which the 5-min market data can't see. Two free sources, no wallet anywhere:
//  1. PumpPortal's token creations (same socket as the migrations): creation time, creator and the
//     creator's own first buy. Every creation is kept CREATIONS_KEEP_HOURS (~60,000 a day) to count
//     serial creators; when a token migrates, its row is copied to token_births for good.
//  2. Solana's public RPC after the migration (scripts/birth-curves.ts, src/birth/curve.ts): the
//     bonding curve's transaction history (how many, how many failed, how many in the creation
//     block = bundle, how fast it graduated).
// Nothing here changes a rule, a score or a buy: it only feeds the lab (src/lab/).

export const CREATIONS_KEEP_HOURS = 48;
const FLUSH_EVERY_MS = 15_000; // creations are written in batches: one small transaction every 15 s

export const BIRTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS token_creations (
  mint               TEXT PRIMARY KEY,
  created_at         TEXT NOT NULL, -- when PumpPortal sent it (about a second after the block)
  creator            TEXT NOT NULL,
  initial_buy_sol    REAL,          -- the creator's own buy inside the creation transaction
  initial_buy_tokens REAL,
  bonding_curve      TEXT,
  mayhem             INTEGER        -- pump.fun "mayhem mode": 1 / 0, null if not sent
);
CREATE INDEX IF NOT EXISTS idx_creations_creator ON token_creations(creator, created_at);
CREATE INDEX IF NOT EXISTS idx_creations_at ON token_creations(created_at);

CREATE TABLE IF NOT EXISTS token_births (
  token_address        TEXT PRIMARY KEY,
  migrated_at          TEXT NOT NULL,
  migration_pool       TEXT,    -- PumpPortal's "pool" of the migration message (e.g. pump-amm)
  -- From the creation stream (null when the token was created before the bot listened)
  created_at           TEXT,
  creator              TEXT,
  initial_buy_sol      REAL,
  initial_buy_tokens   REAL,
  mayhem               INTEGER,
  creator_launches_24h INTEGER, -- other tokens this creator launched in the 24 h before this one
  creator_seen_hours   REAL,    -- hours of creations the bot had heard before this one (below 24, the count above is partial)
  bonding_curve        TEXT,
  -- From the public RPC (scripts/birth-curves.ts)
  curve_checked_at     TEXT,
  curve_attempts       INTEGER NOT NULL DEFAULT 0,
  curve_error          TEXT,
  curve_txs            INTEGER, -- transactions on the curve up to the migration (failed ones included)
  curve_failed         INTEGER,
  curve_capped         INTEGER, -- 1 = more than we read: curve_txs is a floor, the creation block unknown
  curve_first_at       TEXT,    -- first transaction on chain (the creation, when not capped)
  create_slot_txs      INTEGER, -- transactions in the creation block, creation included (2+ = bought in the same block)
  first_minute_txs     INTEGER, -- transactions in the first minute after creation
  last_minute_txs      INTEGER, -- transactions in the last minute before the migration
  migration_block_at   TEXT,    -- the migration's own block time
  seconds_to_graduate  REAL     -- migration block - creation (chain time; stream time when capped)
);
`;

type PendingCreation = Creation;

/**
 * Stores creations from the PumpPortal feed (in batches) and writes the birth row when a token
 * migrates. Every method logs its own errors and never throws: this is data only and must never
 * get in the way of the official round.
 */
export function createBirthRecorder(db: DatabaseSync) {
  const insertCreation = db.prepare(
    `INSERT OR IGNORE INTO token_creations (mint, created_at, creator, initial_buy_sol, initial_buy_tokens, bonding_curve, mayhem)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const creationOf = db.prepare("SELECT * FROM token_creations WHERE mint = ?");
  const launchesBefore = db.prepare(
    "SELECT COUNT(*) AS n FROM token_creations WHERE creator = ? AND created_at < ? AND created_at >= ? AND mint != ?",
  );
  const firstHeard = db.prepare("SELECT MIN(created_at) AS first FROM token_creations");
  const insertBirth = db.prepare(
    `INSERT OR IGNORE INTO token_births (token_address, migrated_at, migration_pool, created_at, creator, initial_buy_sol,
       initial_buy_tokens, mayhem, creator_launches_24h, creator_seen_hours, bonding_curve)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let pending: PendingCreation[] = [];
  const flush = (): void => {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    try {
      db.exec("BEGIN");
      for (const c of batch) {
        insertCreation.run(
          c.mint,
          c.at.toISOString(),
          c.creator,
          c.initialBuySol ?? null,
          c.initialBuyTokens ?? null,
          c.bondingCurve ?? null,
          c.mayhem === undefined ? null : c.mayhem ? 1 : 0,
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch (rollbackErr) {
        console.error("[birth] rollback after a failed batch also failed:", rollbackErr);
      }
      console.error(`[birth] saving ${batch.length} token creations failed (data only, they are lost):`, err);
    }
  };
  const timer = setInterval(flush, FLUSH_EVERY_MS);

  return {
    onCreation(c: Creation): void {
      pending.push(c);
    },

    /** The birth row of a token that just migrated (creation data copied if we heard it). */
    onMigration(mint: string, at: Date, pool: string | undefined): void {
      try {
        flush(); // a token can graduate seconds after its creation: make sure that row is written
        const c = creationOf.get(mint) as
          | { created_at: string; creator: string; initial_buy_sol: number | null; initial_buy_tokens: number | null; bonding_curve: string | null; mayhem: number | null }
          | undefined;
        let launches: number | null = null;
        let seenHours: number | null = null;
        if (c !== undefined) {
          const created = Date.parse(c.created_at);
          const dayBefore = new Date(created - 24 * 3_600_000).toISOString();
          launches = Number(launchesBefore.get(c.creator, c.created_at, dayBefore, mint)?.n ?? 0);
          const first = firstHeard.get()?.first;
          seenHours = typeof first === "string" ? Math.min(24, Math.max(0, (created - Date.parse(first)) / 3_600_000)) : 0;
        }
        insertBirth.run(
          mint,
          at.toISOString(),
          pool ?? null,
          c?.created_at ?? null,
          c?.creator ?? null,
          c?.initial_buy_sol ?? null,
          c?.initial_buy_tokens ?? null,
          c?.mayhem ?? null,
          launches,
          seenHours,
          c?.bonding_curve ?? null,
        );
      } catch (err) {
        console.error(`[birth] writing the birth row of ${mint} failed (data only, the round goes on):`, err);
      }
    },

    stop(): void {
      clearInterval(timer);
      flush();
    },
  };
}

/** Deletes creations older than CREATIONS_KEEP_HOURS (the migrated ones already live in token_births). */
export function pruneCreations(db: DatabaseSync, now = Date.now()): number {
  const before = new Date(now - CREATIONS_KEEP_HOURS * 3_600_000).toISOString();
  return Number(db.prepare("DELETE FROM token_creations WHERE created_at < ?").run(before).changes);
}
