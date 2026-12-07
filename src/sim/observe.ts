import type { Db } from "../db.ts";

// Data only (2026-12-07, for the "revival after a crash" study): keeps 5-min prices of tokens that
// had early traction after they leave the watchlist (drained → "dead", 24 h → "expired", or failed the
// security check → "rejected", so dev-type filters can be compared later), until
// OBSERVE_HOURS after their migration. They never become candidates again: nothing official reads
// them, they only add rows to price_snapshots.

const HOUR = 3_600_000;
const OBSERVE_HOURS = 72; // follow them up to 3 days after the migration
const EARLY_HOURS = 3; // "traction" = in its first 3 h the price reached...
const MIN_RISE = 1.5; // ...1.5 times its first snapshot price

export function createObserver(db: Db) {
  const due = db.raw.prepare(
    `SELECT t.address FROM tokens t
     WHERE t.status IN ('dead', 'expired', 'rejected')
       AND t.migrated_at >= ?
       AND (t.last_checked_at IS NULL OR t.last_checked_at <= ?)
       AND (SELECT MAX(s.price_usd) FROM price_snapshots s
            WHERE s.token_address = t.address
              AND s.taken_at <= strftime('%Y-%m-%dT%H:%M:%fZ', t.migrated_at, '+${EARLY_HOURS} hours'))
         >= ${MIN_RISE} * (SELECT s.price_usd FROM price_snapshots s WHERE s.token_address = t.address ORDER BY s.taken_at LIMIT 1)`,
  );

  /** Tokens to price this round: dead, expired or rejected, early traction, migrated in the last OBSERVE_HOURS, not checked this round. */
  function addresses(now: Date, checkedBefore: Date): string[] {
    return due
      .all(new Date(now.getTime() - OBSERVE_HOURS * HOUR).toISOString(), checkedBefore.toISOString())
      .map((r) => String(r.address));
  }

  return { addresses };
}
