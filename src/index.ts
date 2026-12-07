import { loadConfig, loadEnv } from "./config.ts";
import { openDb } from "./db.ts";
import { es } from "./i18n/es.ts";
import { analyzePending } from "./analysis/narrative.ts";
import { rescoreWatching } from "./analysis/score.ts";
import { screenPending } from "./analysis/security.ts";
import { startBriefing } from "./briefing.ts";
import { health } from "./health.ts";
import { installLogRedaction } from "./redact.ts";
import { escapeHtml } from "./telegram/messages.ts";
import { startProposals } from "./proposals.ts";
import { createArchiver } from "./sim/archive.ts";
import { processEntries } from "./sim/entry.ts";
import { createManual, processManualOrders } from "./sim/manual.ts";
import { formatManualFill } from "./telegram/messages.ts";
import { createBot } from "./telegram/bot.ts";
import { startExecRelay } from "./telegram/execRelay.ts";
import { startManualAnalysis } from "./manualAnalysis.ts";
import { recheckDexPaid, startDetection } from "./watchlist.ts";

// Paper trading only: this program never holds keys or sends transactions. The executor
// (src/executor/, its own service) is the only part meant to trade; the bot just relays its messages.

async function main(): Promise<void> {
  const config = loadConfig();
  const env = loadEnv();
  installLogRedaction([env.TELEGRAM_BOT_TOKEN]); // before anything can log a Telegram error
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

  // Phase 8: immediate alerts when a source goes down / comes back.
  health.configure({
    afterFailures: config.alerts.after_failures,
    pumpportalDownMinutes: config.alerts.pumpportal_down_minutes,
    notify: (html) => bot.sendHtml(html),
    // PumpPortal's connection changes are already logged by the watchlist (every reconnect).
    log: (up, source, detail) => {
      if (source !== "pumpportal") db.logEvent(up ? "source_up" : "source_down", undefined, { source, detail });
    },
    texts: {
      down: (source, detail) => t.alertDown(t.sourceNames[source] ?? source, escapeHtml(detail)),
      up: (source, minutes) => t.alertUp(t.sourceNames[source] ?? source, minutes),
    },
  });

  // "running" stays "1" until a clean shutdown: finding it at startup means the last run ended
  // badly (crash, power cut, kill -9). systemd has restarted us: say so.
  if (db.getState("running") === "1") {
    console.warn("[main] previous run did not shut down cleanly");
    await bot.sendHtml(t.restartedAfterCrash).catch((err: unknown) => {
      console.error("[main] could not send the restart notice:", err);
    });
  }
  db.setState("running", "1");

  // Detection keeps running while paused: /pausa only stops proposals (Phase 5).
  // Funnel, cheap to expensive (improvement 10): market filter (detection) → security → narrative (LLM).
  // The score is recomputed every round because market data changes.
  const manual = createManual(db.raw); // manual simulator (panel): its limit orders fill here
  const symbolOf = db.raw.prepare("SELECT symbol FROM tokens WHERE address = ?");
  const archiver = createArchiver(db); // 1-min candles of every wait, for the test week's detailed view
  const detection = startDetection(config, db, async (candidates) => {
    if (candidates.length > 0) {
      console.log(`[main] candidates: ${candidates.map((c) => `${c.symbol} (${c.reason})`).join(", ")}`);
    }
    await screenPending(config, db);
    await recheckDexPaid(db);
    await analyzePending(config, db);
    rescoreWatching(config, db);
    await processEntries(config, db, t, (html, saveAddress) => bot.sendHtml(html, saveAddress));
    await processManualOrders(
      manual,
      (address) => db.entrySnapshots(address),
      (trade) => {
        const symbol = symbolOf.get(trade.address)?.symbol;
        db.logEvent("manual_buy", trade.address, { tradeId: trade.id, kind: "limit", sizeUsd: trade.sizeUsd, marketPrice: trade.marketPrice, entryPrice: trade.entryPrice });
        return bot.sendHtml(formatManualFill(trade, typeof symbol === "string" ? symbol : null, t));
      },
    );
    await archiver.run();
  });
  // Analyses asked for by hand from the panel (any token, never official).
  const manualAnalysis = startManualAnalysis(config, db);
  const proposals = startProposals(config, db, t, (html, saveAddress) => bot.sendHtml(html, saveAddress));
  const briefing = startBriefing(config, db, t, startedAt, (html) => bot.sendHtml(html));
  const execRelay = startExecRelay(db.raw, (html) => bot.sendHtml(html));

  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(`[main] ${signal} received, shutting down`);
    briefing.stop();
    execRelay.stop();
    proposals.stop();
    manualAnalysis.stop();
    detection.stop();
    await bot.stop();
    db.setState("running", "0");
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
