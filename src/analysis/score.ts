import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { NarrativeSchema } from "./narrative.ts";
import { computeScore } from "./scoreFormula.ts";
import type { SecurityResult } from "./security.ts";

// Final score, 0–100. Pure arithmetic over stored signals with weights from config.yaml, so it
// can be recomputed every round (market data changes) and re-tuned later on the saved history.

// The formula itself lives in scoreFormula.ts (no imports), shared with the web panel's "¿Y si…?".
export { computeScore, type ScoreInput, type ScoreResult } from "./scoreFormula.ts";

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
