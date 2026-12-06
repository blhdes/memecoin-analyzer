import { z } from "zod";

// Live feed of pump.fun tokens that just "graduated" to a real pool (PumpPortal, free, no key).
// PumpPortal asks for ONE connection per client: everything goes through this socket.
const URL = "wss://pumpportal.fun/api/data";
const SILENCE_LIMIT_MS = 10 * 60_000; // ~1 migration/min, so 10 min of silence means a dead socket
const MAX_RETRY_MS = 60_000;

const MigrationSchema = z.object({
  txType: z.literal("migrate"),
  mint: z.string().min(32),
  signature: z.string().min(32),
  pool: z.string().optional(), // where it migrated to, e.g. "pump-amm"
});

export type Migration = { mint: string; signature: string; pool: string | undefined; at: Date };

export function connectMigrations(onMigration: (m: Migration) => void, onStatus: (up: boolean) => void = () => {}) {
  let ws: WebSocket | undefined;
  let stopped = false;
  let retryMs = 1000;
  let lastMessageAt = Date.now();
  let wasDown = false;

  // Some network failures leave a socket "open" but silent: close it so it reconnects.
  const watchdog = setInterval(() => {
    if (Date.now() - lastMessageAt < SILENCE_LIMIT_MS) return;
    console.warn("[migrations] no messages for 10 min, reconnecting");
    lastMessageAt = Date.now();
    ws?.close();
  }, 60_000);

  function connect(): void {
    ws = new WebSocket(URL);

    ws.addEventListener("open", () => {
      retryMs = 1000;
      lastMessageAt = Date.now();
      ws?.send(JSON.stringify({ method: "subscribeMigration" }));
      console.log("[migrations] connected to PumpPortal");
      if (wasDown) onStatus(true);
      wasDown = false;
    });

    ws.addEventListener("message", (event) => {
      lastMessageAt = Date.now();
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch (err) {
        console.error("[migrations] message is not JSON, skipped:", err);
        return;
      }
      // The first message is a subscription ack, not a migration: ignore anything else too.
      const parsed = MigrationSchema.safeParse(data);
      if (!parsed.success) return;
      const { mint, signature, pool } = parsed.data;
      onMigration({ mint, signature, pool, at: new Date() });
    });

    ws.addEventListener("error", () => {
      // The "close" event always follows and handles the reconnect.
      console.error("[migrations] websocket error");
    });

    ws.addEventListener("close", () => {
      if (stopped) return;
      console.warn(`[migrations] connection closed, retrying in ${retryMs / 1000} s`);
      if (!wasDown) onStatus(false);
      wasDown = true;
      setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    });
  }

  connect();

  return {
    stop(): void {
      stopped = true;
      clearInterval(watchdog);
      ws?.close();
    },
  };
}
