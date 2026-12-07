// Finds holes in the 5-min snapshots (power cuts, the tower off) and marks the results they could
// have changed, so they stop counting (table gap_effects, read by the panel). Results the hole
// didn't change keep counting. Logic in src/sim/gaps.ts.
// Runs every 15 min (deploy/memecoin-gaps.timer); safe to run by hand: node scripts/gap-effects.ts
import { z } from "zod";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { strategyParams, toWatchInput, type WatchRow } from "../src/sim/metrics.ts";
import { entryChanged, execChanged, fillGap, findGaps, peakHidden, trackedAt, tradesChanged, type Candle, type ExecPlan, type Gap, type GapReason } from "../src/sim/gaps.ts";

const HOUR = 3_600_000;
const LOOK_BACK_MS = 4 * 24 * HOUR; // holes older than this were settled long ago
const FETCHES_PER_RUN = 20; // GeckoTerminal answers 429 after a few quick calls; the rest wait for the next run
const FETCH_SPACING_MS = 12_000;
const BUSY_WAIT_MS = 60_000;

const config = loadConfig();
const db = openDb(config.database.path);
const raw = db.raw;
const params = strategyParams(config);
const now = Date.now();
const iso = (ms: number): string => new Date(ms).toISOString();

// 1. The holes: minutes with snapshots, then pauses longer than MIN_GAP_MS between them.
const rounds = raw
  .prepare(
    `SELECT MIN(taken_at) AS first, MAX(taken_at) AS last FROM price_snapshots
     WHERE taken_at >= ? GROUP BY substr(taken_at, 1, 16)`,
  )
  .all(iso(now - LOOK_BACK_MS))
  .map((r): [number, number] => [Date.parse(String(r.first)), Date.parse(String(r.last))]);
const gaps = findGaps(rounds);
const saveGap = raw.prepare("INSERT OR IGNORE INTO data_gaps (start_at, end_at) VALUES (?, ?)");
for (const g of gaps) saveGap.run(iso(g.start), iso(g.end));

// 2. Candles around a hole, fetched once per token (kept in gap_candles).
const Ohlcv = z.object({
  data: z.object({ attributes: z.object({ ohlcv_list: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])) }) }),
});
const Stored = z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])); // unix, high, low, close
const toCandles = (rows: z.infer<typeof Stored>): Candle[] => rows.map(([t, high, low, close]) => ({ t: t * 1000, high, low, close }));
const getCandles = raw.prepare("SELECT candles_json FROM gap_candles WHERE token_address = ? AND gap_start = ?");
const putCandles = raw.prepare("INSERT OR REPLACE INTO gap_candles (token_address, gap_start, candles_json, fetched_at) VALUES (?, ?, ?, ?)");
const poolOf = raw.prepare("SELECT pair_address FROM tokens WHERE address = ?");
let fetches = 0;

