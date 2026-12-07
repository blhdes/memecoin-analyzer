import { z } from "zod";
import type { Db } from "../db.ts";

// Test week (2026-12-07): keeps 1-minute candles (GeckoTerminal, USD) for every wait, from 1 h before
// the proposal to 12 h after it (6 h until 2026-12-07 ~22:30 UTC; widened for the 6 h ensayo window
// and the revival study), in the candles_1m table. GeckoTerminal only serves recent minute
// candles, so they are saved once the 12 h have passed; the detailed view (Compras → Detalle, the
// token chart's "1 min") and later exit replays read them from here. Our own 5-min snapshots keep
// market cap, liquidity, volume and buys/sells; these add the real highs and lows between them.

const HOUR = 3_600_000;
const BEFORE_MS = 1 * HOUR;
const AFTER_MS = 12 * HOUR; // 13 h of minutes = 780 candles, one call (GeckoTerminal allows up to 1000)
const GIVE_UP_MS = 30 * HOUR; // older than this: GeckoTerminal may not have minute candles any more
const PER_ROUND = 3; // runs every detection round (5 min); GeckoTerminal answered 429 after 5 quick calls in a test
const GAP_MS = 6_000;

const OhlcvSchema = z.object({
  data: z.object({
    attributes: z.object({
      ohlcv_list: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])),
    }),
  }),
});

type Due = { id: number; token_address: string; started_at: string; pair_address: string | null };

async function fetchMinutes(pool: string, beforeUnix: number, limit: number) {
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/minute?aggregate=1&before_timestamp=${beforeUnix}&limit=${limit}&currency=usd`;
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GeckoTerminal answered ${res.status} for pool ${pool}`);
  return OhlcvSchema.parse(await res.json()).data.attributes.ohlcv_list;
}

export function createArchiver(db: Db) {
  const due = db.raw.prepare(
    `SELECT w.id, w.token_address, w.started_at, t.pair_address
     FROM entry_watch w JOIN tokens t ON t.address = w.token_address
     WHERE w.candles_archived_at IS NULL AND w.started_at <= ? AND w.started_at >= ?
     ORDER BY w.started_at LIMIT ?`,
  );
  const insert = db.raw.prepare(
    "INSERT OR IGNORE INTO candles_1m (token_address, t, open, high, low, close, volume_usd) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const done = db.raw.prepare("UPDATE entry_watch SET candles_archived_at = ? WHERE id = ?");

  /** Saves the candles of the waits whose 12 h have passed. Errors are logged; the wait is retried next round. */
  async function run(now = Date.now()): Promise<void> {
    const rows = due.all(new Date(now - AFTER_MS).toISOString(), new Date(now - GIVE_UP_MS).toISOString(), PER_ROUND) as Due[];
    for (const [i, w] of rows.entries()) {
      if (i > 0) await new Promise((r) => setTimeout(r, GAP_MS));
      const start = Date.parse(w.started_at);
      if (w.pair_address === null) {
        console.warn(`[archive] ${w.token_address}: no pool address, no candles to save`);
        done.run(new Date(now).toISOString(), w.id);
        continue;
      }
      try {
        const fromUnix = Math.floor((start - BEFORE_MS) / 1000);
        const toUnix = Math.floor((start + AFTER_MS) / 1000);
        const list = await fetchMinutes(w.pair_address, toUnix + 60, Math.ceil((toUnix - fromUnix) / 60) + 1);
        let saved = 0;
        db.raw.exec("BEGIN");
        try {
          for (const [t, open, high, low, close, volume] of list) {
            if (t < fromUnix || t > toUnix) continue;
            saved += Number(insert.run(w.token_address, t, open, high, low, close, volume).changes);
          }
          done.run(new Date(now).toISOString(), w.id);
          db.raw.exec("COMMIT");
        } catch (err) {
          db.raw.exec("ROLLBACK");
          throw err;
        }
        console.log(`[archive] ${w.token_address}: ${saved} one-minute candles saved`);
      } catch (err) {
        console.error(`[archive] ${w.token_address}: saving candles failed, will retry next round:`, err);
      }
    }
  }

  return { run };
}
