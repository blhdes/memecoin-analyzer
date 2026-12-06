import { loadConfig, loadEnv } from "./config.ts";
import { openDb } from "./db.ts";
import { es } from "./i18n/es.ts";
import { createBot } from "./telegram/bot.ts";

// Paper trading only: this program never holds keys or sends transactions.

async function main(): Promise<void> {
  const config = loadConfig();
  const env = loadEnv();
  const db = openDb(config.database.path);
  const t = es; // config.language: only Spanish exists for now

  const bot = createBot({
    token: env.TELEGRAM_BOT_TOKEN,
    chatId: env.TELEGRAM_CHAT_ID,
    config,
    db,
    t,
    startedAt: new Date(),
  });
  await bot.start();
  if (env.TELEGRAM_CHAT_ID === undefined) {
    console.log("[main] setup mode: send any message to the bot to get your chat id");
  }

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`[main] ${signal} received, shutting down`);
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
