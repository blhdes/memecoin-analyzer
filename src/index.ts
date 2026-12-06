import { loadConfig, loadEnv } from "./config.ts";
import { openDb } from "./db.ts";
import { es } from "./i18n/es.ts";
import { analyzePending } from "./analysis/narrative.ts";
import { rescoreWatching } from "./analysis/score.ts";
import { screenPending } from "./analysis/security.ts";
import { startBriefing } from "./briefing.ts";
import { startProposals } from "./proposals.ts";
import { processEntries } from "./sim/entry.ts";
import { createBot } from "./telegram/bot.ts";
import { recheckDexPaid, startDetection } from "./watchlist.ts";

// Paper trading only: this program never holds keys or sends transactions.

async function main(): Promise<void> {
  const config = loadConfig();
  const env = loadEnv();
  const db = openDb(config.database.path);
  const t = es; // config.language: only Spanish exists for now
  const startedAt = new Date();

  const bot = createBot({
    token: env.TELEGRAM_BOT_TOKEN,
    chatId: env.TELEGRAM_CHAT_ID,
    config,
    db,
    t,
    startedAt,
  });
  await bot.start();
  if (env.TELEGRAM_CHAT_ID === undefined) {
    console.log("[main] setup mode: send any message to the bot to get your chat id");
  }

  // Detection keeps running while paused: /pausa only stops proposals (Phase 5).
  // Funnel, cheap to expensive (improvement 10): market filter (detection) → security → narrative (LLM).
  // The score is recomputed every round because market data changes.
  const detection = startDetection(config, db, async (candidates) => {
    if (candidates.length > 0) {
      console.log(`[main] candidates: ${candidates.map((c) => `${c.symbol} (${c.reason})`).join(", ")}`);
    }
    await screenPending(config, db);
    await recheckDexPaid(db);
    await analyzePending(config, db);
    rescoreWatching(config, db);
    await processEntries(config, db, t, (html, saveAddress) => bot.sendHtml(html, saveAddress));
  });
  const proposals = startProposals(config, db, t, (html, saveAddress) => bot.sendHtml(html, saveAddress));
  const briefing = startBriefing(config, db, t, startedAt, (html) => bot.sendHtml(html));

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`[main] ${signal} received, shutting down`);
    briefing.stop();
    proposals.stop();
    detection.stop();
    await bot.stop();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err: unknown) => {
  console.error("[main] fatal error during startup:", err);
  process.exit(1);
});
