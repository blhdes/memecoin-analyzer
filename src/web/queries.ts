import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mayHaveImage, type ImageSource } from "./images.ts";

// Read-only queries for the web panel, on their own connection (the bot keeps writing through
// db.ts; WAL lets both work at once). Kept apart so db.ts doesn't keep growing.

type Row = Record<string, SQLInputValue>;

const parse = (json: unknown): unknown => {
  if (typeof json !== "string") return null;
  try {
    return JSON.parse(json);
  } catch (err) {
    console.error("[web] stored JSON could not be parsed:", err);
    return null;
  }
};

export type FeedItem = {
  id: number;
  at: string;
  type: string;
  address: string | null;
  symbol: string | null;
  data: unknown;
};

/** One wait for the entry rule (the latest one of a token), with what happened to the price since. */
export type WatchInfo = {
  kind: string;
  rank: number | null;
  status: string;
  startedAt: string;
  deadline: string;
  closedAt: string | null;
  startPrice: number | null;
  changePct: number | null; // last price vs the price when the wait started
  peakPct: number | null; // highest price seen by the bot since then
  peakAt: string | null;
  entryPrice: number | null; // simulated buy, if it happened
  boughtAt: string | null;
  lastCheck: unknown;
  holdersAt: string | null; // big holders are refreshed once per window, not every check
  lastBigSellAt: string | null;
};

/** What a feed card or a "watching" card shows about a token. */
export type TokenSummary = {
  address: string;
  symbol: string | null;
  name: string | null;
  status: string;
  image: boolean;
  score: number | null;
  price: number | null;
  liquidity: number | null;
  topHolderPct: number | null;
  top10Pct: number | null;
  insiders: number | null;
  holders: number | null;
  watch: WatchInfo | null;
  spark: number[] | null; // prices since the wait started, at most SPARK_POINTS
};

const SPARK_POINTS = 48;

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** Keeps the shape of a long price series with fewer points (always keeps the last one). */
export function thin(prices: number[], max: number): number[] {
  if (prices.length <= max) return prices;
  const step = (prices.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => prices[Math.round(i * step)] ?? 0);
}

export type TokenDetail = {
  token: Record<string, unknown> & { image: boolean };
  analysis: { score: number | null; decision: string; reason: string | null; analyzedAt: string; security: unknown; narrative: unknown; scoreParts: unknown } | null;
  snapshot: Row | null;
  proposals: { blockId: string; chosen: boolean; score: number | null; sentAt: string | null; skipReason: string | null; candidates: unknown }[];
  watches: (Record<string, unknown> & { lastCheck: unknown; peak_price: number | null; peak_at: string | null })[];
  buys: Row[];
  events: FeedItem[];
  lists: string[];
};

const FEED_TYPES = {
  all: null,
  proposals: ["proposal_sent", "block_skipped"],
  rejections: ["rejected", "drained"],
  buys: ["entry_waiting", "sim_buy", "no_entry", "manual_order", "manual_buy", "manual_sell"],
  sources: ["source_down", "source_up", "source_error"],
} as const;
export type FeedFilter = keyof typeof FEED_TYPES;
export const FEED_FILTERS = Object.keys(FEED_TYPES) as FeedFilter[];

