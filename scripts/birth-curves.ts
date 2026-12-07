// Birth certificates, part 2 (data only, 2026-12-08): reads each migrated token's bonding-curve
// history from Solana's public RPC and stores the summary in token_births (src/birth/curve.ts).
// Also fills rows for tokens migrated before this existed (without creation data) and deletes
// creations older than 48 h. Its own process, so a slow RPC never holds up the bot's round.
// Runs every 5 min (deploy/memecoin-births.timer); safe to run by hand: node scripts/birth-curves.ts
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { pruneCreations } from "../src/birth/births.ts";
import { curveFromMigration, curveSignatures, RpcBusyError, summarizeCurve } from "../src/birth/curve.ts";

const PER_RUN = 12; // tokens per run: ~640 migrations a day fit with room for the backlog
const TIME_BUDGET_MS = 3.5 * 60_000; // stop starting new tokens after this (the timer comes every 5 min)
const CALL_GAP_MS = 1_500; // the public RPC allows far more; this keeps us a light user
const MAX_ATTEMPTS = 3;
const SETTLE_MS = 2 * 60_000; // let the migration settle on chain
const BACKFILL_AFTER_MS = 10 * 60_000; // the bot writes fresh rows itself (with creation data)
const BACKFILL_DAYS = 7;

const config = loadConfig();
const db = openDb(config.database.path);
const raw = db.raw;
const started = Date.now();
const iso = (ms: number): string => new Date(ms).toISOString();
const pause = (): Promise<void> => new Promise((ok) => setTimeout(ok, CALL_GAP_MS));

// 1. Rows for migrations the bot didn't write one for (before this existed, or while it was down).
const backfilled = raw
  .prepare(
    `INSERT OR IGNORE INTO token_births (token_address, migrated_at)
     SELECT address, migrated_at FROM tokens
     WHERE status != 'manual' AND migration_signature IS NOT NULL AND migrated_at >= ? AND migrated_at <= ?`,
  )
  .run(iso(started - BACKFILL_DAYS * 86_400_000), iso(started - BACKFILL_AFTER_MS)).changes;

// 2. Curve history, newest migrations first (the backlog drains in quiet times).
type Due = { token_address: string; bonding_curve: string | null; migration_signature: string | null; created_at: string | null; migrated_at: string };
const due = raw
  .prepare(
    `SELECT b.token_address, b.bonding_curve, t.migration_signature, b.created_at, b.migrated_at
     FROM token_births b JOIN tokens t ON t.address = b.token_address
     WHERE b.curve_checked_at IS NULL AND b.curve_attempts < ? AND b.migrated_at <= ?
     ORDER BY b.migrated_at DESC LIMIT ?`,
  )
  .all(MAX_ATTEMPTS, iso(started - SETTLE_MS), PER_RUN) as Due[];

const saveCurve = raw.prepare("UPDATE token_births SET bonding_curve = ? WHERE token_address = ?");
const failed = raw.prepare("UPDATE token_births SET curve_attempts = curve_attempts + 1, curve_error = ? WHERE token_address = ?");
const done = raw.prepare(
  `UPDATE token_births SET curve_attempts = curve_attempts + 1, curve_error = NULL, curve_checked_at = ?, curve_txs = ?,
     curve_failed = ?, curve_capped = ?, curve_first_at = ?, create_slot_txs = ?, first_minute_txs = ?, last_minute_txs = ?,
     migration_block_at = ?, seconds_to_graduate = ?
   WHERE token_address = ?`,
);

let checked = 0;
let errors = 0;
for (const [i, row] of due.entries()) {
  if (Date.now() - started > TIME_BUDGET_MS) break;
  if (i > 0) await pause();
  try {
    let curve = row.bonding_curve;
    if (curve === null) {
      if (row.migration_signature === null) throw new Error("no migration signature to find the curve");
      curve = await curveFromMigration(row.migration_signature, pause);
      saveCurve.run(curve, row.token_address);
      await pause();
    }
    const { list, capped } = await curveSignatures(curve, pause);
    const s = summarizeCurve(list, capped, row.migration_signature);
    const createdAt = s.firstAt ?? (row.created_at === null ? null : Date.parse(row.created_at));
    const migratedAt = s.migrationAt ?? Date.parse(row.migrated_at);
    done.run(
      iso(Date.now()),
      s.txs,
      s.failed,
      s.capped ? 1 : 0,
      s.firstAt === null ? null : iso(s.firstAt),
      s.createSlotTxs,
      s.firstMinuteTxs,
      s.lastMinuteTxs,
      s.migrationAt === null ? null : iso(s.migrationAt),
      createdAt === null ? null : (migratedAt - createdAt) / 1000,
      row.token_address,
    );
    checked++;
  } catch (err) {
    if (err instanceof RpcBusyError) {
      console.warn(`[births] ${err.message}: stopping this run, the rest waits for the next one`);
      break;
    }
    errors++;
    failed.run(String(err).slice(0, 300), row.token_address);
    console.error(`[births] curve history of ${row.token_address} failed (attempt counted, retried up to ${MAX_ATTEMPTS}):`, err);
  }
}

// 3. Old creations: only the migrated ones matter, and those already live in token_births.
const pruned = pruneCreations(raw);
const left = Number(raw.prepare("SELECT COUNT(*) AS n FROM token_births WHERE curve_checked_at IS NULL AND curve_attempts < ?").get(MAX_ATTEMPTS)?.n ?? 0);
console.log(`[births] backfilled ${backfilled}, curves checked ${checked}, errors ${errors}, still to check ${left}, old creations deleted ${pruned}`);
db.close();
