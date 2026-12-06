import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Narrative } from "./analysis/narrative.ts";
import type { ScoreResult } from "./analysis/score.ts";
import type { SecurityResult } from "./analysis/security.ts";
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
];

function addMissingColumns(db: DatabaseSync): void {
  for (const [table, column, definition] of ADDED_COLUMNS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (columns.some((c) => c.name === column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`[db] added column ${table}.${column}`);
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_tokens_status ON tokens(status, first_seen_at)");
}

export type TokenStatus = "watching" | "dead" | "expired" | "rejected";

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

export type LastSnapshot = { liquidity_usd: number; volume_h1_usd: number; buys_h1: number };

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
const LATEST_SECURITY = `a.id = (SELECT MAX(id) FROM analyses WHERE token_address = t.address AND security_json IS NOT NULL)`;

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // WAL lets the future web panel read while the bot writes (improvement 13).
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  addMissingColumns(db);

  const insertMigration = db.prepare(
    `INSERT OR IGNORE INTO tokens (address, migrated_at, first_seen_at, migration_signature, status)
     VALUES (?, ?, ?, ?, 'watching')`,
  );
  const expire = db.prepare(
    `UPDATE tokens SET status = 'expired', status_reason = 'window' WHERE status = 'watching' AND first_seen_at < ?`,
  );
  const due = db.prepare(
    `SELECT address, migrated_at FROM tokens WHERE status = 'watching' AND migrated_at <= ? ORDER BY migrated_at`,
  );
  const lastSnapshot = db.prepare(
    `SELECT liquidity_usd, volume_h1_usd, buys_h1 FROM price_snapshots
     WHERE token_address = ? ORDER BY taken_at DESC LIMIT 1`,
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
     WHERE t.status = 'watching' OR ? = 0
     ORDER BY t.first_seen_at DESC LIMIT ?`,
  );

  const setMetadataUri = db.prepare("UPDATE tokens SET metadata_uri = ? WHERE address = ?");
  const saveMetadata = db.prepare(
    "UPDATE tokens SET metadata_uri = ?, description = ?, website = ?, twitter = ?, telegram = ? WHERE address = ?",
  );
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
     WHERE address != ? AND first_seen_at < ? AND first_seen_at >= ?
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
    counts(): { tokens: number; watching: number; last24h: number; analyses: number; simBuys: number } {
      const count = (sql: string, ...params: string[]): number =>
        (db.prepare(sql).get(...params) as { n: number }).n;
      const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
      return {
        tokens: count("SELECT COUNT(*) AS n FROM tokens"),
        watching: count("SELECT COUNT(*) AS n FROM tokens WHERE status = 'watching'"),
        last24h: count("SELECT COUNT(*) AS n FROM tokens WHERE first_seen_at >= ?", dayAgo),
        analyses: count("SELECT COUNT(*) AS n FROM analyses"),
        simBuys: count("SELECT COUNT(*) AS n FROM sim_buys"),
      };
    },
    /** Returns false if the token was already stored (no duplicates). */
    insertMigration(address: string, signature: string, at: Date): boolean {
      const iso = at.toISOString();
      return insertMigration.run(address, iso, iso, signature).changes > 0;
    },
    expireWatchlist(seenBefore: Date): number {
      return Number(expire.run(seenBefore.toISOString()).changes);
    },
    /** Watched tokens that migrated before `migratedBefore` (so DexScreener had time to index them). */
    dueForCheck(migratedBefore: Date): { address: string; migrated_at: string }[] {
      return due.all(migratedBefore.toISOString()) as { address: string; migrated_at: string }[];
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
      saveMetadata.run(uri, m.description ?? null, m.website ?? null, m.twitter ?? null, m.telegram ?? null, address);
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
    recentTokens(limit: number, onlyWatching: boolean): RecentToken[] {
      return recent.all(onlyWatching ? 1 : 0, limit) as RecentToken[];
    },
    close(): void {
      db.close();
    },
  };
}