export function openQueries(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec("PRAGMA busy_timeout = 5000;");

  const toFeedItem = (r: Row): FeedItem => {
    const data = parse(r.data_json);
    const fromData = data !== null && typeof data === "object" && "symbol" in data ? String(data.symbol) : null;
    return {
      id: Number(r.id),
      at: String(r.at),
      type: String(r.type),
      address: r.token_address === null ? null : String(r.token_address),
      symbol: r.symbol === null || r.symbol === undefined ? fromData : String(r.symbol),
      data,
    };
  };

  const FEED_SELECT = `SELECT e.id, e.at, e.type, e.token_address, e.data_json, t.symbol
                       FROM events e LEFT JOIN tokens t ON t.address = e.token_address`;

  const latestAnalysis = db.prepare(
    `SELECT score, decision, reason, analyzed_at, security_json, narrative_json, score_json
     FROM analyses WHERE token_address = ? ORDER BY id DESC LIMIT 1`,
  );

  const tokenRow = db.prepare("SELECT address, symbol, name, status, image_url, metadata_uri FROM tokens WHERE address = ?");
  const latestSnapshot = db.prepare(
    "SELECT taken_at, price_usd, liquidity_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at DESC LIMIT 1",
  );
  const latestWatch = db.prepare(
    `SELECT w.kind, w.rank, w.status, w.started_at, w.deadline, w.closed_at, w.start_price_usd, w.last_check_json,
            w.holders_at, w.last_big_sell_at, b.entry_price, b.bought_at
     FROM entry_watch w LEFT JOIN sim_buys b ON b.watch_id = w.id
     WHERE w.token_address = ? ORDER BY w.id DESC LIMIT 1`,
  );
  const pricesSince = db.prepare(
    "SELECT taken_at, price_usd FROM price_snapshots WHERE token_address = ? AND taken_at >= ? ORDER BY taken_at",
  );
  const imageSourceRow = db.prepare("SELECT image_url, metadata_uri FROM tokens WHERE address = ?");

  const imageSource = (r: Row): ImageSource => ({ image_url: strOrNull(r.image_url), metadata_uri: strOrNull(r.metadata_uri) });

  /** Highest snapshot price since `since`, and when. */
  const peakSince = (address: string, since: string): { price: number; at: string } | null => {
    const r = db
      .prepare("SELECT price_usd, taken_at FROM price_snapshots WHERE token_address = ? AND taken_at >= ? ORDER BY price_usd DESC LIMIT 1")
      .get(address, since);
    return r === undefined ? null : { price: Number(r.price_usd), at: String(r.taken_at) };
  };

  function summary(address: string): TokenSummary | undefined {
    const t = tokenRow.get(address);
    if (t === undefined) return undefined;
    const a = latestAnalysis.get(address);
    const security = parse(a?.security_json) as { signals?: Record<string, unknown> } | null;
    const g = security?.signals ?? {};
    const sig = (k: string): number | null => (typeof g[k] === "number" ? g[k] : null);
    const snap = latestSnapshot.get(address);
    const price = numOrNull(snap?.price_usd);

    let watch: WatchInfo | null = null;
    let spark: number[] | null = null;
    const w = latestWatch.get(address);
    if (w !== undefined) {
      const startedAt = String(w.started_at);
      const startPrice = numOrNull(w.start_price_usd);
      const peak = peakSince(address, startedAt);
      const pctVs = (p: number | null): number | null => (p === null || startPrice === null || startPrice <= 0 ? null : (p / startPrice - 1) * 100);
      watch = {
        kind: String(w.kind),
        rank: numOrNull(w.rank),
        status: String(w.status),
        startedAt,
        deadline: String(w.deadline),
        closedAt: strOrNull(w.closed_at),
        startPrice,
        changePct: pctVs(price),
        peakPct: pctVs(peak?.price ?? null),
        peakAt: peak?.at ?? null,
        entryPrice: numOrNull(w.entry_price),
        boughtAt: strOrNull(w.bought_at),
        lastCheck: parse(w.last_check_json),
        holdersAt: strOrNull(w.holders_at),
        lastBigSellAt: strOrNull(w.last_big_sell_at),
      };
      const prices = pricesSince.all(address, startedAt).map((r) => Number(r.price_usd));
      spark = prices.length >= 3 ? thin(prices, SPARK_POINTS) : null;
    }

    return {
      address,
      symbol: strOrNull(t.symbol),
      name: strOrNull(t.name),
      status: String(t.status),
      image: mayHaveImage(imageSource(t)),
      score: numOrNull(a?.score),
      price,
      liquidity: numOrNull(snap?.liquidity_usd),
      topHolderPct: sig("topHolderPct"),
      top10Pct: sig("top10Pct"),
      insiders: sig("insiders"),
      holders: sig("holders"),
      watch,
      spark,
    };
  }

  return {
    /** Card data for every token in a list of feed items. */
    summaries(items: FeedItem[]): Record<string, TokenSummary> {
      const out: Record<string, TokenSummary> = {};
      for (const item of items) {
        if (item.address === null || item.address in out) continue;
        const s = summary(item.address);
        if (s !== undefined) out[item.address] = s;
      }
      return out;
    },

    /** Tokens waiting for the entry rule, plus those bought in the last 24 hours. */
    watching(now = new Date()): TokenSummary[] {
      const since = new Date(now.getTime() - 24 * 3_600_000).toISOString();
      return db
        .prepare(
          `SELECT token_address, MAX(id) AS id FROM entry_watch
           WHERE status = 'waiting' OR (status = 'bought' AND closed_at >= ?)
           GROUP BY token_address ORDER BY MAX(started_at) DESC LIMIT 20`,
        )
        .all(since)
        .map((r) => summary(String(r.token_address)))
        .filter((s): s is TokenSummary => s !== undefined);
    },

    /** Where the token's image comes from (for the image proxy). */
    imageSource(address: string): ImageSource | undefined {
      const r = imageSourceRow.get(address);
      return r === undefined ? undefined : imageSource(r);
    },

    /** Newest first. `before` pages back; `after` returns only newer rows (live updates). */
    feed(opts: { filter: FeedFilter; before?: number; after?: number; limit: number }): FeedItem[] {
      const where: string[] = [];
      const args: SQLInputValue[] = [];
      const types = FEED_TYPES[opts.filter];
      if (types !== null) {
        where.push(`e.type IN (${types.map(() => "?").join(",")})`);
        args.push(...types);
      }
      if (opts.before !== undefined) {
        where.push("e.id < ?");
        args.push(opts.before);
      }
      if (opts.after !== undefined) {
        where.push("e.id > ?");
        args.push(opts.after);
      }
      const sql = `${FEED_SELECT} ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY e.id DESC LIMIT ?`;
      return db.prepare(sql).all(...args, opts.limit).map(toFeedItem);
    },

    lastEventId(): number {
      const r = db.prepare("SELECT MAX(id) AS id FROM events").get();
      return Number(r?.id ?? 0);
    },

    search(q: string): Record<string, unknown>[] {
      const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      return db
        .prepare(
          `SELECT t.address, t.symbol, t.name, t.status, t.status_reason, t.migrated_at, t.image_url, t.metadata_uri,
                  (SELECT score FROM analyses a WHERE a.token_address = t.address ORDER BY id DESC LIMIT 1) AS score
           FROM tokens t
           WHERE t.address = ? OR t.address LIKE ? ESCAPE '\\' OR t.symbol LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\'
           ORDER BY (t.address = ?) DESC, t.sent_at IS NOT NULL DESC, t.migrated_at DESC LIMIT 20`,
        )
        .all(q, `${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`, like, like, q)
        .map(({ image_url, metadata_uri, ...r }) => ({
          ...r,
          image: mayHaveImage({ image_url: strOrNull(image_url), metadata_uri: strOrNull(metadata_uri) }),
        }));
    },

    token(address: string): TokenDetail | undefined {
      const token = db.prepare("SELECT * FROM tokens WHERE address = ?").get(address);
      if (token === undefined) return undefined;
      const a = latestAnalysis.get(address);
      const proposals = db
        .prepare(
          `SELECT block_id, token_address, score, sent_at, skip_reason, candidates_json FROM proposals
           WHERE token_address = ? OR instr(candidates_json, ?) > 0 ORDER BY block_id DESC`,
        )
        .all(address, address)
        .map((p) => ({
          blockId: String(p.block_id),
          chosen: p.token_address === address,
          score: p.score === null ? null : Number(p.score),
          sentAt: p.sent_at === null ? null : String(p.sent_at),
          skipReason: p.skip_reason === null ? null : String(p.skip_reason),
          candidates: parse(p.candidates_json),
        }));
      return {
        token: { ...token, image: mayHaveImage(imageSource(token)) },
        analysis:
          a === undefined
            ? null
            : {
                score: a.score === null ? null : Number(a.score),
                decision: String(a.decision),
                reason: a.reason === null ? null : String(a.reason),
                analyzedAt: String(a.analyzed_at),
                security: parse(a.security_json),
                narrative: parse(a.narrative_json),
                scoreParts: parse(a.score_json),
              },
        snapshot:
          db.prepare("SELECT * FROM price_snapshots WHERE token_address = ? ORDER BY taken_at DESC LIMIT 1").get(address) ??
          null,
        proposals,
        watches: db
          .prepare(
            `SELECT id, block_id, kind, rank, started_at, deadline, start_price_usd, status, status_reason, closed_at,
                    whales_exited_pp, last_big_sell_at, holders_at, last_check_json FROM entry_watch WHERE token_address = ? ORDER BY id DESC`,
          )
          .all(address)
          .map(({ last_check_json, ...w }) => {
            const peak = peakSince(address, String(w.started_at));
            return { ...w, lastCheck: parse(last_check_json), peak_price: peak?.price ?? null, peak_at: peak?.at ?? null };
          }),
        buys: db.prepare("SELECT * FROM sim_buys WHERE token_address = ? ORDER BY id DESC").all(address),
        events: db.prepare(`${FEED_SELECT} WHERE e.token_address = ? ORDER BY e.id DESC LIMIT 100`).all(address).map(toFeedItem),
        lists: db
          .prepare("SELECT list_name FROM saved_tokens WHERE token_address = ? ORDER BY saved_at")
          .all(address)
          .map((r) => String(r.list_name)),
      };
    },

    /** Our own 5-min price snapshots: the chart's fallback when GeckoTerminal fails. */
    snapshots(address: string): { at: string; price: number }[] {
      return db
        .prepare("SELECT taken_at, price_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at")
        .all(address)
        .map((r) => ({ at: String(r.taken_at), price: Number(r.price_usd) }));
    },

    status(): { paused: boolean; lastEventAt: string | null; lastSnapshotAt: string | null; lastMigrationAt: string | null; pumpportal: string | null } {
      const one = (sql: string): string | null => {
        const v = db.prepare(sql).get()?.v;
        return v === null || v === undefined ? null : String(v);
      };
      return {
        paused: one("SELECT value AS v FROM bot_state WHERE key = 'paused'") === "1",
        lastEventAt: one("SELECT MAX(at) AS v FROM events"),
        lastSnapshotAt: one("SELECT MAX(taken_at) AS v FROM price_snapshots"),
        lastMigrationAt: one("SELECT MAX(first_seen_at) AS v FROM tokens WHERE status != 'manual'"),
        pumpportal: one(
          "SELECT type AS v FROM events WHERE type IN ('source_up','source_down') AND json_extract(data_json,'$.source') = 'pumpportal' ORDER BY id DESC LIMIT 1",
        ),
      };
    },

    close(): void {
      db.close();
    },
  };
}
