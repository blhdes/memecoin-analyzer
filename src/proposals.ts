import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Texts } from "./i18n/es.ts";
import { formatProposal } from "./telegram/messages.ts";

// Phase 5: proposals. Every `interval_minutes` a block closes (at :00 and :30 by default). Among
// the tokens that became candidates since they were last considered, the best score is sent to
// Telegram if it reaches `min_score`. The whole ranked block is saved, and every candidate gets a
// simulated entry (Phase 6). A token that was sent is never sent again.

const DELAY_MS = 30_000; // close the block 30 s after the boundary

/** Sends an HTML message; with `saveAddress` it carries a "⭐ Save" button for that token. */
export type SendHtml = (html: string, saveAddress?: string) => Promise<number | undefined>;

export function startProposals(config: Config, db: Db, t: Texts, send: SendHtml) {
  const intervalMs = config.proposals.interval_minutes * 60_000;
  let timer: NodeJS.Timeout | undefined;

  async function closeBlock(): Promise<void> {
    const end = Math.floor((Date.now() - DELAY_MS) / intervalMs) * intervalMs;
    const block = { start: new Date(end - intervalMs).toISOString(), end: new Date(end).toISOString() };
    const candidates = db.eligibleForBlock();
    if (candidates.length === 0) {
      console.log(`[proposals] block ${block.start}: no scored candidates`);
      return;
    }

    const now = new Date();
    db.markConsidered(candidates.map((c) => c.address), now);
    const best = candidates[0];
    if (best === undefined) return;
    const skip = db.isPaused() ? "paused" : best.score < config.proposals.min_score ? "below_min" : undefined;
    const chosen = skip === undefined ? best : undefined;

    // Phase 6: every candidate of the block (up to max_buys_per_block) waits for the same entry
    // rule and keeps its rank, also in blocks without a proposal. Phase 7 compares #1 vs #2–3 vs
    // the rest, and whether min_score leaves good tokens out.
    for (const [i, c] of candidates.slice(0, config.simulation.max_buys_per_block).entries()) {
      const kind = c.address === chosen?.address ? "chosen" : "control";
      if (!db.openEntryWatch(c.address, block.start, kind, i + 1, now, config.entry.max_wait_hours)) continue;
      db.logEvent("entry_waiting", c.address, { symbol: c.symbol, kind, rank: i + 1, block: block.start });
    }

    if (chosen === undefined) {
      db.saveProposal(block.start, undefined, skip, candidates);
      db.logEvent("block_skipped", undefined, { block: block.start, reason: skip, best: best.symbol, score: best.score });
      console.log(`[proposals] block ${block.start}: nothing sent (${skip}, best ${best.symbol} ${best.score})`);
      return;
    }

    const view = db.tokenView(chosen.address);
    if (view === undefined) throw new Error(`token ${chosen.address} vanished before its proposal`);
    db.saveProposal(block.start, chosen, undefined, candidates);
    const messageId = await send(formatProposal(view, block, config.timezone, t), chosen.address);
    db.markSent(chosen.address, block.start, now, messageId);
    db.logEvent("proposal_sent", chosen.address, {
      symbol: chosen.symbol,
      score: chosen.score,
      block: block.start,
      peers: candidates.length - 1,
    });
    console.log(`[proposals] block ${block.start}: sent ${chosen.symbol} (${chosen.score}) of ${candidates.length}`);
  }

  function schedule(): void {
    // Started inside the 30 s after a boundary: that block still has to be closed.
    const into = Date.now() % intervalMs;
    const wait = into < DELAY_MS ? DELAY_MS - into : intervalMs - into + DELAY_MS;
    timer = setTimeout(() => {
      closeBlock()
        .catch((err: unknown) => console.error("[proposals] closing the block failed:", err))
        .finally(schedule);
    }, wait);
  }

  schedule();
  return {
    stop(): void {
      clearTimeout(timer);
    },
  };
}
