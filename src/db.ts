import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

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

CREATE TABLE IF NOT EXISTS bot_state (
  key            TEXT PRIMARY KEY,
  value          TEXT NOT NULL
);
`;

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL lets the future web panel read while the bot writes (improvement 13).
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);

  const getState = db.prepare("SELECT value FROM bot_state WHERE key = ?");
  const setState = db.prepare(
    "INSERT INTO bot_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  return {
    raw: db,
    isPaused(): boolean {
      const row = getState.get("paused") as { value: string } | undefined;
      return row?.value === "1";
    },
    setPaused(paused: boolean): void {
      setState.run("paused", paused ? "1" : "0");
    },
    counts(): { tokens: number; analyses: number; simBuys: number } {
      const count = (table: string): number =>
        (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
      return { tokens: count("tokens"), analyses: count("analyses"), simBuys: count("sim_buys") };
    },
    close(): void {
      db.close();
    },
  };
}
