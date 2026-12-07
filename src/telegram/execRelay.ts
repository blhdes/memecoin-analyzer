import type { DatabaseSync } from "node:sqlite";

// Relays the executor's messages (exec_events, written by src/executor/main.ts) to Telegram, so the
// executor never needs the bot token. A message Telegram keeps refusing is dropped after 3 tries
// (logged), so it can't block the ones behind it.

const EVERY_MS = 10_000;
const MAX_TRIES = 3;

export function startExecRelay(db: DatabaseSync, send: (html: string) => Promise<unknown>) {
  const pending = db.prepare("SELECT id, html FROM exec_events WHERE sent_at IS NULL ORDER BY id LIMIT 10");
  const markSent = db.prepare("UPDATE exec_events SET sent_at = ? WHERE id = ?");
  const tries = new Map<number, number>();
  let busy = false;

  const relay = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      for (const row of pending.all()) {
        const id = Number(row.id);
        try {
          await send(String(row.html));
          markSent.run(new Date().toISOString(), id);
          tries.delete(id);
        } catch (err) {
          const n = (tries.get(id) ?? 0) + 1;
          tries.set(id, n);
          console.error(`[exec-relay] executor message ${id} not sent (try ${n}/${MAX_TRIES}):`, err);
          if (n >= MAX_TRIES) {
            markSent.run(`failed ${new Date().toISOString()}`, id);
            tries.delete(id);
          }
          break; // keep the order: try again next round
        }
      }
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => void relay(), EVERY_MS);
  return { stop: (): void => clearInterval(timer) };
}
