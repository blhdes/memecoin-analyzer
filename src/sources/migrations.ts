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

// Token creations (data only, 2026-12-08, src/birth/): every new pump.fun token, ~0.7 a second.
// Same socket (PumpPortal allows several subscriptions on one connection). They never refresh the
// silence watchdog below, so a migration feed that dies quietly is still noticed as before.
const CreationSchema = z.object({
  txType: z.literal("create"),
  mint: z.string().min(32),
  traderPublicKey: z.string().min(32), // the creator
  initialBuy: z.number().optional(), // tokens the creator bought inside the creation transaction
  solAmount: z.number().optional(), // SOL the creator paid for them
  bondingCurveKey: z.string().min(32).optional(),
  is_mayhem_mode: z.boolean().optional(),
});

export type Creation = {
  mint: string;
  creator: string;
  initialBuyTokens: number | undefined;
  initialBuySol: number | undefined;
  bondingCurve: string | undefined;
  mayhem: boolean | undefined;
  at: Date;
};

export function connectMigrations(
  onMigration: (m: Migration) => void,
  onStatus: (up: boolean) => void = () => {},
  onCreation?: (c: Creation) => void,
) {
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
      if (onCreation !== undefined) ws?.send(JSON.stringify({ method: "subscribeNewToken" }));
      console.log("[migrations] connected to PumpPortal");
      if (wasDown) onStatus(true);
      wasDown = false;
    });

    ws.addEventListener("message", (event) => {
      let data: unknown;
      try {
        data = JSON.parse(String(event.data));
      } catch (err) {
        lastMessageAt = Date.now();
        console.error("[migrations] message is not JSON, skipped:", err);
        return;
      }
      if (onCreation !== undefined) {
        const created = CreationSchema.safeParse(data);
        if (created.success) {
          const c = created.data;
          try {
            onCreation({
              mint: c.mint,
              creator: c.traderPublicKey,
              initialBuyTokens: c.initialBuy,
              initialBuySol: c.solAmount,
              bondingCurve: c.bondingCurveKey,
              mayhem: c.is_mayhem_mode,
              at: new Date(),
            });
          } catch (err) {
            console.error("[migrations] storing a token creation failed (data only, the feed goes on):", err);
          }
          return; // creations don't count as "the migration feed is alive"
        }
      }
      lastMessageAt = Date.now();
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
