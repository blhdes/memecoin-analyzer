import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Birth, LabSnap, LabToken } from "./points.ts";
import type { Gap } from "./replay.ts";
import type { Block } from "./blocks.ts";

// Reads what the lab needs from the database into plain data (the database is opened read-only by
// scripts/lab.ts: the lab never writes there). Universe: every migration except the ones analysed by
// hand and the ones rejected by security. The rejected stop being priced at rejection (only a few
// with traction keep being observed), so keeping them would only keep those few: a bias.

const ms = (iso: string): number => Date.parse(iso);
const num = (v: unknown): number => (typeof v === "number" ? v : 0);
const numOrNull = (v: unknown): number | null => (typeof v === "number" ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const PartsSchema = z.record(z.string(), z.number());
const CandidatesSchema = z.array(z.object({ address: z.string(), score: z.number() }).loose());

export function loadTokens(db: DatabaseSync, since: string, until: string): LabToken[] {
  const rows = db
    .prepare(
      `SELECT address, symbol, migrated_at, status, sent_at FROM tokens
       WHERE status NOT IN ('manual', 'rejected') AND migrated_at IS NOT NULL AND migrated_at >= ? AND migrated_at < ?`,
    )
    .all(since, until);
  const candidates = new Map<string, number>();
  for (const r of db.prepare("SELECT token_address, MIN(at) AS first FROM events WHERE type = 'candidate' GROUP BY token_address").all()) {
    const a = str(r.token_address);
    const first = str(r.first);
    if (a !== null && first !== null) candidates.set(a, ms(first));
  }
  const births = new Map<string, Birth>();
  for (const r of db.prepare("SELECT * FROM token_births").all()) {
    const a = str(r.token_address);
    if (a === null) continue;
    births.set(a, {
      secondsToGraduate: numOrNull(r.seconds_to_graduate),
      creatorLaunches24h: numOrNull(r.creator_launches_24h),
      initialBuySol: numOrNull(r.initial_buy_sol),
      curveTxs: r.curve_capped === 1 ? null : numOrNull(r.curve_txs), // capped = only a floor
      curveFailed: r.curve_capped === 1 ? null : numOrNull(r.curve_failed),
      createSlotTxs: numOrNull(r.create_slot_txs),
      lastMinuteTxs: r.curve_capped === 1 ? null : numOrNull(r.last_minute_txs),
      mayhem: numOrNull(r.mayhem),
    });
  }
  const snapsOf = db.prepare(
    `SELECT taken_at, price_usd, liquidity_usd, market_cap_usd, volume_h1_usd, volume_m5_usd, buys_h1, sells_h1, buys_m5, sells_m5
     FROM price_snapshots WHERE token_address = ? ORDER BY taken_at`,
  );
  return rows.flatMap((r): LabToken[] => {
    const address = str(r.address);
    const migrated = str(r.migrated_at);
    if (address === null || migrated === null) return [];
    const snaps: LabSnap[] = snapsOf.all(address).flatMap((s) => {
      const taken = str(s.taken_at);
      const price = numOrNull(s.price_usd);
      if (taken === null || price === null || price <= 0) return [];
      return [
        {
          at: ms(taken),
          price,
          liquidity: num(s.liquidity_usd),
          marketCap: numOrNull(s.market_cap_usd),
          volumeH1: num(s.volume_h1_usd),
          volumeM5: num(s.volume_m5_usd),
          buysH1: num(s.buys_h1),
          sellsH1: num(s.sells_h1),
          buysM5: num(s.buys_m5),
          sellsM5: num(s.sells_m5),
        },
      ];
    });
    const sent = str(r.sent_at);
    return [
      {
        address,
        symbol: str(r.symbol),
        migratedAt: ms(migrated),
        dead: r.status === "dead",
        snaps,
        birth: births.get(address) ?? null,
        candidateAt: candidates.get(address) ?? null,
        proposedAt: sent === null ? null : ms(sent),
      },
    ];
  });
}

export function loadGaps(db: DatabaseSync): Gap[] {
  return db
    .prepare("SELECT start_at, end_at FROM data_gaps")
    .all()
    .flatMap((r) => {
      const s = str(r.start_at);
      const e = str(r.end_at);
      return s === null || e === null ? [] : [{ start: ms(s), end: ms(e) }];
    });
}

export type SimBuy = { address: string; kind: "chosen" | "control"; boughtAt: number; marketPrice: number; liquidity: number };

/** The live simulator's buys (official entry rule), for comparing them with random tokens of the same age. */
export function loadSimBuys(db: DatabaseSync, since: string, until: string): SimBuy[] {
  return db
    .prepare(
      `SELECT b.token_address, b.kind, b.bought_at, COALESCE(b.market_price, b.entry_price) AS price,
              (SELECT liquidity_usd FROM price_snapshots p WHERE p.token_address = b.token_address AND p.taken_at <= b.bought_at
               ORDER BY p.taken_at DESC LIMIT 1) AS liquidity
       FROM sim_buys b WHERE b.bought_at >= ? AND b.bought_at < ?`,
    )
    .all(since, until)
    .flatMap((r): SimBuy[] => {
      const address = str(r.token_address);
      const at = str(r.bought_at);
      const price = numOrNull(r.price);
      if (address === null || at === null || price === null || (r.kind !== "chosen" && r.kind !== "control")) return [];
      return [{ address, kind: r.kind, boughtAt: ms(at), marketPrice: price, liquidity: num(r.liquidity) }];
    });
}

/** Proposal blocks with their candidates in score order, and the score parts as they were then (when kept). */
export function loadBlocks(db: DatabaseSync, since: string, until: string): Block[] {
  const partsOf = db.prepare("SELECT score_json_at_start FROM entry_watch WHERE token_address = ? AND block_id = ?");
  return db
    .prepare("SELECT block_id, sent_at, candidates_json FROM proposals WHERE block_id >= ? AND block_id < ? ORDER BY block_id")
    .all(since, until)
    .flatMap((r): Block[] => {
      const id = str(r.block_id);
      const json = str(r.candidates_json);
      if (id === null || json === null) return [];
      const list = CandidatesSchema.safeParse(JSON.parse(json));
      if (!list.success) {
        console.error(`[lab] block ${id}: candidates_json has an unexpected shape, block skipped:`, list.error.message);
        return [];
      }
      const sent = str(r.sent_at);
      const candidates = list.data.map(({ address, score }, i) => {
        const partsJson = str(partsOf.get(address, id)?.score_json_at_start);
        const parsed = partsJson === null ? null : PartsSchema.safeParse(JSON.parse(partsJson));
        return { address, rank: i + 1, score, parts: parsed?.success === true ? parsed.data : null };
      });
      return [{ id, sent: sent !== null, closeAt: ms(id) + 30 * 60_000 + 30_000, candidates }];
    });
}