async function candlesFor(address: string, gap: Gap): Promise<Candle[] | null> {
  const stored = getCandles.get(address, iso(gap.start));
  if (stored !== undefined) return toCandles(Stored.parse(JSON.parse(String(stored.candles_json))));
  const pool = poolOf.get(address)?.pair_address;
  if (pool === null || pool === undefined) return [];
  if (fetches >= FETCHES_PER_RUN) return null; // next run
  if (fetches > 0) await new Promise((ok) => setTimeout(ok, FETCH_SPACING_MS));
  fetches++;
  const minutes = Math.ceil((gap.end - gap.start) / 60_000) + 30;
  const before = Math.floor(gap.end / 1000) + 600;
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${String(pool)}/ohlcv/minute?aggregate=1&before_timestamp=${before}&limit=${Math.min(minutes, 1000)}&currency=usd`;
  let res = await fetch(url, { headers: { accept: "application/json" } });
  if (res.status === 429) {
    await new Promise((ok) => setTimeout(ok, BUSY_WAIT_MS)); // one more try after a pause
    res = await fetch(url, { headers: { accept: "application/json" } });
  }
  if (res.status === 429) {
    console.warn(`[gaps] GeckoTerminal busy (429) for ${address}, next run`);
    fetches = FETCHES_PER_RUN;
    return null;
  }
  if (!res.ok) throw new Error(`[gaps] GeckoTerminal answered ${res.status} for pool ${String(pool)} (${address})`);
  const parsed = Ohlcv.safeParse(await res.json());
  if (!parsed.success) throw new Error(`[gaps] unexpected GeckoTerminal answer for pool ${String(pool)} (${address}): ${parsed.error.message}`);
  const kept: z.infer<typeof Stored> = parsed.data.data.attributes.ohlcv_list.map(([t, , high, low, close]) => [t, high, low, close]);
  putCandles.run(address, iso(gap.start), JSON.stringify(kept), iso(Date.now()));
  return toCandles(kept);
}

// 3. Verdicts. Each checked wait/position gets its rows replaced, so a run always leaves the current answer.
const clear = raw.prepare("DELETE FROM gap_effects WHERE target = ? AND ref_id = ? AND gap_start = ?");
const mark = raw.prepare(
  "INSERT OR REPLACE INTO gap_effects (target, ref_id, arm, exit, gap_start, reason, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
);
const waits = raw.prepare(
  `SELECT w.id, w.token_address, w.block_id, w.kind, w.rank, w.started_at, w.start_price_usd, w.status, w.closed_at, w.deadline,
          b.bought_at, b.market_price, b.entry_price, b.size_usd
   FROM entry_watch w LEFT JOIN sim_buys b ON b.watch_id = w.id
   WHERE w.started_at >= ? AND w.started_at <= ?`,
);
const positions = raw.prepare(
  `SELECT p.id, p.opened_at, p.closed_at, p.exit_json, p.token_address, b.market_price
   FROM exec_positions p LEFT JOIN sim_buys b ON b.id = p.sim_buy_id
   WHERE p.opened_at < ? AND (p.closed_at IS NULL OR p.closed_at > ?)`,
);

let checked = 0;
let marked = 0;
let pending = 0;
for (const gap of gaps) {
  const gapKey = iso(gap.start);
  const reach = (config.entry.max_wait_hours + Math.max(config.strategies.max_hold_hours, config.strategies.window_hours) + 1) * HOUR;
  for (const r of waits.all(iso(gap.start - reach), iso(now))) {
    const address = String(r.token_address);
    const real = db.entrySnapshots(address);
    if (!trackedAt(real, gap)) continue;
    const row: WatchRow = {
      token_address: address,
      block_id: String(r.block_id),
      kind: r.kind === "chosen" ? "chosen" : "control",
      rank: r.rank === null ? null : Number(r.rank),
      started_at: String(r.started_at),
      start_price_usd: r.start_price_usd === null ? null : Number(r.start_price_usd),
      status: r.status === "bought" ? "bought" : r.status === "no_entry" ? "no_entry" : "waiting",
      whales_exited_pp: null,
      bought_at: r.bought_at === null ? null : String(r.bought_at),
      market_price: r.market_price === null ? null : Number(r.market_price),
      entry_price: r.entry_price === null ? null : Number(r.entry_price),
      size_usd: r.size_usd === null ? null : Number(r.size_usd),
    };
    const input = toWatchInput(row);
    const start = Date.parse(row.started_at);
    const decided = row.bought_at !== null ? Date.parse(row.bought_at) : r.closed_at !== null ? Date.parse(String(r.closed_at)) : Math.min(now, Date.parse(String(r.deadline)));

    const candles = await candlesFor(address, gap);
    if (candles === null) {
      pending++;
      continue;
    }
    const filled = fillGap(real, candles, gap);
    const id = Number(r.id);
    clear.run("watch", id, gapKey);
    const stamp = iso(now);
    if (entryChanged(real, filled, gap, start, decided, config.entry)) {
      mark.run("watch", id, "lateral", "all", gapKey, "entry", stamp);
      marked++;
    }
    for (const t of tradesChanged(input, real, filled, now, params)) {
      mark.run("watch", id, t.arm, t.exit, gapKey, "exit", stamp);
      marked++;
    }
    // Compras → Oficial: its best moment (from the buy, or from the proposal if it didn't buy).
    if (peakHidden(real, candles, gap, row.bought_at !== null ? Date.parse(row.bought_at) : start)) {
      mark.run("watch", id, "peak", "all", gapKey, "peak", stamp);
      marked++;
    }
    checked++;
  }

  for (const p of positions.all(iso(gap.end), iso(gap.start))) {
    const plan = JSON.parse(String(p.exit_json)) as Partial<ExecPlan> & { exit?: string };
    if (plan.exit !== "window" || plan.window === undefined || plan.stop_loss_pct === undefined || p.market_price === null) {
      console.warn(`[gaps] position ${String(p.id)}: not a window exit or no entry price; left as it is`);
      continue;
    }
    const candles = await candlesFor(String(p.token_address), gap);
    if (candles === null) {
      pending++;
      continue;
    }
    const why: GapReason | null = execChanged(
      Date.parse(String(p.opened_at)),
      p.closed_at === null ? null : Date.parse(String(p.closed_at)),
      Number(p.market_price),
      plan as ExecPlan,
      candles,
      gap,
    );
    clear.run("exec", Number(p.id), gapKey);
    if (why !== null) {
      mark.run("exec", Number(p.id), "exec", "all", gapKey, why, iso(now));
      marked++;
    }
    checked++;
  }
}

console.log(`[gaps] ${gaps.length} hole(s) in the last 4 days; ${checked} checked, ${marked} results marked, ${pending} waiting for candles`);
