import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { z } from "zod";
import { performance, type PricePoint } from "../sim/tracker.ts";
import { createGapMarks, type GapMark } from "./gapMarks.ts";
import { mayHaveImage } from "./images.ts";
import { thin } from "./queries.ts";

// The "Compras" page: every wait for the entry rule (bought, no entry, still waiting), with how it
// went. Bought ones are measured from the simulated buy; the others from the price at the proposal
// ("if you had bought right away"), so the rule can be judged against not using it.

export const BuysFilters = z.object({
  status: z.enum(["bought", "no_entry", "waiting", "all"]).catch("bought"),
  kind: z.enum(["all", "chosen", "others"]).catch("all"),
  period: z.enum(["24h", "7d", "all"]).catch("7d"),
  sort: z.enum(["recent", "pnl", "pnl_low", "peak"]).catch("recent"),
});
export type BuysFilters = z.infer<typeof BuysFilters>;

const PERIOD_MS = { "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000, all: null } as const;
const SPARK_POINTS = 48;
const LIMIT = 300;

export type BuyPerf = {
  pnlPct: number | null;
  pnlUsd: number | null;
  currentPrice: number | null;
  peakPct: number | null;
  minutesToPeak: number | null;
  maxDrawdownPct: number | null;
  reached50: boolean;
  reached100: boolean;
};

export type BuyItem = {
  watchId: number;
  address: string;
  symbol: string | null;
  name: string | null;
  image: boolean;
  blockId: string;
  kind: "chosen" | "control";
  rank: number | null;
  status: "waiting" | "bought" | "no_entry";
  startedAt: string;
  deadline: string;
  closedAt: string | null;
  startPrice: number | null;
  boughtAt: string | null;
  entryPrice: number | null;
  sizeUsd: number | null;
  basis: "entry" | "proposal"; // what the numbers are measured from
  perf: BuyPerf | null;
  spark: number[] | null;
  // A hole in the data (power cut) could have changed it: the rule's buy (pnl left out of the
  // totals) or its best moment (left out of +50 % and the median top).
  gap: { entry: GapMark | null; peak: GapMark | null };
};

export type BuysSummary = {
  counts: Record<"bought" | "no_entry" | "waiting", number>; // with kind + period applied, any status
  shown: number;
  invested: number; // bought rows shown
  valueNow: number;
  reached50: number; // share (%) of shown rows with data that reached +50 %
  medianPeakPct: number | null;
  leftOut: number; // shown rows with something a hole in the data could have changed
};

const n = (v: SQLInputValue | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const s = (v: SQLInputValue | undefined): string | null => (v === null || v === undefined ? null : String(v));

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] ?? null) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

