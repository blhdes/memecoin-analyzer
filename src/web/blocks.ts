import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { mayHaveImage } from "./images.ts";

// The "Propuestas" page: one row per closed 30-min block, sent or not, with every ranked candidate
// and what its price did after the block closed (from the wait each candidate got, Phase 6).

export const BlocksFilters = z.object({
  show: z.enum(["all", "sent", "skipped"]).catch("all"),
  period: z.enum(["24h", "7d", "all"]).catch("7d"),
});
export type BlocksFilters = z.infer<typeof BlocksFilters>;

const PERIOD_MS = { "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000, all: null } as const;
const LIMIT = 150;

export type BlockCandidate = {
  address: string;
  symbol: string | null;
  image: boolean;
  score: number;
  rank: number;
  startPrice: number | null; // price when its wait started (right after the block closed)
  peakPct: number | null; // best price since then, vs startPrice
  changePct: number | null; // latest price, vs startPrice
  watch: "waiting" | "bought" | "no_entry" | null;
};

export type BlockItem = {
  blockId: string;
  sentAt: string | null;
  skipReason: string | null; // below_min | paused
  chosen: string | null; // address of the sent token
  candidates: BlockCandidate[];
};

const CandidatesJson = z.array(z.object({ address: z.string(), symbol: z.string().nullish(), score: z.number() }));

export function createBlocks(db: DatabaseSync) {
  const watchOf = db.prepare("SELECT status, start_price_usd, started_at FROM entry_watch WHERE token_address = ? AND block_id = ?");
  const peakSince = db.prepare("SELECT MAX(price_usd) AS p FROM price_snapshots WHERE token_address = ? AND taken_at >= ?");
  const lastPrice = db.prepare("SELECT price_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at DESC LIMIT 1");
  const imageOf = db.prepare("SELECT image_url, metadata_uri FROM tokens WHERE address = ?");

  const pctVs = (p: SQLInputValue | undefined, ref: number | null): number | null =>
    p === null || p === undefined || ref === null || ref <= 0 ? null : (Number(p) / ref - 1) * 100;

  return {
    list(f: BlocksFilters, now = Date.now()): { items: BlockItem[]; counts: { sent: number; skipped: number; belowMin: number } } {
      const where: string[] = [];
      const args: SQLInputValue[] = [];
      const since = PERIOD_MS[f.period];
      if (since !== null) {
        where.push("block_id >= ?");
        args.push(new Date(now - since).toISOString());
      }
      const base = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
      const c = db
        .prepare(
          `SELECT SUM(sent_at IS NOT NULL) AS sent, SUM(skip_reason IS NOT NULL) AS skipped,
                  SUM(skip_reason = 'below_min') AS below FROM proposals ${base}`,
        )
        .get(...args);
      if (f.show === "sent") where.push("sent_at IS NOT NULL");
      if (f.show === "skipped") where.push("skip_reason IS NOT NULL");
      const rows = db
        .prepare(
          `SELECT block_id, token_address, sent_at, skip_reason, candidates_json FROM proposals
           ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY block_id DESC LIMIT ?`,
        )
        .all(...args, LIMIT);

      const items = rows.map((r): BlockItem => {
        const blockId = String(r.block_id);
        let parsed: z.infer<typeof CandidatesJson> = [];
        try {
          const result = CandidatesJson.safeParse(JSON.parse(String(r.candidates_json)));
          if (result.success) parsed = result.data;
          else console.error(`[web] block ${blockId} has candidates in an unexpected shape:`, z.prettifyError(result.error));
        } catch (err) {
          console.error(`[web] block ${blockId}: candidates_json is not JSON:`, err);
        }
        const candidates = parsed.map((cand, i): BlockCandidate => {
          const w = watchOf.get(cand.address, blockId);
          const startPrice = w?.start_price_usd === null || w?.start_price_usd === undefined ? null : Number(w.start_price_usd);
          const img = imageOf.get(cand.address);
          return {
            address: cand.address,
            symbol: cand.symbol ?? null,
            image: mayHaveImage({
              image_url: img?.image_url === null || img?.image_url === undefined ? null : String(img.image_url),
              metadata_uri: img?.metadata_uri === null || img?.metadata_uri === undefined ? null : String(img.metadata_uri),
            }),
            score: cand.score,
            rank: i + 1,
            startPrice,
            peakPct: w === undefined ? null : pctVs(peakSince.get(cand.address, String(w.started_at))?.p, startPrice),
            changePct: w === undefined ? null : pctVs(lastPrice.get(cand.address)?.price_usd, startPrice),
            watch: w === undefined ? null : w.status === "bought" ? "bought" : w.status === "no_entry" ? "no_entry" : "waiting",
          };
        });
        return {
          blockId,
          sentAt: r.sent_at === null ? null : String(r.sent_at),
          skipReason: r.skip_reason === null ? null : String(r.skip_reason),
          chosen: r.sent_at === null || r.token_address === null ? null : String(r.token_address),
          candidates,
        };
      });
      return { items, counts: { sent: Number(c?.sent ?? 0), skipped: Number(c?.skipped ?? 0), belowMin: Number(c?.below ?? 0) } };
    },
  };
}
