import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { ScoreInput } from "../analysis/scoreFormula.ts";
import { simFeePct, type Config } from "../config.ts";
import type { Db } from "../db.ts";
import { computeComparisons, type Comparisons } from "../sim/metrics.ts";
import { performance, type PricePoint } from "../sim/tracker.ts";
import { mayHaveImage } from "./images.ts";

// "Análisis" and the "¿Y si…?" of Ajustes: the funnel hour by hour, the Phase 7 comparisons as
// charts, and every past block rebuilt as it was when it closed, so new weights can re-rank it.

const HOUR = 3_600_000;

export const FunnelPeriod = z.enum(["24h", "48h", "7d"]).catch("24h");
const PERIODS = { "24h": { hours: 24, bucket: 1 }, "48h": { hours: 48, bucket: 1 }, "7d": { hours: 168, bucket: 6 } } as const;

export const STAGES = ["migrations", "drained", "candidates", "passed", "rejected", "proposals", "buys"] as const;
type Stage = (typeof STAGES)[number];
export type FunnelBucket = { start: string } & Record<Stage, number>;

export const WhatIfPeriod = z.enum(["24h", "7d", "all"]).catch("7d");
const WHATIF_MS = { "24h": 24 * HOUR, "7d": 7 * 24 * HOUR, all: null } as const;

export type WhatIfCandidate = {
  address: string;
  symbol: string | null;
  image: boolean;
  storedScore: number; // the score it had when the block closed
  input: ScoreInput; // its signals at that moment, for the formula
  // How its price did after the block closed, over the briefing's horizon.
  perf: { peakPct: number | null; horizonPnlPct: number | null; reached50: boolean; matured: boolean } | null;
};
export type WhatIfBlock = { blockId: string; sent: string | null; skipReason: string | null; candidates: WhatIfCandidate[] };

const CandidatesJson = z.array(z.object({ address: z.string(), symbol: z.string().nullish(), score: z.number() }));
const SecuritySignals = z.object({
  signals: z.object({ insiders: z.number(), creatorHolds: z.boolean(), holders: z.number().nullish() }),
});
const NarrativeFields = z.object({
  coherence: z.string(),
  claims_utility: z.boolean(),
  other_chain: z.boolean(),
  impersonation: z.boolean(),
});

function json(text: unknown): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    console.error("[web] analysis: stored JSON could not be parsed:", err);
    return null;
  }
}

