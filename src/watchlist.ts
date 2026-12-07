import type { Config } from "./config.ts";
import type { Db, LastSnapshot } from "./db.ts";
import type { Market } from "./sources/dexscreener.ts";
import { fetchDexPaid, fetchMarkets } from "./sources/dexscreener.ts";
import { health } from "./health.ts";
import { connectMigrations } from "./sources/migrations.ts";
import { createObserver } from "./sim/observe.ts";
import { createBirthRecorder } from "./birth/births.ts";

// Phase 2: detection. Every migration is stored once; then, every few minutes, all watched
// tokens get a market snapshot. Liquidity is the cheap first filter: drained pools die here,
// before the expensive phases (security, LLM) ever see them.

const NO_PAIR_GIVE_UP_MS = 30 * 60_000; // DexScreener still doesn't list it after 30 min

export type Candidate = { address: string; symbol: string; reason: "new" | "traction"; market: Market };

const DEX_PAID_GAP_MS = 1000; // the orders endpoint allows ~60 requests/min

/**
 * Creators often pay DexScreener minutes after the migration, sometimes hours: checking once at
 * security time isn't enough. Every round, tokens that passed security and haven't paid are
 * asked again; paying makes the token a candidate again (it's a signal by itself).
 */
export async function recheckDexPaid(db: Db): Promise<void> {
  for (const [i, token] of db.unpaidPassed().entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, DEX_PAID_GAP_MS));
    try {
      const paid = await fetchDexPaid(token.address);
      if (!paid.paid) continue;
      const now = new Date();
      if (!db.setDexPaid(token.address, paid.paidAt, now)) continue;
      db.markCandidate(token.address, "dex_paid", now);
      db.logEvent("dex_paid", token.address, { paidAt: paid.paidAt });
      db.logEvent("candidate", token.address, { reason: "dex_paid" });
      console.log(`[watchlist] ${token.symbol ?? token.address} paid DexScreener (${paid.paidAt ?? "time unknown"})`);
    } catch (err) {
      console.error(`[watchlist] DEX paid check failed for ${token.address}, will retry next round:`, err);
    }
  }
}

/** Traction = the last hour's volume grew by `growth` (0.5 = +50 %) and there are more buys. */
export function hasTraction(prev: LastSnapshot, now: Market, growth: number): boolean {
  if (now.buysH1 <= prev.buys_h1) return false;
  if (prev.volume_h1_usd <= 0) return now.volumeH1 > 0;
  return now.volumeH1 >= prev.volume_h1_usd * (1 + growth);
}

