import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { describeToken } from "./analysis/narrative.ts";
import { computeScore } from "./analysis/scoreFormula.ts";
import { checkSecurity, type SecurityResult } from "./analysis/security.ts";
import { fetchMarkets } from "./sources/dexscreener.ts";

// Analysis by hand: any Solana token searched in the panel, not only fresh migrations. The panel
// only queues the request; the bot runs it here with the pipeline's own code (security, LLM,
// score). Two differences:
// - a failed security check doesn't stop it: every ✓/✗ is shown anyway;
// - none of it is official: these tokens (status 'manual') and their analyses (block_id 'manual')
//   never enter blocks, proposals, simulated buys, the funnel, the briefing or the copy detector.

export const ANALYSIS_REQUESTS_SCHEMA = `
-- Analyses asked for by hand from the panel. The bot polls this table.
CREATE TABLE IF NOT EXISTS analysis_requests (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  token_address  TEXT NOT NULL REFERENCES tokens(address),
  requested_at   TEXT NOT NULL,
  step           TEXT NOT NULL DEFAULT 'queued', -- queued | security | narrative | done | failed
  analysis_id    INTEGER,
  done_at        TEXT,
  error          TEXT
);
CREATE INDEX IF NOT EXISTS idx_requests_token ON analysis_requests(token_address);
`;

export type RequestStep = "queued" | "security" | "narrative" | "done" | "failed";

const POLL_MS = 3000;

type Pending = {
  id: number;
  address: string;
  symbol: string | null;
  name: string | null;
  metadata_uri: string | null;
  migrated_at: string | null;
  first_seen_at: string;
  analysis_id: number | null;
};

export function startManualAnalysis(config: Config, db: Db) {
  const raw = db.raw;
  const next = raw.prepare(
    `SELECT r.id, r.token_address AS address, r.analysis_id, t.symbol, t.name, t.metadata_uri, t.migrated_at, t.first_seen_at
     FROM analysis_requests r JOIN tokens t ON t.address = r.token_address
     WHERE r.step IN ('queued', 'security', 'narrative') ORDER BY r.id LIMIT 1`,
  );
  const setStep = raw.prepare("UPDATE analysis_requests SET step = ?, analysis_id = COALESCE(?, analysis_id) WHERE id = ?");
  const finish = raw.prepare("UPDATE analysis_requests SET step = ?, done_at = ?, error = ? WHERE id = ?");
  const insertAnalysis = raw.prepare(
    `INSERT INTO analyses (token_address, block_id, analyzed_at, stage_reached, security_json, market_json, decision, reason)
     VALUES (?, 'manual', ?, 'security', ?, ?, ?, ?)`,
  );
  const tokenNow = raw.prepare("SELECT symbol, name, metadata_uri, dex_paid_at FROM tokens WHERE address = ?");
  const analysisRow = raw.prepare("SELECT security_json, market_json FROM analyses WHERE id = ?");

  /** Security (RugCheck + DEX paid) and market (DexScreener): a new analysis row, every check kept even if it fails. */
  async function security(req: Pending): Promise<number> {
    const now = new Date();
    const market = (await fetchMarkets([req.address])).get(req.address);
    if (market === undefined) throw new Error("DexScreener ya no lista este token en Solana");
    db.saveCheck(req.address, market, market.priceUsd === undefined ? undefined : { ...market, priceUsd: market.priceUsd }, now);
    const { result, metadataUri } = await checkSecurity(req.address, config);
    if (metadataUri !== undefined) db.setMetadataUri(req.address, metadataUri);
    if (result.signals.dexPaid) db.setDexPaid(req.address, result.signals.dexPaidAt, now);
    const marketJson = JSON.stringify({
      liquidityUsd: market.liquidityUsd,
      marketCapUsd: market.marketCapUsd ?? null,
      volumeH1: market.volumeH1,
      buysH1: market.buysH1,
      sellsH1: market.sellsH1,
      priceUsd: market.priceUsd ?? null,
    });
    const info = insertAnalysis.run(
      req.address,
      now.toISOString(),
      JSON.stringify(result),
      marketJson,
      result.passed ? "passed" : "rejected",
      result.reasons.length > 0 ? result.reasons.join(",") : null,
    );
    return Number(info.lastInsertRowid);
  }

  async function run(req: Pending): Promise<void> {
    const label = req.symbol ?? req.address;
    let analysisId = req.analysis_id;
    if (analysisId === null) {
      setStep.run("security", null, req.id);
      analysisId = await security(req);
    }
    setStep.run("narrative", analysisId, req.id);
    const token = tokenNow.get(req.address);
    if (token === undefined) throw new Error("token vanished from the database");
    const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
    const stored = analysisRow.get(analysisId);
    const sec = JSON.parse(String(stored?.security_json)) as SecurityResult;
    const market = JSON.parse(String(stored?.market_json)) as { liquidityUsd: number; marketCapUsd: number | null; volumeH1: number; buysH1: number; sellsH1: number };
    const createdMs = req.migrated_at === null ? NaN : Date.parse(req.migrated_at);
    const narrative = await describeToken(
      { address: req.address, symbol: str(token.symbol), name: str(token.name), metadata_uri: str(token.metadata_uri) },
      config,
      db,
      {
        age_days: Number.isNaN(createdMs) ? null : Math.round(((Date.now() - createdMs) / 86_400_000) * 10) / 10,
        holders: sec.signals.holders ?? null,
        market_cap_usd: market.marketCapUsd === null ? null : Math.round(market.marketCapUsd),
      },
    );
    db.saveNarrative(analysisId, narrative);

    // Copies: same ticker among pipeline tokens in the week before this one was created.
    const score = computeScore(
      {
        security: sec.signals,
        narrative,
        market,
        dexPaid: token.dex_paid_at !== null,
        isCopy: db.isCopy(req.address, str(token.symbol), str(token.name), req.migrated_at ?? req.first_seen_at),
      },
      config.score,
    );
    db.saveScore(analysisId, score);
    finish.run("done", new Date().toISOString(), null, req.id);
    db.logEvent("manual_analyzed", req.address, {
      symbol: token.symbol,
      score: score.score,
      passed: sec.passed,
      reasons: sec.reasons,
      topHolderPct: sec.signals.topHolderPct,
      top10Pct: sec.signals.top10Pct,
      theme: narrative.theme,
      summary: narrative.summary_es,
    });
    console.log(`[manual] ${label}: analysed by hand, ${score.score} pts (${sec.passed ? "passes" : `fails: ${sec.reasons.join(", ")}`})`);
  }

  let busy = false;
  async function tick(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      for (let req = next.get() as Pending | undefined; req !== undefined; req = next.get() as Pending | undefined) {
        try {
          await run(req);
        } catch (err) {
          // The panel shows the error; the user can ask again. What was saved before it stays.
          console.error(`[manual] analysis of ${req.address} failed:`, err);
          const step = (raw.prepare("SELECT step FROM analysis_requests WHERE id = ?").get(req.id)?.step as string | undefined) ?? "queued";
          const where = step === "narrative" ? "IA local" : "seguridad / mercado";
          finish.run("failed", new Date().toISOString(), `${where}: ${String(err).slice(0, 300)}`, req.id);
        }
      }
    } catch (err) {
      console.error("[manual] reading the request queue failed:", err);
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(() => void tick(), POLL_MS);
  void tick();
  return {
    stop(): void {
      clearInterval(timer);
    },
  };
}
