import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { NarrativeSchema } from "./narrative.ts";
import type { Narrative } from "./narrative.ts";
import type { SecurityResult } from "./security.ts";

// Final score, 0–100. Pure arithmetic over stored signals with weights from config.yaml, so it
// can be recomputed every round (market data changes) and re-tuned later on the saved history.

export type ScoreInput = {
  security: SecurityResult["signals"];
  narrative: Narrative;
  market: { liquidityUsd: number; volumeH1: number; buysH1: number; sellsH1: number } | undefined;
  dexPaid: boolean;
  isCopy: boolean;
};

export type ScoreResult = { score: number; parts: Record<string, number> };

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));
const round1 = (n: number): number => Math.round(n * 10) / 10;

export function computeScore(input: ScoreInput, w: Config["score"]): ScoreResult {
  const parts: Record<string, number> = {};
  const add = (name: string, points: number): void => {
    if (points !== 0) parts[name] = round1(points);
  };
  const { security: sec, narrative: nar, market } = input;

  if (input.dexPaid) add("dex_paid", w.dex_paid);
  if (sec.insiders > 0) add("insiders", w.insiders);
  if (sec.creatorHolds) add("creator_holds", w.creator_holds);
  if (sec.holders !== undefined) add("holders", w.holders * clamp(sec.holders / w.holders_full, 0, 1));

  if (market !== undefined) {
    add("liquidity", w.liquidity * clamp(market.liquidityUsd / w.liquidity_full_usd, 0, 1));
    const trades = market.buysH1 + market.sellsH1;
    if (trades > 0) {
      // 50 % buys = 0 points; 70 % or more = full bonus; 30 % or less = full penalty.
      const buyShare = market.buysH1 / trades;
      add("buy_pressure", w.buy_pressure * clamp((buyShare - 0.5) / 0.2, -1, 1));
    }
    // Improvement 4 (light): lots of tiny trades = bots inflating the volume.
    if (trades >= 50 && market.volumeH1 / trades < w.wash_avg_trade_usd) add("wash_trading", w.wash_trading);
  }

  if (nar.coherence === "consistent") add("coherent_story", w.coherent_story);
  if (nar.coherence === "mixed") add("coherent_story", w.coherent_story / 2);
  if (nar.claims_utility) add("claims_utility", w.claims_utility);
  if (nar.other_chain) add("other_chain", w.other_chain);
  if (nar.impersonation) add("impersonation", w.impersonation);
  if (input.isCopy) add("copy", w.copy);

  const total = Object.values(parts).reduce((sum, p) => sum + p, w.base);
  return { score: Math.round(clamp(total, 0, 100)), parts };
}

/** Recomputes the score of every watched token that already has a narrative. */
export function rescoreWatching(config: Config, db: Db): void {
  for (const row of db.scoringRows()) {
    const narrative = NarrativeSchema.safeParse(JSON.parse(row.narrative_json));
    if (!narrative.success) {
      console.error(`[score] stored narrative of ${row.address} is invalid, skipped`);
      continue;
    }
    const security = JSON.parse(row.security_json) as SecurityResult;
    const result = computeScore(
      {
        security: security.signals,
        narrative: narrative.data,
        market:
          row.liquidity_usd === null
            ? undefined
            : {
                liquidityUsd: row.liquidity_usd,
                volumeH1: row.volume_h1_usd ?? 0,
                buysH1: row.buys_h1 ?? 0,
                sellsH1: row.sells_h1 ?? 0,
              },
        dexPaid: row.dex_paid_at !== null,
        isCopy: db.isCopy(row.address, row.symbol, row.name, row.first_seen_at),
      },
      config.score,
    );
    db.saveScore(row.analysis_id, result);
  }
}