export function createBuys(db: DatabaseSync, getFeePct: () => number) {
  const pointsOf = db.prepare("SELECT taken_at, price_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at");
  const gapMarks = createGapMarks(db);

  return {
    list(f: BuysFilters, now = Date.now()): { items: BuyItem[]; summary: BuysSummary } {
      const feePct = getFeePct();
      const marks = gapMarks.load();
      const where: string[] = [];
      const args: SQLInputValue[] = [];
      const since = PERIOD_MS[f.period];
      if (since !== null) {
        where.push("w.started_at >= ?");
        args.push(new Date(now - since).toISOString());
      }
      if (f.kind === "chosen") where.push("w.kind = 'chosen'");
      if (f.kind === "others") where.push("w.kind = 'control'");
      const base = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

      const counts = { bought: 0, no_entry: 0, waiting: 0 };
      for (const r of db.prepare(`SELECT w.status, COUNT(*) AS c FROM entry_watch w ${base} GROUP BY w.status`).all(...args)) {
        const key = String(r.status);
        if (key === "bought" || key === "no_entry" || key === "waiting") counts[key] = Number(r.c);
      }

      const statusWhere = f.status === "all" ? base : `${base}${base === "" ? "WHERE" : " AND"} w.status = ?`;
      const rows = db
        .prepare(
          `SELECT w.id, w.token_address, w.block_id, w.kind, w.rank, w.status, w.started_at, w.deadline, w.closed_at,
                  w.start_price_usd, b.bought_at, b.entry_price, b.size_usd,
                  t.symbol, t.name, t.image_url, t.metadata_uri
           FROM entry_watch w
           JOIN tokens t ON t.address = w.token_address
           LEFT JOIN sim_buys b ON b.watch_id = w.id
           ${statusWhere}
           ORDER BY w.started_at DESC LIMIT ?`,
        )
        .all(...args, ...(f.status === "all" ? [] : [f.status]), LIMIT);

      const pointsCache = new Map<string, PricePoint[]>();
      const points = (address: string): PricePoint[] => {
        let p = pointsCache.get(address);
        if (p === undefined) {
          p = pointsOf.all(address).map((r) => ({ at: Date.parse(String(r.taken_at)), price: Number(r.price_usd) }));
          pointsCache.set(address, p);
        }
        return p;
      };

      const items = rows.map((r): BuyItem => {
        const address = String(r.token_address);
        const entryPrice = n(r.entry_price);
        const boughtAt = s(r.bought_at);
        const startPrice = n(r.start_price_usd);
        const startedAt = String(r.started_at);
        const sizeUsd = n(r.size_usd);
        const bought = entryPrice !== null && boughtAt !== null;
        // Not bought: as if bought at the proposal price, with the same fee as a real simulated buy.
        const basisPrice = bought ? entryPrice : startPrice === null ? null : startPrice * (1 + feePct / 100);
        const basisAt = Date.parse(bought ? boughtAt : startedAt);
        const series = points(address);
        let perf: BuyPerf | null = null;
        if (basisPrice !== null && basisPrice > 0) {
          const p = performance(basisPrice, sizeUsd ?? 1, basisAt, series, now, Infinity);
          perf = {
            pnlPct: p.pnlPct ?? null,
            pnlUsd: bought ? (p.pnlUsd ?? null) : null,
            currentPrice: p.currentPrice ?? null,
            peakPct: p.peakPct ?? null,
            minutesToPeak: p.minutesToPeak ?? null,
            maxDrawdownPct: p.maxDrawdownPct ?? null,
            reached50: p.reached50,
            reached100: p.reached100,
          };
        }
        const after = series.filter((pt) => pt.at >= basisAt).map((pt) => pt.price);
        return {
          watchId: Number(r.id),
          address,
          symbol: s(r.symbol),
          name: s(r.name),
          image: mayHaveImage({ image_url: s(r.image_url), metadata_uri: s(r.metadata_uri) }),
          blockId: String(r.block_id),
          kind: r.kind === "chosen" ? "chosen" : "control",
          rank: n(r.rank),
          status: r.status === "bought" ? "bought" : r.status === "no_entry" ? "no_entry" : "waiting",
          startedAt,
          deadline: String(r.deadline),
          closedAt: s(r.closed_at),
          startPrice,
          boughtAt,
          entryPrice,
          sizeUsd,
          basis: bought ? "entry" : "proposal",
          perf,
          spark: after.length >= 3 ? thin(after, SPARK_POINTS) : null,
          // Only a bought row's result depends on the rule's timing; the rest are measured from the proposal.
          gap: { entry: bought ? marks.entry(Number(r.id)) : null, peak: marks.peak(Number(r.id)) },
        };
      });

      const key = (i: BuyItem): number | null =>
        f.sort === "peak" ? (i.perf?.peakPct ?? null) : f.sort === "pnl" || f.sort === "pnl_low" ? (i.perf?.pnlPct ?? null) : null;
      if (f.sort !== "recent") {
        const dir = f.sort === "pnl_low" ? 1 : -1;
        items.sort((a, b) => {
          const ka = key(a);
          const kb = key(b);
          if (ka === null || kb === null) return ka === null ? (kb === null ? 0 : 1) : -1; // no data last
          return (ka - kb) * dir;
        });
      }

      const boughtShown = items.filter((i) => i.basis === "entry" && i.sizeUsd !== null && i.gap.entry === null);
      const invested = boughtShown.reduce((sum, i) => sum + (i.sizeUsd ?? 0), 0);
      const valueNow = boughtShown.reduce((sum, i) => sum + (i.sizeUsd ?? 0) * (1 + (i.perf?.pnlPct ?? 0) / 100), 0);
      const withPeak = items.filter((i) => i.perf?.peakPct !== null && i.perf?.peakPct !== undefined && i.gap.peak === null && i.gap.entry === null);
      return {
        items,
        summary: {
          counts,
          shown: items.length,
          invested,
          valueNow,
          reached50: withPeak.length === 0 ? 0 : (withPeak.filter((i) => i.perf?.reached50 === true).length / withPeak.length) * 100,
          medianPeakPct: median(withPeak.map((i) => i.perf?.peakPct ?? 0)),
          leftOut: items.filter((i) => i.gap.entry !== null || i.gap.peak !== null).length,
        },
      };
    },
  };
}
