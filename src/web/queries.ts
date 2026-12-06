import { DatabaseSync, type SQLInputValue } from "node:sqlite";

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

export type TokenDetail = {
  token: Row;
  analysis: { score: number | null; decision: string; reason: string | null; analyzedAt: string; security: unknown; narrative: unknown; scoreParts: unknown } | null;
  snapshot: Row | null;
  proposals: { blockId: string; chosen: boolean; score: number | null; sentAt: string | null; skipReason: string | null; candidates: unknown }[];
  watches: Row[];
  buys: Row[];
  events: FeedItem[];
  lists: string[];
};

const FEED_TYPES = {
  all: null,
  proposals: ["proposal_sent", "block_skipped"],
  rejections: ["rejected", "drained"],
  buys: ["entry_waiting", "sim_buy", "no_entry"],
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

  return {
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

    search(q: string): Row[] {
      const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      return db
        .prepare(
          `SELECT t.address, t.symbol, t.name, t.status, t.status_reason, t.migrated_at,
                  (SELECT score FROM analyses a WHERE a.token_address = t.address ORDER BY id DESC LIMIT 1) AS score
           FROM tokens t
           WHERE t.address = ? OR t.address LIKE ? ESCAPE '\\' OR t.symbol LIKE ? ESCAPE '\\' OR t.name LIKE ? ESCAPE '\\'
           ORDER BY (t.address = ?) DESC, t.sent_at IS NOT NULL DESC, t.migrated_at DESC LIMIT 20`,
        )
        .all(q, `${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`, like, like, q);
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
        token,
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
                    whales_exited_pp, last_big_sell_at FROM entry_watch WHERE token_address = ? ORDER BY id DESC`,
          )
          .all(address),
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
        lastMigrationAt: one("SELECT MAX(first_seen_at) AS v FROM tokens"),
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
