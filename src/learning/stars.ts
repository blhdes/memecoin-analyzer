import { z } from "zod";
import type { Db } from "../db.ts";
import type { FeatureSource } from "./features.ts";

// Stars ⭐: "this is the kind of memecoin we're looking for". Not the same as saving it (that is
// following it). Stars are the learner's examples; everything else it compares them with comes from
// the database, read here the same way for both.

export const LEARNING_SCHEMA = `
-- Stars: "this is what we're looking for". The learner's positive examples.
CREATE TABLE IF NOT EXISTS stars (
  token_address  TEXT PRIMARY KEY REFERENCES tokens(address),
  starred_at     TEXT NOT NULL
);
-- One row per training (daily, or "Reentrenar" in the panel). model_json is null without enough data.
CREATE TABLE IF NOT EXISTS learning_runs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at         TEXT NOT NULL,
  trigger        TEXT NOT NULL,
  stars          INTEGER NOT NULL,
  others         INTEGER NOT NULL,
  model_json     TEXT,
  report_json    TEXT NOT NULL
);
`;

const LATE_HOURS = 24; // first analysed later than this after its creation = a grown token

const SecurityJson = z.object({
  signals: z.object({
    insiders: z.number(),
    creatorHolds: z.boolean(),
    holders: z.number().nullish(),
    topHolderPct: z.number(),
    top10Pct: z.number(),
    rugcheckScore: z.number().nullish(),
    dexPaid: z.boolean().optional(),
  }),
});
const NarrativeJson = z.object({
  theme: z.string(),
  coherence: z.string(),
  claims_utility: z.boolean(),
  other_chain: z.boolean(),
  impersonation: z.boolean(),
});
const MarketJson = z.object({
  liquidityUsd: z.number(),
  marketCapUsd: z.number().nullish(),
  volumeH1: z.number(),
  buysH1: z.number(),
  sellsH1: z.number(),
});

