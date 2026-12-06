import type { SecurityResult, TopHolder } from "../analysis/security.ts";
import { topHolders } from "../analysis/security.ts";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Texts } from "../i18n/es.ts";
import { fetchRugReport } from "../sources/rugcheck.ts";
import { formatSimBuy } from "../telegram/messages.ts";

// Phase 6: simulated buys. Paper trading only: nothing here touches a wallet or sends a transaction.
// The chosen token and its control peers wait for the same entry rule ("buy before the pump"):
// the post-migration drop already happened, price goes sideways, buyers accumulate, the pool is
// not dying, and the biggest holders haven't sold. The rule is a pure function, easy to test.

export type EntrySnapshot = { at: number; price: number; liquidity: number; buysM5: number; sellsM5: number };

export type EntryCheck = {
  ok: boolean;
  conditions: Record<"enough_data" | "dropped" | "sideways" | "accumulation" | "alive", boolean>;
  details: { dropFromPeakPct: number; rangePct: number; buyShare: number; liquidityDropPct: number; snapshots: number };
};

const SNAPSHOT_SPACING_MIN = 5; // detection rounds take one snapshot every ~5 min

export function checkEntryRule(snaps: EntrySnapshot[], now: number, rules: Config["entry"]): EntryCheck {
  const window = snaps.filter((s) => s.at >= now - rules.window_minutes * 60_000);
  const needed = Math.max(2, Math.floor(rules.window_minutes / SNAPSHOT_SPACING_MIN) - 1);
  const first = window[0];
  const last = window.at(-1);
  const empty: EntryCheck["details"] = { dropFromPeakPct: 0, rangePct: 0, buyShare: 0, liquidityDropPct: 0, snapshots: window.length };
  const no = { enough_data: false, dropped: false, sideways: false, accumulation: false, alive: false };
  if (first === undefined || last === undefined || window.length < needed) return { ok: false, conditions: no, details: empty };

  // Peak since our first snapshot (~5 min after migration): an earlier spike can be missed.
  const peak = Math.max(...snaps.map((s) => s.price));
  const low = Math.min(...window.map((s) => s.price));
  const high = Math.max(...window.map((s) => s.price));
  const buys = window.reduce((sum, s) => sum + s.buysM5, 0);
  const trades = window.reduce((sum, s) => sum + s.buysM5 + s.sellsM5, 0);
  const half = Math.floor(window.length / 2);
  const avgBuys = (list: EntrySnapshot[]): number => list.reduce((sum, s) => sum + s.buysM5, 0) / Math.max(1, list.length);

  const details = {
    dropFromPeakPct: peak > 0 ? ((peak - last.price) / peak) * 100 : 0,
    rangePct: low > 0 ? ((high - low) / low) * 100 : Infinity,
    buyShare: trades > 0 ? buys / trades : 0,
    liquidityDropPct: first.liquidity > 0 ? ((first.liquidity - last.liquidity) / first.liquidity) * 100 : 100,
    snapshots: window.length,
  };
  const conditions = {
    enough_data: true,
    dropped: details.dropFromPeakPct >= rules.min_drop_from_peak_pct,
    sideways: details.rangePct <= rules.max_range_pct,
    // More buys in the second half of the window than in the first, and buyers dominate.
    accumulation: details.buyShare > rules.min_buy_share && avgBuys(window.slice(half)) > avgBuys(window.slice(0, half)),
    // Not dying: liquidity holds and the last price is not the window's low.
    alive: details.liquidityDropPct <= rules.max_liquidity_drop_pct && last.price > low,
  };
  return { ok: Object.values(conditions).every(Boolean), conditions, details };
}

/** Big holders that sold more than `maxSellPct` of their position between two holder lists. */
export function holdersWhoSold(before: TopHolder[], after: TopHolder[], maxSellPct: number): string[] {
  const now = new Map(after.map((h) => [h.owner, h.pct]));
  return before
    .filter((h) => h.pct >= 1) // ignore dust positions
    .filter((h) => ((h.pct - (now.get(h.owner) ?? 0)) / h.pct) * 100 > maxSellPct)
    .map((h) => h.owner);
}

