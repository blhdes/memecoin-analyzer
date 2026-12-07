import type { SQLInputValue } from "node:sqlite";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { strategyParams, toWatchInput, type WatchRow } from "../sim/metrics.ts";
import { runStrategy, STRATEGY_IDS, strategyStats, type ExitMode, type ExitReason, type SoldPart, type StrategyId, type StrategyParams, type StrategyStats, type Trade } from "../sim/strategies.ts";
import { createGapMarks, type GapMark } from "./gapMarks.ts";
import { mayHaveImage } from "./images.ts";

// The "En paralelo" tab of Compras: the experimental ways to buy (src/sim/strategies.ts) on the
// same waits, all judged with the same exit (window, ladder or simple, chosen in the tab). Not official: only
// for refining the rule and the analysis.

export const ParallelFilters = z.object({
  kind: z.enum(["all", "chosen", "control"]).catch("all"),
  period: z.enum(["trial", "24h", "7d", "all"]).catch("trial"), // trial = since simulation.trial_since
  exit: z.enum(["simple", "ladder", "window"]).catch("window"),
});
export type ParallelFilters = z.infer<typeof ParallelFilters>;

const PERIOD_MS = { "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000, all: null } as const;

/** Start of a period filter, or null for everything. "trial" = the current test week. */
export function periodStart(period: "trial" | keyof typeof PERIOD_MS, config: Config, now: number): number | null {
  if (period === "trial") return Date.parse(config.simulation.trial_since);
  const ms = PERIOD_MS[period];
  return ms === null ? null : now - ms;
}
const LIMIT = 300;

export type ParallelCell = {
  status: "waiting" | "no_entry" | "open" | "closed";
  entryAt: string | null;
  entryMarketPrice: number | null;
  exitAt: string | null;
  reason: ExitReason | null;
  sold: { at: string; levelPct: number }[]; // ladder and window exits: parts sold on the way
  returnPct: number | null; // closed: final; open: as if sold now
  gap: GapMark | null; // a hole in the data could have changed it: shown, left out of the summary
};
export type ParallelRow = {
  watchId: number;
  address: string;
  symbol: string | null;
  image: boolean;
  kind: "chosen" | "control";
  rank: number | null;
  startedAt: string;
  cells: Record<StrategyId, ParallelCell>;
};

const iso = (ms: number): string => new Date(ms).toISOString();
const soldParts = (parts: SoldPart[]): ParallelCell["sold"] => parts.map((x) => ({ at: iso(x.at), levelPct: x.levelPct }));

export function createParallel(db: Db, getConfig: () => Config) {
  const gapMarks = createGapMarks(db.raw);
  return {
    list(f: ParallelFilters, now = Date.now()): {
      params: StrategyParams;
      exit: ExitMode;
      summary: Record<StrategyId, StrategyStats>;
      leftOut: Record<StrategyId, number>; // trades a hole in the data could have changed
      rows: ParallelRow[];
    } {
      const config = getConfig();
      const marks = gapMarks.load();
      const params = strategyParams(config);
      const where: string[] = [];
      const args: SQLInputValue[] = [];
      const since = periodStart(f.period, config, now);
      if (since !== null) {
        where.push("w.started_at >= ?");
        args.push(iso(since));
      }
      if (f.kind === "chosen") where.push("w.kind = 'chosen'");
      if (f.kind === "control") where.push("w.kind = 'control'");
      const rows = db.raw
        .prepare(
          `SELECT w.id, w.token_address, w.block_id, w.kind, w.rank, w.started_at, w.start_price_usd, w.status,
                  w.whales_exited_pp, b.bought_at, b.market_price, b.entry_price, b.size_usd,
                  t.symbol, t.image_url, t.metadata_uri
           FROM entry_watch w
           JOIN tokens t ON t.address = w.token_address
           LEFT JOIN sim_buys b ON b.watch_id = w.id
           ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY w.started_at DESC LIMIT ?`,
        )
        .all(...args, LIMIT);

      const snapCache = new Map<string, ReturnType<Db["entrySnapshots"]>>();
      const snapsOf = (address: string): ReturnType<Db["entrySnapshots"]> => {
        let s = snapCache.get(address);
        if (s === undefined) {
          s = db.entrySnapshots(address);
          snapCache.set(address, s);
        }
        return s;
      };

      const watches = rows.map((r) => {
        const row: WatchRow = {
          token_address: String(r.token_address),
          block_id: String(r.block_id),
          kind: r.kind === "chosen" ? "chosen" : "control",
          rank: r.rank === null ? null : Number(r.rank),
          started_at: String(r.started_at),
          start_price_usd: r.start_price_usd === null ? null : Number(r.start_price_usd),
          status: r.status === "bought" ? "bought" : r.status === "no_entry" ? "no_entry" : "waiting",
          whales_exited_pp: r.whales_exited_pp === null ? null : Number(r.whales_exited_pp),
          bought_at: r.bought_at === null ? null : String(r.bought_at),
          market_price: r.market_price === null ? null : Number(r.market_price),
          entry_price: r.entry_price === null ? null : Number(r.entry_price),
          size_usd: r.size_usd === null ? null : Number(r.size_usd),
        };
        return { r, row, input: toWatchInput(row), snaps: snapsOf(row.token_address) };
      });

      const counted: Record<StrategyId, Trade[]> = { at_proposal: [], lateral: [] };
      const leftOut: Record<StrategyId, number> = { at_proposal: 0, lateral: 0 };
      const out = watches.map(({ r, row, input, snaps }): ParallelRow => {
        const cells = {} as Record<StrategyId, ParallelCell>;
        for (const id of STRATEGY_IDS) {
          const t = runStrategy(id, input, snaps, now, params, f.exit);
          const gap = marks.trade(Number(r.id), id, f.exit);
          if (gap === null) counted[id].push(t);
          else leftOut[id]++;
          cells[id] =
            t.status === "closed"
              ? { status: "closed", entryAt: iso(t.entry.at), entryMarketPrice: t.entry.marketPrice, exitAt: iso(t.exit.at), reason: t.exit.reason, sold: soldParts(t.exit.sold), returnPct: t.exit.returnPct, gap }
              : t.status === "open"
                ? { status: "open", entryAt: iso(t.entry.at), entryMarketPrice: t.entry.marketPrice, exitAt: null, reason: null, sold: soldParts(t.sold ?? []), returnPct: t.returnPct, gap }
                : { status: t.status, entryAt: null, entryMarketPrice: null, exitAt: null, reason: null, sold: [], returnPct: null, gap };
        }
        return {
          watchId: Number(r.id),
          address: row.token_address,
          symbol: r.symbol === null ? null : String(r.symbol),
          image: mayHaveImage({ image_url: r.image_url === null ? null : String(r.image_url), metadata_uri: r.metadata_uri === null ? null : String(r.metadata_uri) }),
          kind: row.kind,
          rank: row.rank,
          startedAt: row.started_at,
          cells,
        };
      });

      const summary = { at_proposal: strategyStats(counted.at_proposal), lateral: strategyStats(counted.lateral) };
      return { params, exit: f.exit, summary, leftOut, rows: out };
    },
  };
}
