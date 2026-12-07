import type { Hono } from "hono";
import type { SQLInputValue } from "node:sqlite";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { strategyParams, toWatchInput, type WatchRow } from "../sim/metrics.ts";
import { runStrategy, type ExitReason, type Trade } from "../sim/strategies.ts";
import { createGapMarks, type GapMark } from "./gapMarks.ts";
import { mayHaveImage } from "./images.ts";
import { periodStart } from "./parallel.ts";

// Compras → Detalle (test week, 2026-12-07): one row per wait (chosen and control) with the market
// as it was at the proposal (market cap, price, liquidity, volume, buys/sells), what happened in the
// next 3 hours (top, bottom, which came first: +50 % or −30 %, value at 3 h), the official rule's buy
// and both ways to buy judged with the window exit. Highs and lows come from the saved 1-min candles
// when there are any (real highs and lows), otherwise from our 5-min snapshots. Also as CSV, for
// charts made elsewhere. Read-only.

const HOUR = 3_600_000;
const WINDOW_MS = 3 * HOUR;
const LIMIT = 1000;

export const DetailFilters = z.object({
  kind: z.enum(["all", "chosen", "control"]).catch("all"),
  period: z.enum(["trial", "24h", "7d", "all"]).catch("trial"),
});
export type DetailFilters = z.infer<typeof DetailFilters>;

// gap: a hole in the data (power cut) could have changed this result, so it doesn't count.
type Exit = { status: Trade["status"]; returnPct: number | null; reason: ExitReason | null; gap: GapMark | null };
export type DetailRow = {
  watchId: number;
  address: string;
  symbol: string | null;
  image: boolean;
  kind: "chosen" | "control";
  rank: number | null;
  score: number | null; // as it was in its block
  proposedAt: string;
  minutesFromMigration: number | null;
  at: {
    price: number | null;
    marketCap: number | null;
    liquidity: number | null;
    volumeM5: number | null;
    volumeH1: number | null;
    buysM5: number | null;
    sellsM5: number | null;
  };
  next3h: {
    done: boolean; // the 3 hours have passed
    source: "1m" | "5m" | null;
    peakPct: number | null;
    peakMarketCap: number | null;
    minutesToPeak: number | null;
    lowPct: number | null;
    first: "up50" | "down30" | null; // which came first
    minutesToUp50: number | null;
    endPct: number | null; // value at 3 h (or now, if not done)
    endMarketCap: number | null;
  };
  rule: { status: "waiting" | "bought" | "no_entry"; minutesAfter: number | null; vsProposalPct: number | null; marketCap: number | null; gap: GapMark | null };
  window: { lateral: Exit; atProposal: Exit };
};
export type DetailAnswer = { since: string | null; trialSince: string; rows: DetailRow[] };

const num = (v: unknown): number | null => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const pctVs = (p: number | null, base: number | null): number | null => (p === null || base === null || base <= 0 ? null : (p / base - 1) * 100);

function exitOf(t: Trade, gap: GapMark | null): Exit {
  if (t.status === "closed") return { status: t.status, returnPct: t.exit.returnPct, reason: t.exit.reason, gap };
  if (t.status === "open") return { status: t.status, returnPct: t.returnPct, reason: null, gap };
  return { status: t.status, returnPct: null, reason: null, gap };
}

