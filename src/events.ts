// Event log: the analyzer's main actions, one row each. It feeds the personal feed of the future
// web panel ("detailed messages", an extended Telegram). Every single migration is NOT logged
// (~1,300 a day of noise); those stay in the tokens table.

export type EventType =
  | "candidate" // became a candidate: new, traction or DEX paid
  | "rejected" // failed a critical security check
  | "passed_security"
  | "described" // the LLM described its narrative
  | "dex_paid"
  | "drained" // a token that had been a candidate lost its liquidity
  | "proposal_sent"
  | "block_skipped" // a block closed without a proposal (below min score, paused)
  | "entry_waiting" // waiting for the entry rule (chosen or control)
  | "sim_buy"
  | "no_entry" // the entry rule never held within the wait window
  | "source_down"
  | "source_up"
  | "source_error"
  | "saved" // I saved it to my personal watchlist
  | "unsaved"
  | "manual_order" // manual simulator: I placed a "buy if it drops to…" order
  | "manual_buy" // manual simulator: a buy (now, or a limit order that filled)
  | "manual_sell"
  | "manual_analyzed" // I asked for an analysis by hand (panel search): not part of the pipeline
  | "starred" // ⭐ "this is what we're looking for": an example for the daily learner
  | "unstarred";

export type EventData = Record<string, unknown>;