/** Simulated fill: market price + fee + price impact of our size on a constant-product pool. */
export function simulatedFill(price: number, liquidityUsd: number, sizeUsd: number, feePct: number) {
  const impactPct = liquidityUsd > 0 ? (sizeUsd / (liquidityUsd / 2)) * 100 : 100;
  return { price: price * (1 + (feePct + impactPct) / 100), impactPct };
}

export async function processEntries(config: Config, db: Db, t: Texts, send: (html: string) => Promise<unknown>) {
  const rules = config.entry;

  for (const watch of db.waitingEntries()) {
    const now = new Date();
    const label = watch.symbol ?? watch.token_address;
    const close = (reason: string): void => {
      db.closeEntry(watch.id, "no_entry", reason, now);
      db.logEvent("no_entry", watch.token_address, { kind: watch.kind, block: watch.block_id, reason });
      console.log(`[entry] ${label} (${watch.kind}): no entry, ${reason}`);
    };
    if (watch.token_status === "dead") {
      close("drained");
      continue;
    }
    if (now.getTime() > Date.parse(watch.deadline)) {
      close("timeout");
      continue;
    }

    const snaps = db.entrySnapshots(watch.token_address);
    const check = checkEntryRule(snaps, now.getTime(), rules);
    db.saveEntryCheck(watch.id, check);
    if (!check.ok) continue;

    try {
      // Only now, with the price rule met, spend an API call on the holders. "Recent" sells: compared
      // with the previous holder check (the first time, with the security check).
      const before =
        watch.holders_json !== null
          ? (JSON.parse(watch.holders_json) as TopHolder[])
          : ((JSON.parse(watch.security_json) as SecurityResult).signals.topHolders ?? []);
      const after = topHolders(await fetchRugReport(watch.token_address));
      db.saveEntryHolders(watch.id, after);
      const sold = holdersWhoSold(before, after, rules.max_holder_sell_pct);
      if (sold.length > 0) {
        db.saveEntryCheck(watch.id, { ...check, ok: false, holdersSold: sold.length });
        console.log(`[entry] ${label}: price rule met but ${sold.length} big holder(s) sold recently, waiting`);
        continue; // next round compares with the list just saved: only newer sells will block
      }

      const last = snaps.at(-1);
      if (last === undefined) continue;
      const size = config.simulation.buy_usd;
      const fill = simulatedFill(last.price, last.liquidity, size, rules.fee_pct);
      db.insertSimBuy({
        watchId: watch.id,
        address: watch.token_address,
        blockId: watch.block_id,
        kind: watch.kind,
        at: now,
        marketPrice: last.price,
        entryPrice: fill.price,
        sizeUsd: size,
        feePct: rules.fee_pct,
        impactPct: fill.impactPct,
      });
      db.closeEntry(watch.id, "bought", null, now);
      db.logEvent("sim_buy", watch.token_address, {
        kind: watch.kind,
        block: watch.block_id,
        sizeUsd: size,
        marketPrice: last.price,
        entryPrice: fill.price,
        waitedMin: Math.round((now.getTime() - Date.parse(watch.started_at)) / 60_000),
        ...check.details,
      });
      console.log(`[entry] ${label} (${watch.kind}): simulated buy of ${size} $ at ${fill.price}`);
    } catch (err) {
      console.error(`[entry] ${label}: buy step failed, will retry next round:`, err);
      continue;
    }

    // Only the chosen token is announced; control buys stay in the event log.
    if (watch.kind !== "chosen") continue;
    const last = snaps.at(-1);
    if (last === undefined) continue;
    const fill = simulatedFill(last.price, last.liquidity, config.simulation.buy_usd, rules.fee_pct);
    await send(formatSimBuy(watch, last.price, fill, config.simulation.buy_usd, rules.fee_pct, check, now, t)).catch(
      (err: unknown) => console.error(`[entry] ${label}: bought, but the Telegram message failed:`, err),
    );
  }
}
