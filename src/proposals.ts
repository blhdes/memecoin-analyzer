import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Texts } from "./i18n/es.ts";
import { formatProposal } from "./telegram/messages.ts";

// Phase 5: proposals. Every `interval_minutes` a block closes (at :00 and :30 by default). Among
// the tokens that became candidates since they were last considered, the best score is sent to
// Telegram if it reaches `min_score`. The others are saved as its "block peers" (Phase 6 uses
// them for the control buys). A token that was sent is never sent again.

const DELAY_MS = 30_000; // close the block 30 s after the boundary

export type SendHtml = (html: string) => Promise<number | undefined>;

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
    if (skip !== undefined) {
      db.saveProposal(block.start, undefined, skip, candidates);
      console.log(`[proposals] block ${block.start}: nothing sent (${skip}, best ${best.symbol} ${best.score})`);
      return;
    }

    const view = db.tokenView(best.address);
    if (view === undefined) throw new Error(`token ${best.address} vanished before its proposal`);
    db.saveProposal(block.start, best, undefined, candidates);
    const messageId = await send(formatProposal(view, block, config.timezone, t));
    db.markSent(best.address, block.start, now, messageId);
    console.log(`[proposals] block ${block.start}: sent ${best.symbol} (${best.score}) of ${candidates.length}`);
  }

  function schedule(): void {
    const wait = intervalMs - (Date.now() % intervalMs) + DELAY_MS;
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
