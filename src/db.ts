import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Narrative } from "./analysis/narrative.ts";
import type { ScoreResult } from "./analysis/score.ts";
import type { SecurityResult, TopHolder } from "./analysis/security.ts";
import type { EventData, EventType } from "./events.ts";
import type { EntryCheck, EntrySnapshot } from "./sim/entry.ts";
import { BIRTH_SCHEMA } from "./birth/births.ts";
import { EXEC_SCHEMA } from "./executor/schema.ts";
import { GAPS_SCHEMA } from "./sim/gaps.ts";
import { LEARNING_SCHEMA } from "./learning/stars.ts";
import { ANALYSIS_REQUESTS_SCHEMA } from "./manualAnalysis.ts";
import { MANUAL_SCHEMA } from "./sim/manual.ts";
import type { WatchRow } from "./sim/metrics.ts";
import type { TokenMetadata } from "./sources/metadata.ts";

// All timestamps are UTC ISO strings. Every candidate is stored, not only the chosen ones
// (improvement 7): it is the raw material for tuning weights and later backtesting.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS tokens (
  address        TEXT PRIMARY KEY,
  symbol         TEXT,
  name           TEXT,
  pair_address   TEXT,
  dex_url        TEXT,
  migrated_at    TEXT,
  first_seen_at  TEXT NOT NULL,
  sent_at        TEXT
);

CREATE TABLE IF NOT EXISTS analyses (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  token_address  TEXT NOT NULL REFERENCES tokens(address),
  block_id       TEXT NOT NULL,
  analyzed_at    TEXT NOT NULL,
  stage_reached  TEXT NOT NULL,
  security_json  TEXT,
  market_json    TEXT,
  wallets_json   TEXT,
  narrative_json TEXT,
  score          REAL,
  decision       TEXT NOT NULL,
  reason         TEXT
);
CREATE INDEX IF NOT EXISTS idx_analyses_token ON analyses(token_address);
CREATE INDEX IF NOT EXISTS idx_analyses_block ON analyses(block_id);

CREATE TABLE IF NOT EXISTS sim_buys (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  token_address  TEXT NOT NULL REFERENCES tokens(address),
  block_id       TEXT NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('chosen', 'control')),
  bought_at      TEXT NOT NULL,
  entry_price    REAL NOT NULL,
  size_usd       REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS price_snapshots (
  token_address  TEXT NOT NULL REFERENCES tokens(address),
  taken_at       TEXT NOT NULL,
  price_usd      REAL NOT NULL,
  liquidity_usd  REAL,
  volume_h1_usd  REAL,
  PRIMARY KEY (token_address, taken_at)
);

CREATE TABLE IF NOT EXISTS market_context (
  day            TEXT PRIMARY KEY,
  sol_price_usd  REAL,
  migrations     INTEGER,
  notes_json     TEXT
);

-- Phase 5: one row per closed block that had scored candidates. candidates_json keeps the whole
-- block (chosen + peers) for the control buys of Phase 6.
CREATE TABLE IF NOT EXISTS proposals (
  block_id         TEXT PRIMARY KEY,
  token_address    TEXT REFERENCES tokens(address),
  score            REAL,
  skip_reason      TEXT,
  candidates_json  TEXT NOT NULL,
  sent_at          TEXT,
  message_id       INTEGER
);

-- Phase 6: the analyzer's main actions, for the web panel feed.
CREATE TABLE IF NOT EXISTS events (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL,
  type           TEXT NOT NULL,
  token_address  TEXT,
  data_json      TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_at ON events(at);
CREATE INDEX IF NOT EXISTS idx_events_token ON events(token_address);

-- Phase 6: tokens waiting for the entry rule (chosen + control peers of a block).
CREATE TABLE IF NOT EXISTS entry_watch (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  token_address    TEXT NOT NULL REFERENCES tokens(address),
  block_id         TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('chosen', 'control')),
  started_at       TEXT NOT NULL,
  deadline         TEXT NOT NULL,
  start_price_usd  REAL,             -- price when the wait started ("buy at proposal" baseline)
  status           TEXT NOT NULL DEFAULT 'waiting', -- waiting | bought | no_entry
  status_reason    TEXT,
  last_check_json  TEXT,             -- latest entry-rule evaluation
  holders_json     TEXT,             -- latest big-holder list (to spot recent sells)
  closed_at        TEXT,
  UNIQUE (token_address, block_id)
);

-- My personal watchlist: tokens I save by hand, never expire, grouped in lists (web panel later).
CREATE TABLE IF NOT EXISTS saved_tokens (
  token_address  TEXT NOT NULL REFERENCES tokens(address),
  list_name      TEXT NOT NULL DEFAULT 'general',
  saved_at       TEXT NOT NULL,
  note           TEXT,
  PRIMARY KEY (token_address, list_name)
);

-- Phase 8: named lists for the watchlist (a list can exist while empty). "general" always exists.
CREATE TABLE IF NOT EXISTS saved_lists (
  name           TEXT PRIMARY KEY,
  created_at     TEXT NOT NULL
);