export function createDetail(db: Db, getConfig: () => Config) {
  const fullSnaps = db.raw.prepare(
    `SELECT taken_at, price_usd, liquidity_usd, market_cap_usd, volume_m5_usd, volume_h1_usd, buys_m5, sells_m5
     FROM price_snapshots WHERE token_address = ? AND taken_at >= ? AND taken_at <= ? ORDER BY taken_at`,
  );
  const minutes = db.raw.prepare("SELECT t, high, low, close FROM candles_1m WHERE token_address = ? AND t >= ? AND t <= ? ORDER BY t");
  const blockOf = db.raw.prepare("SELECT candidates_json FROM proposals WHERE block_id = ?");
  const gapMarks = createGapMarks(db.raw);

  function list(f: DetailFilters, now = Date.now()): DetailAnswer {
    const config = getConfig();
    const marks = gapMarks.load();
    const params = strategyParams(config);
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    const since = periodStart(f.period, config, now);
    if (since !== null) {
      where.push("w.started_at >= ?");
      args.push(new Date(since).toISOString());
    }
    if (f.kind !== "all") where.push(`w.kind = '${f.kind}'`);
    const rows = db.raw
      .prepare(
        `SELECT w.id, w.token_address, w.block_id, w.kind, w.rank, w.started_at, w.start_price_usd, w.status,
                w.whales_exited_pp, b.bought_at, b.market_price, b.entry_price, b.size_usd,
                t.symbol, t.image_url, t.metadata_uri, t.migrated_at
         FROM entry_watch w
         JOIN tokens t ON t.address = w.token_address
         LEFT JOIN sim_buys b ON b.watch_id = w.id
         ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY w.started_at DESC LIMIT ?`,
      )
      .all(...args, LIMIT);

    const out = rows.map((r): DetailRow => {
      const address = String(r.token_address);
      const start = Date.parse(String(r.started_at));
      const p0 = num(r.start_price_usd);
      const row: WatchRow = {
        token_address: address,
        block_id: String(r.block_id),
        kind: r.kind === "chosen" ? "chosen" : "control",
        rank: num(r.rank),
        started_at: String(r.started_at),
        start_price_usd: p0,
        status: r.status === "bought" ? "bought" : r.status === "no_entry" ? "no_entry" : "waiting",
        whales_exited_pp: num(r.whales_exited_pp),
        bought_at: r.bought_at === null ? null : String(r.bought_at),
        market_price: num(r.market_price),
        entry_price: num(r.entry_price),
        size_usd: num(r.size_usd),
      };

      // Market at the proposal: the latest snapshot at or before it (else the first one after).
      const snaps = fullSnaps.all(address, new Date(start - HOUR).toISOString(), new Date(start + WINDOW_MS + 10 * 60_000).toISOString());
      const before = snaps.filter((s) => Date.parse(String(s.taken_at)) <= start).at(-1) ?? snaps[0];
      const supply = (() => {
        for (const s of [...snaps].reverse()) {
          const cap = num(s.market_cap_usd);
          const price = num(s.price_usd);
          if (cap !== null && price !== null && cap > 0 && price > 0) return cap / price;
        }
        return null;
      })();
      const cap = (price: number | null): number | null => (price === null || supply === null ? null : price * supply);

      // Next 3 hours: 1-min candles (real highs/lows) when saved, else snapshots.
      const end = Math.min(start + WINDOW_MS, now);
      const candles = minutes.all(address, Math.floor(start / 1000), Math.floor(end / 1000));
      const path: { at: number; high: number; low: number; close: number }[] =
        candles.length > 0
          ? candles.map((c) => ({ at: Number(c.t) * 1000 + 60_000, high: Number(c.high), low: Number(c.low), close: Number(c.close) }))
          : snaps
              .map((s) => ({ at: Date.parse(String(s.taken_at)), p: Number(s.price_usd) }))
              .filter((s) => s.at > start && s.at <= end && s.p > 0)
              .map((s) => ({ at: s.at, high: s.p, low: s.p, close: s.p }));
      let peak: (typeof path)[number] | undefined;
      let low: (typeof path)[number] | undefined;
      let first: DetailRow["next3h"]["first"] = null;
      let up50At: number | null = null;
      for (const c of path) {
        if (peak === undefined || c.high > peak.high) peak = c;
        if (low === undefined || c.low < low.low) low = c;
        if (p0 !== null && first === null) {
          const up = c.high >= p0 * 1.5;
          const down = c.low <= p0 * 0.7;
          if (up && down) first = c.close >= p0 ? "up50" : "down30"; // both inside one candle: use where it closed
          else if (up) first = "up50";
          else if (down) first = "down30";
        }
        if (p0 !== null && up50At === null && c.high >= p0 * 1.5) up50At = c.at;
      }
      const last = path.at(-1);

      const buyAt = row.bought_at === null ? null : Date.parse(row.bought_at);
      const lateral = runStrategy("lateral", toWatchInput(row), db.entrySnapshots(address), now, params, "window");
      const atProposal = runStrategy("at_proposal", toWatchInput(row), db.entrySnapshots(address), now, params, "window");

      const block = blockOf.get(String(r.block_id))?.candidates_json;
      let score: number | null = null;
      if (typeof block === "string") {
        try {
          const found = (JSON.parse(block) as { address: string; score: number }[]).find((c) => c.address === address);
          score = found === undefined ? null : found.score;
        } catch (err) {
          console.error(`[web] detail: bad candidates_json in block ${String(r.block_id)}:`, err);
        }
      }
      const migratedAt = r.migrated_at === null ? null : Date.parse(String(r.migrated_at));

      return {
        watchId: Number(r.id),
        address,
        symbol: r.symbol === null ? null : String(r.symbol),
        image: mayHaveImage({ image_url: r.image_url === null ? null : String(r.image_url), metadata_uri: r.metadata_uri === null ? null : String(r.metadata_uri) }),
        kind: row.kind,
        rank: row.rank,
        score,
        proposedAt: row.started_at,
        minutesFromMigration: migratedAt === null || !Number.isFinite(migratedAt) ? null : Math.round((start - migratedAt) / 60_000),
        at: {
          price: p0 ?? num(before?.price_usd),
          marketCap: cap(p0 ?? num(before?.price_usd)) ?? num(before?.market_cap_usd),
          liquidity: num(before?.liquidity_usd),
          volumeM5: num(before?.volume_m5_usd),
          volumeH1: num(before?.volume_h1_usd),
          buysM5: num(before?.buys_m5),
          sellsM5: num(before?.sells_m5),
        },
        next3h: {
          done: now >= start + WINDOW_MS,
          source: path.length === 0 ? null : candles.length > 0 ? "1m" : "5m",
          peakPct: pctVs(peak?.high ?? null, p0),
          peakMarketCap: cap(peak?.high ?? null),
          minutesToPeak: peak === undefined ? null : Math.round((peak.at - start) / 60_000),
          lowPct: pctVs(low?.low ?? null, p0),
          first,
          minutesToUp50: up50At === null ? null : Math.round((up50At - start) / 60_000),
          endPct: pctVs(last?.close ?? null, p0),
          endMarketCap: cap(last?.close ?? null),
        },
        rule: {
          status: row.status,
          minutesAfter: buyAt === null ? null : Math.round((buyAt - start) / 60_000),
          vsProposalPct: pctVs(row.market_price, p0),
          marketCap: cap(row.market_price),
          gap: marks.entry(Number(r.id)),
        },
        window: {
          lateral: exitOf(lateral, marks.trade(Number(r.id), "lateral", "window")),
          atProposal: exitOf(atProposal, marks.trade(Number(r.id), "at_proposal", "window")),
        },
      };
    });
    return { since: since === null ? null : new Date(since).toISOString(), trialSince: config.simulation.trial_since, rows: out };
  }

  return { list };
}