function json(text: unknown): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    console.error("[learning] stored JSON could not be parsed:", err);
    return null;
  }
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export function createStars(db: Db) {
  const raw = db.raw;
  const tokenQ = raw.prepare(
    `SELECT address, status, symbol, name, first_seen_at, migrated_at, dex_paid_at, dex_paid_seen_at, website, twitter, telegram
     FROM tokens WHERE address = ?`,
  );
  // Its first analysis (the pipeline's, for pipeline tokens), preferring one the AI could read.
  const firstAnalysisQ = raw.prepare(
    `SELECT analyzed_at, block_id, security_json, narrative_json, market_json FROM analyses
     WHERE token_address = ? AND security_json IS NOT NULL AND (? = 1 OR block_id != 'manual')
     ORDER BY (narrative_json IS NULL), id LIMIT 1`,
  );
  const snapAtQ = raw.prepare(
    `SELECT liquidity_usd, market_cap_usd, volume_h1_usd, buys_h1, sells_h1 FROM price_snapshots
     WHERE token_address = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1`,
  );
  const snapAfterQ = raw.prepare(
    `SELECT liquidity_usd, market_cap_usd, volume_h1_usd, buys_h1, sells_h1 FROM price_snapshots
     WHERE token_address = ? AND taken_at > ? ORDER BY taken_at LIMIT 1`,
  );
  const starQ = raw.prepare("SELECT starred_at FROM stars WHERE token_address = ?");
  const addStar = raw.prepare("INSERT OR IGNORE INTO stars (token_address, starred_at) VALUES (?, ?)");
  const removeStar = raw.prepare("DELETE FROM stars WHERE token_address = ?");
  const starredQ = raw.prepare(
    `SELECT s.token_address AS address, s.starred_at, t.symbol, t.name, t.status, t.image_url, t.metadata_uri
     FROM stars s JOIN tokens t ON t.address = s.token_address ORDER BY s.starred_at DESC`,
  );
  // The rest: pipeline candidates the AI read (the pool proposals are chosen from), not starred.
  const othersQ = raw.prepare(
    `SELECT DISTINCT t.address FROM tokens t JOIN analyses a ON a.token_address = t.address
     WHERE t.status != 'manual' AND a.block_id != 'manual' AND a.narrative_json IS NOT NULL
       AND t.first_seen_at >= ? AND NOT EXISTS (SELECT 1 FROM stars s WHERE s.token_address = t.address)`,
  );

  /** The token as the bot first saw it, or null when it was never analysed. */
  function source(address: string): FeatureSource | null {
    const t = tokenQ.get(address);
    if (t === undefined) return null;
    const byHand = t.status === "manual";
    const a = firstAnalysisQ.get(address, byHand ? 1 : 0);
    if (a === undefined) return null;
    const sec = SecurityJson.safeParse(json(a.security_json));
    const nar = NarrativeJson.safeParse(json(a.narrative_json));
    const analyzedAt = String(a.analyzed_at);
    const created = str(t.migrated_at) ?? String(t.first_seen_at);
    const ageHours = (Date.parse(analyzedAt) - Date.parse(created)) / 3_600_000;

    let market: FeatureSource["market"] = null;
    if (a.block_id === "manual") {
      const m = MarketJson.safeParse(json(a.market_json));
      if (m.success) market = { ...m.data, marketCapUsd: m.data.marketCapUsd ?? null };
    } else {
      const s = snapAtQ.get(address, analyzedAt) ?? snapAfterQ.get(address, analyzedAt);
      if (s !== undefined && s.liquidity_usd !== null) {
        market = {
          liquidityUsd: Number(s.liquidity_usd),
          marketCapUsd: num(s.market_cap_usd),
          volumeH1: Number(s.volume_h1_usd ?? 0),
          buysH1: Number(s.buys_h1 ?? 0),
          sellsH1: Number(s.sells_h1 ?? 0),
        };
      }
    }

    // DEX paid as known within an hour of that first analysis (paying later is partly a result).
    const paidSeen = str(t.dex_paid_seen_at) ?? str(t.dex_paid_at);
    const dexPaid =
      a.block_id === "manual"
        ? sec.success && sec.data.signals.dexPaid === true
        : paidSeen !== null && Date.parse(paidSeen) <= Date.parse(analyzedAt) + 3_600_000;

    return {
      late: Number.isFinite(ageHours) && ageHours > LATE_HOURS,
      security: sec.success
        ? { ...sec.data.signals, holders: sec.data.signals.holders ?? null, rugcheckScore: sec.data.signals.rugcheckScore ?? null }
        : null,
      narrative: nar.success ? nar.data : null,
      market,
      dexPaid,
      isCopy: db.isCopy(address, str(t.symbol), str(t.name), byHand ? created : String(t.first_seen_at)),
      // Links come with the metadata, which is only read for tokens the AI described.
      links: nar.success ? { website: t.website !== null, twitter: t.twitter !== null, telegram: t.telegram !== null } : null,
      ageHours: Number.isFinite(ageHours) ? Math.max(0, ageHours) : null,
    };
  }

  return {
    source,
    isStarred(address: string): string | null {
      const r = starQ.get(address);
      return r === undefined ? null : String(r.starred_at);
    },
    star(address: string): boolean {
      return Number(addStar.run(address, new Date().toISOString()).changes) > 0;
    },
    unstar(address: string): boolean {
      return Number(removeStar.run(address).changes) > 0;
    },
    starred(): { address: string; starredAt: string; symbol: string | null; name: string | null; status: string; image_url: string | null; metadata_uri: string | null }[] {
      return starredQ.all().map((r) => ({
        address: String(r.address),
        starredAt: String(r.starred_at),
        symbol: str(r.symbol),
        name: str(r.name),
        status: String(r.status),
        image_url: str(r.image_url),
        metadata_uri: str(r.metadata_uri),
      }));
    },
    /** Addresses of the pipeline candidates seen since `since`, stars excluded. */
    others(since: Date): string[] {
      return othersQ.all(since.toISOString()).map((r) => String(r.address));
    },
  };
}

export type Stars = ReturnType<typeof createStars>;