// `onRound` runs after every check, also when there are no new candidates, so later stages can
// retry work that failed earlier (e.g. an API that was down).
export function startDetection(config: Config, db: Db, onRound: (c: Candidate[]) => Promise<void>) {
  const d = config.detection;
  const observer = createObserver(db); // data only: prices of dead/expired tokens that had traction
  const births = createBirthRecorder(db.raw); // data only: creations + birth row of each migration (src/birth/)
  let checking = false;

  const feed = connectMigrations(
    (m) => {
      if (db.insertMigration(m.mint, m.signature, m.at)) {
        console.log(`[detection] migration ${m.mint} (pool ${m.pool ?? "unknown"})`);
        births.onMigration(m.mint, m.at, m.pool);
      }
    },
    (up) => {
      db.logEvent(up ? "source_up" : "source_down", undefined, { source: "pumpportal" });
      health.connection(up);
    },
    (c) => births.onCreation(c),
  );

  async function check(): Promise<void> {
    if (checking) return; // the previous check is still running
    checking = true;
    try {
      const now = new Date();
      const expired = db.expireWatchlist(new Date(now.getTime() - config.watchlist.window_hours * 3600_000));
      const due = db.dueForCheck(new Date(now.getTime() - d.first_check_minutes * 60_000));
      // Out of the watchlist but still needed (Phase 6): waiting for entry, bought in the last
      // `intensive_hours` (improvement 2: frequent prices to measure peaks and drawdowns), or a wait
      // recent enough that a way to buy could still be holding (longest wait + longest hold).
      const tracked = db.trackedForSnapshots(
        new Date(now.getTime() - config.tracking.snapshot_minutes * 60_000 + 30_000),
        new Date(now.getTime() - config.tracking.intensive_hours * 3600_000),
        new Date(now.getTime() - (config.entry.max_wait_hours + config.strategies.max_hold_hours + 1) * 3600_000),
      );
      if (due.length + tracked.length === 0) {
        await onRound([]);
        return;
      }

      const markets = await fetchMarkets([...due, ...tracked].map((t) => t.address));
      health.ok("market");
      for (const token of tracked) {
        const market = markets.get(token.address);
        if (market === undefined || market.priceUsd === undefined) continue;
        db.saveCheck(token.address, market, { ...market, priceUsd: market.priceUsd }, now);
      }
      const candidates: Candidate[] = [];
      let dead = 0;

      for (const token of due) {
        const market = markets.get(token.address);
        if (market === undefined) {
          if (now.getTime() - Date.parse(token.migrated_at) > NO_PAIR_GIVE_UP_MS) {
            db.setStatus(token.address, "dead", "no_pair");
            dead++;
          }
          continue;
        }

        const prev = db.lastSnapshot(token.address);
        const snapshot = market.priceUsd === undefined ? undefined : { ...market, priceUsd: market.priceUsd };
        db.saveCheck(token.address, market, snapshot, now);

        if (market.liquidityUsd < d.dead_liquidity_usd) {
          db.setStatus(token.address, "dead", "drained");
          if (token.candidate_reason !== null) {
            db.logEvent("drained", token.address, { symbol: market.symbol, liquidityUsd: market.liquidityUsd });
          }
          dead++;
          continue;
        }
        if (market.liquidityUsd < config.filters.min_liquidity_usd) continue;

        const reason =
          prev === undefined ? "new" : hasTraction(prev, market, config.watchlist.traction_growth) ? "traction" : undefined;
        if (reason === undefined) continue;
        db.markCandidate(token.address, reason, now);
        db.logEvent("candidate", token.address, {
          reason,
          symbol: market.symbol,
          liquidityUsd: market.liquidityUsd,
          volumeH1: market.volumeH1,
        });
        candidates.push({ address: token.address, symbol: market.symbol, reason, market });
      }

      // Data only (src/sim/observe.ts): keep pricing tokens with early traction after they die or
      // expire, for the "revival after a crash" study. Its own fetch and its own error handling, so
      // it can never hold up or break the official round.
      let observed = 0;
      try {
        const busy = new Set([...due, ...tracked].map((t) => t.address));
        const extra = observer
          .addresses(now, new Date(now.getTime() - config.tracking.snapshot_minutes * 60_000 + 30_000))
          .filter((a) => !busy.has(a));
        if (extra.length > 0) {
          const more = await fetchMarkets(extra);
          for (const address of extra) {
            const market = more.get(address);
            if (market === undefined || market.priceUsd === undefined) continue;
            db.saveCheck(address, market, { ...market, priceUsd: market.priceUsd }, now);
            observed++;
          }
        }
      } catch (err) {
        console.error("[detection] pricing observed (dead/expired) tokens failed, data only, the round goes on:", err);
      }

      console.log(
        `[detection] checked ${due.length} + ${tracked.length} tracked (on DexScreener ${markets.size}), dead ${dead}, ` +
          `expired ${expired}, candidates ${candidates.length}, observed ${observed}`,
      );
      await onRound(candidates);
    } catch (err) {
      console.error("[detection] market check failed, will retry next round:", err);
      db.logEvent("source_error", undefined, { source: "market", step: "market_check", error: String(err) });
      health.fail("market", err);
    } finally {
      checking = false;
    }
  }

  const timer = setInterval(() => void check(), d.check_minutes * 60_000);
  void check();

  return {
    stop(): void {
      clearInterval(timer);
      feed.stop();
      births.stop();
    },
  };
}