const CSV_COLUMNS: [string, (r: DetailRow) => string | number | null][] = [
  ["propuesta_utc", (r) => r.proposedAt],
  ["token", (r) => r.symbol],
  ["direccion", (r) => r.address],
  ["tipo", (r) => (r.kind === "chosen" ? "elegido" : "control")],
  ["puesto", (r) => r.rank],
  ["puntuacion", (r) => r.score],
  ["min_desde_migracion", (r) => r.minutesFromMigration],
  ["precio_usd", (r) => r.at.price],
  ["capitalizacion_usd", (r) => r.at.marketCap],
  ["liquidez_usd", (r) => r.at.liquidity],
  ["volumen_5m_usd", (r) => r.at.volumeM5],
  ["volumen_1h_usd", (r) => r.at.volumeH1],
  ["compras_5m", (r) => r.at.buysM5],
  ["ventas_5m", (r) => r.at.sellsM5],
  ["3h_completas", (r) => (r.next3h.done ? 1 : 0)],
  ["fuente_3h", (r) => r.next3h.source],
  ["max_3h_pct", (r) => r.next3h.peakPct],
  ["max_3h_capitalizacion_usd", (r) => r.next3h.peakMarketCap],
  ["min_hasta_max", (r) => r.next3h.minutesToPeak],
  ["min_3h_pct", (r) => r.next3h.lowPct],
  ["primero", (r) => (r.next3h.first === "up50" ? "+50" : r.next3h.first === "down30" ? "-30" : null)],
  ["min_hasta_mas50", (r) => r.next3h.minutesToUp50],
  ["a_las_3h_pct", (r) => r.next3h.endPct],
  ["a_las_3h_capitalizacion_usd", (r) => r.next3h.endMarketCap],
  ["regla_estado", (r) => r.rule.status],
  ["regla_min_tras_propuesta", (r) => r.rule.minutesAfter],
  ["regla_vs_propuesta_pct", (r) => r.rule.vsProposalPct],
  ["regla_capitalizacion_usd", (r) => r.rule.marketCap],
  ["regla_apagon", (r) => (r.rule.gap === null ? 0 : 1)], // 1 = a hole in the data (power cut) could have changed the rule's decision: don't count it
  ["ventana_regla_estado", (r) => r.window.lateral.status],
  ["ventana_regla_resultado_pct", (r) => r.window.lateral.returnPct],
  ["ventana_regla_motivo", (r) => r.window.lateral.reason],
  ["ventana_regla_apagon", (r) => (r.window.lateral.gap === null ? 0 : 1)],
  ["ventana_al_proponer_estado", (r) => r.window.atProposal.status],
  ["ventana_al_proponer_resultado_pct", (r) => r.window.atProposal.returnPct],
  ["ventana_al_proponer_motivo", (r) => r.window.atProposal.reason],
  ["ventana_al_proponer_apagon", (r) => (r.window.atProposal.gap === null ? 0 : 1)],
];

function csvCell(v: string | number | null): string {
  if (v === null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : "";
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(rows: DetailRow[]): string {
  const head = CSV_COLUMNS.map(([name]) => name).join(",");
  const body = [...rows].reverse().map((r) => CSV_COLUMNS.map(([, get]) => csvCell(get(r))).join(","));
  return `\uFEFF${[head, ...body].join("\n")}\n`; // BOM: Excel reads accents and non-Latin names right
}

export function registerDetail(app: Hono, deps: { db: Db; getConfig: () => Config }): void {
  const detail = createDetail(deps.db, deps.getConfig);
  const filters = (c: { req: { query: (k: string) => string | undefined } }): DetailFilters =>
    DetailFilters.parse({ kind: c.req.query("kind"), period: c.req.query("period") });

  app.get("/api/sim/detail", (c) => c.json(detail.list(filters(c))));
  app.get("/api/sim/detail.csv", (c) => {
    const f = filters(c);
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="detalle-${f.period}-${f.kind}-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(toCsv(detail.list(f).rows));
  });
}