export function createAnalysis(raw: DatabaseSync, db: Db, getConfig: () => Config) {
  const analysisOf = raw.prepare(
    `SELECT security_json, narrative_json FROM analyses
     WHERE token_address = ? AND security_json IS NOT NULL AND block_id != 'manual' ORDER BY id DESC LIMIT 1`,
  );
  const snapshotBefore = raw.prepare(
    `SELECT liquidity_usd, volume_h1_usd, buys_h1, sells_h1 FROM price_snapshots
     WHERE token_address = ? AND taken_at <= ? ORDER BY taken_at DESC LIMIT 1`,
  );
  const tokenOf = raw.prepare(
    "SELECT symbol, name, first_seen_at, dex_paid_at, dex_paid_seen_at, image_url, metadata_uri FROM tokens WHERE address = ?",
  );
  const pointsOf = raw.prepare("SELECT taken_at, price_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at");

  return {
    /** Every funnel stage counted per hour (6-hour buckets over 7 days), oldest first. */
    funnel(period: z.infer<typeof FunnelPeriod>, now = Date.now()): { bucketHours: number; buckets: FunnelBucket[] } {
      const { hours, bucket } = PERIODS[period];
      const size = bucket * HOUR;
      const end = Math.floor(now / HOUR) * HOUR + HOUR; // the current hour is the last bucket
      const start = end - hours * HOUR;
      const buckets: FunnelBucket[] = Array.from({ length: hours / bucket }, (_, i) => ({
        start: new Date(start + i * size).toISOString(),
        migrations: 0,
        drained: 0,
        candidates: 0,
        passed: 0,
        rejected: 0,
        proposals: 0,
        buys: 0,
      }));
      const since = new Date(start).toISOString();
      const bump = (at: unknown, stage: Stage): void => {
        const i = Math.floor((Date.parse(String(at)) - start) / size);
        const b = buckets[i];
        if (b !== undefined) b[stage]++;
      };
      // Tokens count by the hour they migrated (what became of that hour's migrations).
      for (const r of raw.prepare("SELECT first_seen_at, status, candidate_reason FROM tokens WHERE first_seen_at >= ? AND status != 'manual'").all(since)) {
        bump(r.first_seen_at, "migrations");
        if (r.status === "dead") bump(r.first_seen_at, "drained");
        if (r.candidate_reason !== null) bump(r.first_seen_at, "candidates");
      }
      for (const r of raw.prepare("SELECT analyzed_at, decision FROM analyses WHERE analyzed_at >= ? AND security_json IS NOT NULL AND block_id != 'manual'").all(since)) {
        if (r.decision === "passed") bump(r.analyzed_at, "passed");
        if (r.decision === "rejected") bump(r.analyzed_at, "rejected");
      }
      for (const r of raw.prepare("SELECT sent_at FROM proposals WHERE sent_at >= ?").all(since)) bump(r.sent_at, "proposals");
      for (const r of raw.prepare("SELECT bought_at FROM sim_buys WHERE bought_at >= ?").all(since)) bump(r.bought_at, "buys");
      return { bucketHours: bucket, buckets };
    },

    /** The briefing's comparisons, judged over the same horizon. */
    comparisons(now = Date.now()): { horizonHours: number; comparisons: Comparisons } {
      const config = getConfig();
      const rows = db.watchRows();
      const points = new Map([...new Set(rows.map((r) => r.token_address))].map((a) => [a, db.pricePoints(a)]));
      const horizonMs = config.briefing.horizon_hours * HOUR;
      return {
        horizonHours: config.briefing.horizon_hours,
        comparisons: computeComparisons(rows, points, now, horizonMs, simFeePct(config)),
      };
    },

    /** Past blocks, each candidate with its signals as they were when the block closed. */
    whatIf(period: z.infer<typeof WhatIfPeriod>, now = Date.now()): { horizonHours: number; blocks: WhatIfBlock[] } {
      const config = getConfig();
      const blockMs = config.proposals.interval_minutes * 60_000;
      const horizonMs = config.briefing.horizon_hours * HOUR;
      const since = WHATIF_MS[period];
      const rows = raw
        .prepare(`SELECT block_id, token_address, sent_at, skip_reason, candidates_json FROM proposals ${since === null ? "" : "WHERE block_id >= ?"} ORDER BY block_id DESC LIMIT 500`)
        .all(...(since === null ? [] : [new Date(now - since).toISOString()]));

      const pointsCache = new Map<string, PricePoint[]>();
      const points = (address: string): PricePoint[] => {
        let p = pointsCache.get(address);
        if (p === undefined) {
          p = pointsOf.all(address).map((r) => ({ at: Date.parse(String(r.taken_at)), price: Number(r.price_usd) }));
          pointsCache.set(address, p);
        }
        return p;
      };

      const blocks = rows.map((r): WhatIfBlock => {
        const blockId = String(r.block_id);
        const closedAt = Date.parse(blockId) + blockMs;
        const closedIso = new Date(closedAt).toISOString();
        const parsed = CandidatesJson.safeParse(json(r.candidates_json));
        if (!parsed.success) console.error(`[web] what-if: block ${blockId} has candidates in an unexpected shape`);
        const candidates = (parsed.success ? parsed.data : []).flatMap((c): WhatIfCandidate[] => {
          const t = tokenOf.get(c.address);
          const a = analysisOf.get(c.address);
          const sec = SecuritySignals.safeParse(json(a?.security_json));
          const nar = NarrativeFields.safeParse(json(a?.narrative_json));
          if (t === undefined || !sec.success || !nar.success) return []; // can't rebuild its score
          const snap = snapshotBefore.get(c.address, closedIso);
          const paidSeen = t.dex_paid_seen_at ?? t.dex_paid_at;
          const series = points(c.address);
          const after = series.find((p) => p.at >= closedAt);
          let perf: WhatIfCandidate["perf"] = null;
          if (after !== undefined && after.price > 0) {
            const p = performance(after.price, 1, after.at - 1, series, now, horizonMs);
            perf = { peakPct: p.peakPct ?? null, horizonPnlPct: p.horizonPnlPct ?? null, reached50: p.reached50, matured: p.matured };
          }
          return [
            {
              address: c.address,
              symbol: c.symbol ?? null,
              image: mayHaveImage({
                image_url: t.image_url === null ? null : String(t.image_url),
                metadata_uri: t.metadata_uri === null ? null : String(t.metadata_uri),
              }),
              storedScore: c.score,
              input: {
                security: { insiders: sec.data.signals.insiders, creatorHolds: sec.data.signals.creatorHolds, holders: sec.data.signals.holders ?? undefined },
                narrative: nar.data,
                market:
                  snap === undefined || snap.liquidity_usd === null
                    ? undefined
                    : {
                        liquidityUsd: Number(snap.liquidity_usd),
                        volumeH1: Number(snap.volume_h1_usd ?? 0),
                        buysH1: Number(snap.buys_h1 ?? 0),
                        sellsH1: Number(snap.sells_h1 ?? 0),
                      },
                dexPaid: paidSeen !== null && String(paidSeen) <= closedIso,
                isCopy: db.isCopy(c.address, t.symbol === null ? null : String(t.symbol), t.name === null ? null : String(t.name), String(t.first_seen_at)),
              },
              perf,
            },
          ];
        });
        return {
          blockId,
          sent: r.sent_at === null || r.token_address === null ? null : String(r.token_address),
          skipReason: r.skip_reason === null ? null : String(r.skip_reason),
          candidates,
        };
      });
      return { horizonHours: config.briefing.horizon_hours, blocks };
    },
  };
}