-- Test week (2026-12-07): 1-minute candles from GeckoTerminal for every wait, from 1 h before the
-- proposal to 6 h after it (src/sim/archive.ts), so the detailed view and exit replays don't depend
-- on GeckoTerminal still having them. t = unix seconds (candle start), USD.
CREATE TABLE IF NOT EXISTS candles_1m (
  token_address  TEXT NOT NULL,
  t              INTEGER NOT NULL,
  open           REAL NOT NULL,
  high           REAL NOT NULL,
  low            REAL NOT NULL,
  close          REAL NOT NULL,
  volume_usd     REAL,
  PRIMARY KEY (token_address, t)
);

CREATE TABLE IF NOT EXISTS bot_state (
  key            TEXT PRIMARY KEY,
  value          TEXT NOT NULL
);
`;

// Columns added after Phase 1. Listed here (not in SCHEMA) so existing databases get them too.
const ADDED_COLUMNS: [table: string, column: string, definition: string][] = [
  // Phase 2: detection + watchlist
  ["tokens", "migration_signature", "TEXT"],
  ["tokens", "status", "TEXT NOT NULL DEFAULT 'watching'"], // watching | dead | expired | rejected
  ["tokens", "status_reason", "TEXT"],
  ["tokens", "last_checked_at", "TEXT"],
  ["tokens", "candidate_reason", "TEXT"], // new | traction | dex_paid (latest time it became a candidate)
  ["tokens", "candidate_at", "TEXT"],
  ["price_snapshots", "market_cap_usd", "REAL"],
  ["price_snapshots", "volume_m5_usd", "REAL"],
  ["price_snapshots", "volume_h24_usd", "REAL"],
  ["price_snapshots", "buys_m5", "INTEGER"],
  ["price_snapshots", "sells_m5", "INTEGER"],
  ["price_snapshots", "buys_h1", "INTEGER"],
  ["price_snapshots", "sells_h1", "INTEGER"],
  // Phase 4: narrative + score
  ["tokens", "metadata_uri", "TEXT"],
  ["tokens", "description", "TEXT"],
  ["tokens", "website", "TEXT"],
  ["tokens", "twitter", "TEXT"],
  ["tokens", "telegram", "TEXT"],
  ["tokens", "dex_paid_at", "TEXT"], // when the creator paid (DexScreener's payment time)
  ["tokens", "dex_paid_seen_at", "TEXT"], // when the bot noticed it
  ["analyses", "score_json", "TEXT"],
  // Phase 5: proposals
  ["tokens", "proposal_considered_at", "TEXT"], // last block this token took part in
  // Phase 6: simulated buys
  ["sim_buys", "watch_id", "INTEGER"],
  ["sim_buys", "market_price", "REAL"], // price before fee and impact
  ["sim_buys", "fee_pct", "REAL"],
  ["sim_buys", "impact_pct", "REAL"],
  ["sim_buys", "rank", "INTEGER"], // position in its block by score (1 = best)
  ["entry_watch", "rank", "INTEGER"],
  ["entry_watch", "holders_at", "TEXT"], // when holders_json was taken
  ["entry_watch", "last_big_sell_at", "TEXT"], // last time a top-10 holder was seen selling big
  ["entry_watch", "whales_exited_pp", "REAL"], // top-10 share lost since the security check (points)
  ["entry_watch", "score_json_at_start", "TEXT"], // the score parts as they were at the proposal (they get recomputed later)
  ["entry_watch", "candles_archived_at", "TEXT"], // when its 1-min candles were saved (src/sim/archive.ts)
  // Phase 8: web panel
  ["tokens", "image_url", "TEXT"], // from the metadata; '' = the metadata has no image
  ["saved_tokens", "saved_price_usd", "REAL"], // price when it was saved ("since you saved it")
];

function addMissingColumns(db: DatabaseSync): void {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (columns.some((c) => c.name === column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`[db] added column ${table}.${column}`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_tokens_status ON tokens(status, first_seen_at)");
  // Every list in use (and "general") gets its row in saved_lists.
  const now = new Date().toISOString();
  db.prepare("INSERT OR IGNORE INTO saved_lists (name, created_at) VALUES ('general', ?)").run(now);
  db.exec(`INSERT OR IGNORE INTO saved_lists (name, created_at)
           SELECT list_name, MIN(saved_at) FROM saved_tokens GROUP BY list_name`);
}

// "manual" = analysed by hand from the panel (src/manualAnalysis.ts): never part of the pipeline.
export type TokenStatus = "watching" | "dead" | "expired" | "rejected" | "manual";

export type SnapshotInput = {
  priceUsd: number;
  liquidityUsd: number;
  marketCapUsd: number | undefined;
  volumeM5: number;
  volumeH1: number;
  volumeH24: number;
  buysM5: number;
  sellsM5: number;
  buysH1: number;
  sellsH1: number;
};

export type LastSnapshot = { price_usd: number; liquidity_usd: number; volume_h1_usd: number; buys_h1: number };

export type RecentToken = {
  address: string;
  symbol: string | null;
  dex_url: string | null;
  first_seen_at: string;
  status: TokenStatus;
  status_reason: string | null;
  candidate_reason: string | null;
  security: "passed" | "rejected" | null;
  score: number | null;
  dex_paid_at: string | null;
  liquidity_usd: number | null;
  volume_h1_usd: number | null;
  market_cap_usd: number | null;
};

export type CandidateReason = "new" | "traction" | "dex_paid";

export type PendingNarrative = {
  analysis_id: number;
  address: string;
  symbol: string | null;
  name: string | null;
  metadata_uri: string | null;
};

export type ScoringRow = {
  analysis_id: number;
  address: string;
  symbol: string | null;
  name: string | null;
  first_seen_at: string;
  dex_paid_at: string | null;
  security_json: string;
  narrative_json: string;
  liquidity_usd: number | null;
  volume_h1_usd: number | null;
  buys_h1: number | null;
  sells_h1: number | null;
};

export type BlockCandidate = { address: string; symbol: string | null; score: number };

export type WaitingEntry = {
  id: number;
  token_address: string;
  block_id: string;
  kind: "chosen" | "control";
  rank: number | null;
  started_at: string;
  deadline: string;
  holders_json: string | null;
  holders_at: string | null;
  last_big_sell_at: string | null;
  symbol: string | null;
  dex_url: string | null;
  token_status: TokenStatus;
  security_json: string;
};

export type SimBuyInput = {
  watchId: number;
  address: string;
  blockId: string;
  kind: "chosen" | "control";
  rank: number | null;
  at: Date;
  marketPrice: number;
  entryPrice: number;
  sizeUsd: number;
  feePct: number;
  impactPct: number;
};

/** Everything a proposal message or /top needs about one scored token. */
export type TokenView = {
  address: string;
  symbol: string | null;
  name: string | null;
  dex_url: string | null;
  migrated_at: string | null;
  dex_paid_at: string | null;
  sent_at: string | null;
  score: number;
  score_json: string | null;
  narrative_json: string;
  security_json: string;
  liquidity_usd: number | null;
  market_cap_usd: number | null;
  volume_h1_usd: number | null;
  buys_h1: number | null;
  sells_h1: number | null;
};

// The latest security analysis of each token (one per token today; Phase 5 may add more).
// Analyses made by hand from the panel (block_id 'manual') never count for the pipeline.
const LATEST_SECURITY = `a.id = (SELECT MAX(id) FROM analyses WHERE token_address = t.address AND security_json IS NOT NULL AND block_id != 'manual')`;

export type SavedToken = {
  address: string;
  symbol: string | null;
  dex_url: string | null;
  status: TokenStatus;
  saved_at: string;
  score: number | null;
  liquidity_usd: number | null;
  market_cap_usd: number | null;
};

export type BuyRow = {
  token_address: string;
  symbol: string | null;
  dex_url: string | null;
  kind: "chosen" | "control";
  rank: number | null;
  bought_at: string;
  entry_price: number;
  size_usd: number;
};

export type Funnel = {
  migrations: number;
  drained: number;
  candidates: number;
  passed: number;
  rejected: number;
  proposals: number;
  skippedBlocks: number;
  buysChosen: number;
  buysOthers: number;
  noEntry: number;
  waiting: number;
};

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL lets the future web panel read while the bot writes (improvement 13).
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  db.exec(MANUAL_SCHEMA);
  db.exec(ANALYSIS_REQUESTS_SCHEMA);
  db.exec(LEARNING_SCHEMA);
  db.exec(EXEC_SCHEMA); // the executor writes these; the bot relays exec_events, the panel reads positions
  db.exec(GAPS_SCHEMA); // holes in the snapshots and the results they changed (scripts/gap-effects.ts writes, the panel reads)
  db.exec(BIRTH_SCHEMA); // data only: token creations + birth rows (src/birth/, scripts/birth-curves.ts), read by the lab
  addMissingColumns(db);

  const insertMigration = db.prepare(
    `INSERT OR IGNORE INTO tokens (address, migrated_at, first_seen_at, migration_signature, status)
     VALUES (?, ?, ?, ?, 'watching')`,
  );
  const manualMigrated = db.prepare(
    `UPDATE tokens SET status = 'watching', status_reason = NULL, migrated_at = ?, first_seen_at = ?, migration_signature = ?
     WHERE address = ? AND status = 'manual'`,
  );
  const expire = db.prepare(
    `UPDATE tokens SET status = 'expired', status_reason = 'window' WHERE status = 'watching' AND first_seen_at < ?`,
  );
  const due = db.prepare(
    `SELECT address, migrated_at, candidate_reason FROM tokens
     WHERE status = 'watching' AND migrated_at <= ? ORDER BY migrated_at`,
  );
  const lastSnapshot = db.prepare(
    `SELECT price_usd, liquidity_usd, volume_h1_usd, buys_h1 FROM price_snapshots
     WHERE token_address = ? AND taken_at >= (SELECT first_seen_at FROM tokens WHERE address = token_address)
     ORDER BY taken_at DESC LIMIT 1`,
  );
  const insertSnapshot = db.prepare(
    `INSERT OR REPLACE INTO price_snapshots
       (token_address, taken_at, price_usd, liquidity_usd, market_cap_usd, volume_m5_usd, volume_h1_usd,
        volume_h24_usd, buys_m5, sells_m5, buys_h1, sells_h1)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateMeta = db.prepare(
    `UPDATE tokens SET symbol = ?, name = ?, pair_address = ?, dex_url = ?, last_checked_at = ? WHERE address = ?`,
  );
  const setStatus = db.prepare("UPDATE tokens SET status = ?, status_reason = ? WHERE address = ?");
  const markCandidate = db.prepare("UPDATE tokens SET candidate_reason = ?, candidate_at = ? WHERE address = ?");
  const pendingSecurity = db.prepare(
    `SELECT t.address, t.symbol FROM tokens t
     WHERE t.status = 'watching' AND t.candidate_reason IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM analyses a WHERE a.token_address = t.address AND a.security_json IS NOT NULL)
     ORDER BY t.candidate_at`,
  );
  const insertSecurity = db.prepare(
    `INSERT INTO analyses (token_address, block_id, analyzed_at, stage_reached, security_json, decision, reason)
     VALUES (?, ?, ?, 'security', ?, ?, ?)`,
  );
  const recent = db.prepare(
    `SELECT t.address, t.symbol, t.dex_url, t.first_seen_at, t.status, t.status_reason, t.candidate_reason,
            a.decision AS security, a.score, t.dex_paid_at,
            s.liquidity_usd, s.volume_h1_usd, s.market_cap_usd
     FROM tokens t
     LEFT JOIN analyses a ON ${LATEST_SECURITY}
     LEFT JOIN price_snapshots s ON s.token_address = t.address
       AND s.taken_at = (SELECT MAX(taken_at) FROM price_snapshots WHERE token_address = t.address)
     WHERE (t.status = 'watching' OR ? = 0) AND t.status != 'manual'
     ORDER BY t.first_seen_at DESC LIMIT ?`,
  );

  const setMetadataUri = db.prepare("UPDATE tokens SET metadata_uri = ? WHERE address = ?");
  const saveMetadata = db.prepare(
    "UPDATE tokens SET metadata_uri = ?, description = ?, website = ?, twitter = ?, telegram = ?, image_url = ? WHERE address = ?",
  );
  const setImageUrl = db.prepare("UPDATE tokens SET image_url = ? WHERE address = ?");
  const setDexPaid = db.prepare(
    "UPDATE tokens SET dex_paid_at = ?, dex_paid_seen_at = ? WHERE address = ? AND dex_paid_at IS NULL",
  );
  const unpaidPassed = db.prepare(
    `SELECT t.address, t.symbol FROM tokens t JOIN analyses a ON ${LATEST_SECURITY}
     WHERE t.status = 'watching' AND t.dex_paid_at IS NULL AND a.decision = 'passed'`,
  );
  const pendingNarrative = db.prepare(
    `SELECT a.id AS analysis_id, t.address, t.symbol, t.name, t.metadata_uri FROM tokens t JOIN analyses a ON ${LATEST_SECURITY}
     WHERE t.status = 'watching' AND a.decision = 'passed' AND a.narrative_json IS NULL
     ORDER BY a.analyzed_at`,
  );
  const saveNarrative = db.prepare(
    "UPDATE analyses SET narrative_json = ?, stage_reached = 'narrative' WHERE id = ?",
  );
  const scoringRows = db.prepare(
    `SELECT a.id AS analysis_id, t.address, t.symbol, t.name, t.first_seen_at, t.dex_paid_at,
            a.security_json, a.narrative_json, s.liquidity_usd, s.volume_h1_usd, s.buys_h1, s.sells_h1
     FROM tokens t
     JOIN analyses a ON ${LATEST_SECURITY}
     LEFT JOIN price_snapshots s ON s.token_address = t.address
       AND s.taken_at = (SELECT MAX(taken_at) FROM price_snapshots WHERE token_address = t.address)
     WHERE t.status = 'watching' AND a.narrative_json IS NOT NULL`,
  );
  const saveScore = db.prepare("UPDATE analyses SET score = ?, score_json = ? WHERE id = ?");
  // Improvement 6 (copy detector): same ticker or name seen earlier in the last 7 days.
  const copyOf = db.prepare(
    `SELECT COUNT(*) AS n FROM tokens
     WHERE address != ? AND first_seen_at < ? AND first_seen_at >= ? AND status != 'manual'
       AND (lower(symbol) = lower(?) OR lower(name) = lower(?))`,
  );

  // A token takes part in a block when it became a candidate (new, traction, DEX paid) after the
  // last block it was in, and it already has a score.
  const eligibleForBlock = db.prepare(
    `SELECT t.address, t.symbol, a.score FROM tokens t JOIN analyses a ON ${LATEST_SECURITY}
     WHERE t.status = 'watching' AND t.sent_at IS NULL AND a.decision = 'passed' AND a.score IS NOT NULL
       AND t.candidate_at IS NOT NULL
       AND (t.proposal_considered_at IS NULL OR t.candidate_at > t.proposal_considered_at)
     ORDER BY a.score DESC`,
  );
  const markConsidered = db.prepare("UPDATE tokens SET proposal_considered_at = ? WHERE address = ?");
  const saveProposal = db.prepare(
    `INSERT OR REPLACE INTO proposals (block_id, token_address, score, skip_reason, candidates_json)
     VALUES (?, ?, ?, ?, ?)`,
  );
  const markTokenSent = db.prepare("UPDATE tokens SET sent_at = ? WHERE address = ?");
  const markProposalSent = db.prepare("UPDATE proposals SET sent_at = ?, message_id = ? WHERE block_id = ?");
  const VIEW = `SELECT t.address, t.symbol, t.name, t.dex_url, t.migrated_at, t.dex_paid_at, t.sent_at,
            a.score, a.score_json, a.narrative_json, a.security_json,
            s.liquidity_usd, s.market_cap_usd, s.volume_h1_usd, s.buys_h1, s.sells_h1
     FROM tokens t
     JOIN analyses a ON ${LATEST_SECURITY}
     LEFT JOIN price_snapshots s ON s.token_address = t.address
       AND s.taken_at = (SELECT MAX(taken_at) FROM price_snapshots WHERE token_address = t.address)
     WHERE a.score IS NOT NULL AND a.narrative_json IS NOT NULL`;
  const tokenView = db.prepare(`${VIEW} AND t.address = ?`);
  const topScored = db.prepare(`${VIEW} AND t.status = 'watching' ORDER BY a.score DESC LIMIT ?`);

  const insertEvent = db.prepare("INSERT INTO events (at, type, token_address, data_json) VALUES (?, ?, ?, ?)");
  const openWatch = db.prepare(
    `INSERT OR IGNORE INTO entry_watch (token_address, block_id, kind, rank, started_at, deadline, start_price_usd, score_json_at_start)
     VALUES (?, ?, ?, ?, ?, ?, ?,
       (SELECT score_json FROM analyses WHERE token_address = ? AND score_json IS NOT NULL ORDER BY id DESC LIMIT 1))`,
  );
  const hasActiveWatch = db.prepare(
    "SELECT 1 FROM entry_watch WHERE token_address = ? AND status IN ('waiting', 'bought') LIMIT 1",
  );
  const waitingEntries = db.prepare(
    `SELECT w.id, w.token_address, w.block_id, w.kind, w.rank, w.started_at, w.deadline,
            w.holders_json, w.holders_at, w.last_big_sell_at,
            t.symbol, t.dex_url, t.status AS token_status, a.security_json
     FROM entry_watch w
     JOIN tokens t ON t.address = w.token_address
     JOIN analyses a ON ${LATEST_SECURITY}
     WHERE w.status = 'waiting'
     ORDER BY w.kind = 'chosen' DESC, w.started_at`,
  );
  const entrySnapshots = db.prepare(
    `SELECT taken_at, price_usd, liquidity_usd, buys_m5, sells_m5 FROM price_snapshots
     WHERE token_address = ? ORDER BY taken_at`,
  );
  const saveEntryCheck = db.prepare("UPDATE entry_watch SET last_check_json = ? WHERE id = ?");
  const saveEntryHolders = db.prepare(
    "UPDATE entry_watch SET holders_json = ?, holders_at = ?, last_big_sell_at = ?, whales_exited_pp = ? WHERE id = ?",
  );
  const closeEntry = db.prepare("UPDATE entry_watch SET status = ?, status_reason = ?, closed_at = ? WHERE id = ?");
  const insertSimBuy = db.prepare(
    `INSERT INTO sim_buys (token_address, block_id, kind, rank, bought_at, entry_price, size_usd, watch_id, market_price, fee_pct, impact_pct)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Tokens out of the watchlist that still need prices: waiting for entry, a wait started recently
  // (the parallel ways to buy and their exits are measured on every wait), bought recently, or with
  // a manual order or position still open (the manual simulator).
  const tracked = db.prepare(
    `SELECT t.address, t.migrated_at FROM tokens t
     WHERE t.status != 'watching'
       AND (t.last_checked_at IS NULL OR t.last_checked_at <= ?)
       AND (EXISTS (SELECT 1 FROM entry_watch w WHERE w.token_address = t.address AND (w.status = 'waiting' OR w.started_at >= ?))
         OR EXISTS (SELECT 1 FROM sim_buys b WHERE b.token_address = t.address AND b.bought_at >= ?)
         OR EXISTS (SELECT 1 FROM manual_trades m WHERE m.token_address = t.address AND m.status IN ('pending', 'open')))`,
  );

  const tokenExists = db.prepare("SELECT 1 FROM tokens WHERE address = ?");
  // Without a given price, the latest snapshot's (Telegram saves come from fresh proposals).
  const saveToken = db.prepare(
    `INSERT OR IGNORE INTO saved_tokens (token_address, list_name, saved_at, saved_price_usd)
     VALUES (?, ?, ?, COALESCE(?, (SELECT price_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at DESC LIMIT 1)))`,
  );
  const ensureList = db.prepare("INSERT OR IGNORE INTO saved_lists (name, created_at) VALUES (?, ?)");
  const unsaveToken = db.prepare("DELETE FROM saved_tokens WHERE token_address = ? AND list_name = ?");
  const savedTokens = db.prepare(
    `SELECT t.address, t.symbol, t.dex_url, t.status, st.saved_at, a.score, s.liquidity_usd, s.market_cap_usd
     FROM saved_tokens st
     JOIN tokens t ON t.address = st.token_address
     LEFT JOIN analyses a ON ${LATEST_SECURITY}
     LEFT JOIN price_snapshots s ON s.token_address = t.address
       AND s.taken_at = (SELECT MAX(taken_at) FROM price_snapshots WHERE token_address = t.address)
     WHERE st.list_name = ?
     ORDER BY st.saved_at DESC LIMIT ?`,
  );

  const buys = db.prepare(
    `SELECT b.token_address, t.symbol, t.dex_url, b.kind, b.rank, b.bought_at, b.entry_price, b.size_usd
     FROM sim_buys b JOIN tokens t ON t.address = b.token_address
     WHERE b.kind = 'chosen' OR ? = 1
     ORDER BY b.bought_at DESC LIMIT ?`,
  );
  const watchRows = db.prepare(
    `SELECT w.token_address, w.block_id, w.kind, w.rank, w.started_at, w.start_price_usd, w.status,
            w.whales_exited_pp, b.bought_at, b.market_price, b.entry_price, b.size_usd
     FROM entry_watch w LEFT JOIN sim_buys b ON b.watch_id = w.id`,
  );
  const pricePoints = db.prepare(
    "SELECT taken_at, price_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at",
  );
  const oldBuys = db.prepare("SELECT DISTINCT token_address AS address FROM sim_buys WHERE bought_at < ?");
  const saveMarket = db.prepare(
    `INSERT INTO market_context (day, sol_price_usd, migrations, notes_json) VALUES (?, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET sol_price_usd = excluded.sol_price_usd, migrations = excluded.migrations,
       notes_json = excluded.notes_json`,
  );
  const eventCounts = db.prepare("SELECT type, COUNT(*) AS n FROM events WHERE at >= ? GROUP BY type");

  const getState = db.prepare("SELECT value FROM bot_state WHERE key = ?");
  const setState = db.prepare(
    "INSERT INTO bot_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  return {
    raw: db,
    getState(key: string): string | undefined {
      return (getState.get(key) as { value: string } | undefined)?.value;
    },
    setState(key: string, value: string): void {
      setState.run(key, value);
    },
    isPaused(): boolean {
      const row = getState.get("paused") as { value: string } | undefined;
      return row?.value === "1";
    },
    setPaused(paused: boolean): void {
      setState.run("paused", paused ? "1" : "0");
    },
    counts(): { tokens: number; watching: number; last24h: number; analyses: number; simBuys: number } {
      const count = (sql: string, ...params: string[]): number =>
        (db.prepare(sql).get(...params) as { n: number }).n;
      const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
      return {
        tokens: count("SELECT COUNT(*) AS n FROM tokens"),
        watching: count("SELECT COUNT(*) AS n FROM tokens WHERE status = 'watching'"),
        last24h: count("SELECT COUNT(*) AS n FROM tokens WHERE first_seen_at >= ? AND status != 'manual'", dayAgo),
        analyses: count("SELECT COUNT(*) AS n FROM analyses"),
        simBuys: count("SELECT COUNT(*) AS n FROM sim_buys"),
      };
    },
    /**
     * Returns false if the token was already stored (no duplicates). A token I had analysed by hand
     * before it migrated joins the pipeline now, as a fresh migration (its manual analyses don't count).
     */
    insertMigration(address: string, signature: string, at: Date): boolean {
      const iso = at.toISOString();
      if (insertMigration.run(address, iso, iso, signature).changes > 0) return true;
      return Number(manualMigrated.run(iso, iso, signature, address).changes) > 0;
    },
    expireWatchlist(seenBefore: Date): number {
      return Number(expire.run(seenBefore.toISOString()).changes);
    },
    /** Watched tokens that migrated before `migratedBefore` (so DexScreener had time to index them). */
    dueForCheck(migratedBefore: Date): { address: string; migrated_at: string; candidate_reason: string | null }[] {
      return due.all(migratedBefore.toISOString()) as { address: string; migrated_at: string; candidate_reason: string | null }[];
    },
    lastSnapshot(address: string): LastSnapshot | undefined {
      return lastSnapshot.get(address) as LastSnapshot | undefined;
    },
    saveCheck(
      address: string,
      meta: { symbol: string; name: string; pairAddress: string; url: string },
      snapshot: SnapshotInput | undefined,
      at: Date,
    ): void {
      const iso = at.toISOString();
      updateMeta.run(meta.symbol, meta.name, meta.pairAddress, meta.url, iso, address);
      if (snapshot === undefined) return;
      const s = snapshot;
      insertSnapshot.run(
        address, iso, s.priceUsd, s.liquidityUsd, s.marketCapUsd ?? null, s.volumeM5, s.volumeH1,
        s.volumeH24, s.buysM5, s.sellsM5, s.buysH1, s.sellsH1,
      );
    },
    setStatus(address: string, status: TokenStatus, reason: string): void {
      setStatus.run(status, reason, address);
    },
    markCandidate(address: string, reason: CandidateReason, at: Date): void {
      markCandidate.run(reason, at.toISOString(), address);
    },
    /** Candidates still waiting for their (single) security check. */
    pendingSecurity(): { address: string; symbol: string | null }[] {
      return pendingSecurity.all() as { address: string; symbol: string | null }[];
    },
    saveSecurity(address: string, blockId: string, at: Date, result: SecurityResult): void {
      insertSecurity.run(
        address,
        blockId,
        at.toISOString(),
        JSON.stringify(result),
        result.passed ? "passed" : "rejected",
        result.reasons.length > 0 ? result.reasons.join(",") : null,
      );
    },
    setMetadataUri(address: string, uri: string): void {
      setMetadataUri.run(uri, address);
    },
    saveMetadata(address: string, uri: string, m: TokenMetadata): void {
      saveMetadata.run(uri, m.description ?? null, m.website ?? null, m.twitter ?? null, m.telegram ?? null, m.image ?? "", address);
    },
    /** The web panel fills this in for tokens whose metadata the bot never read ('' = no image). */
    setImageUrl(address: string, url: string): void {
      setImageUrl.run(url, address);
    },
    /** Returns true only the first time (the token wasn't marked as paid yet). */
    setDexPaid(address: string, paidAt: string | undefined, seenAt: Date): boolean {
      const seen = seenAt.toISOString();
      return Number(setDexPaid.run(paidAt ?? seen, seen, address).changes) > 0;
    },
    /** Watched tokens that passed security and haven't paid DexScreener yet. */
    unpaidPassed(): { address: string; symbol: string | null }[] {
      return unpaidPassed.all() as { address: string; symbol: string | null }[];
    },
    pendingNarrative(): PendingNarrative[] {
      return pendingNarrative.all() as PendingNarrative[];
    },
    saveNarrative(analysisId: number, narrative: Narrative): void {
      saveNarrative.run(JSON.stringify(narrative), analysisId);
    },
    scoringRows(): ScoringRow[] {
      return scoringRows.all() as ScoringRow[];
    },
    saveScore(analysisId: number, result: ScoreResult): void {
      saveScore.run(result.score, JSON.stringify(result.parts), analysisId);
    },
    isCopy(address: string, symbol: string | null, name: string | null, firstSeenAt: string): boolean {
      if (symbol === null && name === null) return false;
      const weekBefore = new Date(Date.parse(firstSeenAt) - 7 * 24 * 3600_000).toISOString();
      const row = copyOf.get(address, firstSeenAt, weekBefore, symbol ?? "", name ?? "") as { n: number };
      return row.n > 0;
    },
    eligibleForBlock(): BlockCandidate[] {
      return eligibleForBlock.all() as BlockCandidate[];
    },
    markConsidered(addresses: string[], at: Date): void {
      for (const address of addresses) markConsidered.run(at.toISOString(), address);
    },
    saveProposal(
      blockId: string,
      chosen: BlockCandidate | undefined,
      skipReason: string | undefined,
      candidates: BlockCandidate[],
    ): void {
      saveProposal.run(blockId, chosen?.address ?? null, chosen?.score ?? null, skipReason ?? null, JSON.stringify(candidates));
    },
    markSent(address: string, blockId: string, at: Date, messageId: number | undefined): void {
      markTokenSent.run(at.toISOString(), address);
      markProposalSent.run(at.toISOString(), messageId ?? null, blockId);
    },
    tokenView(address: string): TokenView | undefined {
      return tokenView.get(address) as TokenView | undefined;
    },
    topScored(limit: number): TokenView[] {
      return topScored.all(limit) as TokenView[];
    },
    logEvent(type: EventType, address: string | undefined, data: EventData = {}): void {
      insertEvent.run(new Date().toISOString(), type, address ?? null, JSON.stringify(data));
    },
    /**
     * The chosen token always gets its own watch. Other candidates are simulated only once: a token
     * already waiting or bought (from an earlier block) is not opened again, to avoid double counting.
     */
    openEntryWatch(
      address: string,
      blockId: string,
      kind: "chosen" | "control",
      rank: number,
      at: Date,
      maxWaitHours: number,
    ): boolean {
      if (kind === "control" && hasActiveWatch.get(address) !== undefined) return false;
      const price = (lastSnapshot.get(address) as LastSnapshot | undefined)?.price_usd ?? null;
      const deadline = new Date(at.getTime() + maxWaitHours * 3600_000).toISOString();
      return Number(openWatch.run(address, blockId, kind, rank, at.toISOString(), deadline, price, address).changes) > 0;
    },
    waitingEntries(): WaitingEntry[] {
      return waitingEntries.all() as WaitingEntry[];
    },
    entrySnapshots(address: string): EntrySnapshot[] {
      const rows = entrySnapshots.all(address) as {
        taken_at: string;
        price_usd: number;
        liquidity_usd: number | null;
        buys_m5: number | null;
        sells_m5: number | null;
      }[];
      return rows.map((r) => ({
        at: Date.parse(r.taken_at),
        price: r.price_usd,
        liquidity: r.liquidity_usd ?? 0,
        buysM5: r.buys_m5 ?? 0,
        sellsM5: r.sells_m5 ?? 0,
      }));
    },
    saveEntryCheck(id: number, check: EntryCheck & { holders?: Record<string, unknown> }): void {
      saveEntryCheck.run(JSON.stringify({ ...check, at: new Date().toISOString() }), id);
    },
    saveEntryHolders(
      id: number,
      holders: TopHolder[],
      at: Date,
      lastBigSellAt: string | null,
      whalesExitedPp: number,
    ): void {
      saveEntryHolders.run(JSON.stringify(holders), at.toISOString(), lastBigSellAt, whalesExitedPp, id);
    },
    closeEntry(id: number, status: "bought" | "no_entry", reason: string | null, at: Date): void {
      closeEntry.run(status, reason, at.toISOString(), id);
    },
    insertSimBuy(b: SimBuyInput): void {
      insertSimBuy.run(
        b.address, b.blockId, b.kind, b.rank, b.at.toISOString(), b.entryPrice, b.sizeUsd,
        b.watchId, b.marketPrice, b.feePct, b.impactPct,
      );
    },
    /** Out-of-watchlist tokens due for a price snapshot (waiting, wait started after `watchedAfter`, or bought after `boughtAfter`). */
    trackedForSnapshots(checkedBefore: Date, boughtAfter: Date, watchedAfter: Date): { address: string; migrated_at: string }[] {
      return tracked.all(checkedBefore.toISOString(), watchedAfter.toISOString(), boughtAfter.toISOString()) as {
        address: string;
        migrated_at: string;
      }[];
    },
    knowsToken(address: string): boolean {
      return tokenExists.get(address) !== undefined;
    },
    /** Returns false if it was already saved in that list. */
    saveToken(address: string, list = "general", priceUsd: number | null = null): boolean {
      const now = new Date().toISOString();
      ensureList.run(list, now);
      return Number(saveToken.run(address, list, now, priceUsd, address).changes) > 0;
    },
    unsaveToken(address: string, list = "general"): boolean {
      return Number(unsaveToken.run(address, list).changes) > 0;
    },
    savedTokens(limit: number, list = "general"): SavedToken[] {
      return savedTokens.all(list, limit) as SavedToken[];
    },
    /** Simulated buys, newest first; only the chosen ones unless `all`. */
    buys(limit: number, all: boolean): BuyRow[] {
      return buys.all(all ? 1 : 0, limit) as BuyRow[];
    },
    watchRows(): WatchRow[] {
      return watchRows.all() as WatchRow[];
    },
    pricePoints(address: string): { at: number; price: number }[] {
      return (pricePoints.all(address) as { taken_at: string; price_usd: number }[]).map((r) => ({
        at: Date.parse(r.taken_at),
        price: r.price_usd,
      }));
    },
    /** Tokens bought before `before` (out of the 5-min tracking): they get one price a day. */
    oldBuyTokens(before: Date): string[] {
      return (oldBuys.all(before.toISOString()) as { address: string }[]).map((r) => r.address);
    },
    saveMarketContext(day: string, solPriceUsd: number | null, migrations: number, notes: Record<string, unknown>): void {
      saveMarket.run(day, solPriceUsd, migrations, JSON.stringify(notes));
    },
    eventCounts(since: Date): Record<string, number> {
      const rows = eventCounts.all(since.toISOString()) as { type: string; n: number }[];
      return Object.fromEntries(rows.map((r) => [r.type, r.n]));
    },
    funnel(since: Date): Funnel {
      const iso = since.toISOString();
      const n = (sql: string): number => (db.prepare(sql).get(iso) as { n: number }).n;
      return {
        migrations: n("SELECT COUNT(*) AS n FROM tokens WHERE first_seen_at >= ? AND status != 'manual'"),
        drained: n("SELECT COUNT(*) AS n FROM tokens WHERE first_seen_at >= ? AND status = 'dead'"),
        candidates: n("SELECT COUNT(*) AS n FROM tokens WHERE first_seen_at >= ? AND candidate_reason IS NOT NULL"),
        passed: n("SELECT COUNT(*) AS n FROM analyses WHERE analyzed_at >= ? AND decision = 'passed' AND block_id != 'manual'"),
        rejected: n("SELECT COUNT(*) AS n FROM analyses WHERE analyzed_at >= ? AND decision = 'rejected' AND block_id != 'manual'"),
        proposals: n("SELECT COUNT(*) AS n FROM proposals WHERE sent_at >= ?"),
        skippedBlocks: n("SELECT COUNT(*) AS n FROM proposals WHERE block_id >= ? AND skip_reason IS NOT NULL"),
        buysChosen: n("SELECT COUNT(*) AS n FROM sim_buys WHERE bought_at >= ? AND kind = 'chosen'"),
        buysOthers: n("SELECT COUNT(*) AS n FROM sim_buys WHERE bought_at >= ? AND kind = 'control'"),
        noEntry: n("SELECT COUNT(*) AS n FROM entry_watch WHERE closed_at >= ? AND status = 'no_entry'"),
        waiting: (db.prepare("SELECT COUNT(*) AS n FROM entry_watch WHERE status = 'waiting'").get() as { n: number }).n,
      };
    },
    recentTokens(limit: number, onlyWatching: boolean): RecentToken[] {
      return recent.all(onlyWatching ? 1 : 0, limit) as RecentToken[];
    },
    close(): void {
      db.close();
    },
  };
}
