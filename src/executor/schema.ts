// Tables of the executor (src/executor/main.ts), the only process that will ever trade for real.
// No imports: the bot and the panel create the same tables (to relay messages and show positions)
// without pulling anything from the executor, and the executor pulls nothing from them.
// Amounts: SOL in lamports (integers); token amounts in base units as TEXT (they can exceed 2^53).

export const EXEC_SCHEMA = `
CREATE TABLE IF NOT EXISTS exec_positions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  mode                TEXT NOT NULL CHECK (mode IN ('ensayo', 'real')),
  sim_buy_id          INTEGER UNIQUE,
  token_address       TEXT NOT NULL,
  opened_at           TEXT NOT NULL,
  cost_lamports       INTEGER NOT NULL,
  token_amount        TEXT NOT NULL,
  token_left          TEXT NOT NULL,
  exit_json           TEXT NOT NULL,
  steps_done          INTEGER NOT NULL DEFAULT 0,
  status              TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  closed_at           TEXT,
  -- the window exit's last-phase sale ("peak") is stored as 'time' here (changing a CHECK means
  -- rebuilding the table); the closing fill in exec_fills keeps 'peak' as its reason.
  close_reason        TEXT CHECK (close_reason IN ('take_profit', 'stop_loss', 'time', 'no_route')),
  last_value_lamports INTEGER,
  last_checked_at     TEXT,
  peak_return_pct     REAL,
  low_return_pct      REAL,
  trail_top_pct       REAL -- window exit: best return since target_hours (added 2026-12-07)
);
CREATE INDEX IF NOT EXISTS idx_exec_positions_status ON exec_positions(status);

CREATE TABLE IF NOT EXISTS exec_fills (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id   INTEGER NOT NULL REFERENCES exec_positions(id),
  at            TEXT NOT NULL,
  side          TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  reason        TEXT,
  token_amount  TEXT NOT NULL,
  lamports      INTEGER NOT NULL,
  return_pct    REAL,
  impact_pct    REAL,
  fee_bps       INTEGER,
  router        TEXT,
  signature     TEXT
);
CREATE INDEX IF NOT EXISTS idx_exec_fills_position ON exec_fills(position_id);

CREATE TABLE IF NOT EXISTS exec_skips (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  sim_buy_id    INTEGER UNIQUE,
  token_address TEXT NOT NULL,
  reason        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exec_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL,
  html     TEXT NOT NULL,
  sent_at  TEXT
);

CREATE TABLE IF NOT EXISTS exec_state (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);
`;
