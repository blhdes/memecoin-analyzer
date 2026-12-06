import { Bot } from "grammy";
import { stringify } from "yaml";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import type { Texts } from "../i18n/es.ts";

type BotDeps = {
  token: string;
  chatId: number | undefined;
  config: Config;
  db: Db;
  t: Texts;
  startedAt: Date;
};

function formatUptime(ms: number): string {
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days} d ${hours} h`;
  if (hours > 0) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

async function checkLlm(config: Config, t: Texts): Promise<string> {
  try {
    const res = await fetch(new URL("/api/tags", config.llm.host), { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return t.llmDown;
    const body = (await res.json()) as { models?: { name: string }[] };
    const found = body.models?.some((m) => m.name === config.llm.model) ?? false;
    return found ? t.llmOk(config.llm.model) : t.llmMissing(config.llm.model);
  } catch (err) {
    console.error("[telegram] Ollama health check failed:", err);
    return t.llmDown;
  }
}

export function createBot({ token, chatId, config, db, t, startedAt }: BotDeps) {
  const bot = new Bot(token);

  // Setup mode: no chat id yet, so only tell the sender their id and do nothing else.
  if (chatId === undefined) {
    bot.on("message", async (ctx) => {
      console.log(`[telegram] setup: message from chat id ${ctx.chat.id}`);
      await ctx.reply(t.setupChatId(ctx.chat.id), { parse_mode: "HTML" });
    });
  } else {
    // Only the owner's chat may talk to the bot. Everyone else is ignored silently.
    bot.use(async (ctx, next) => {
      if (ctx.chat?.id !== chatId) {
        console.warn(`[telegram] ignored update from chat ${ctx.chat?.id ?? "unknown"}`);
        return;
      }
      await next();
    });
  }

  bot.command("estado", async (ctx) => {
    const counts = db.counts();
    const llm = await checkLlm(config, t);
    await ctx.reply(
      t.status({
        running: !db.isPaused(),
        uptime: formatUptime(Date.now() - startedAt.getTime()),
        llm,
        ...counts,
      }),
      { parse_mode: "HTML" },
    );
  });

  bot.command("pausa", async (ctx) => {
    if (db.isPaused()) return ctx.reply(t.alreadyPaused);
    db.setPaused(true);
    await ctx.reply(t.paused);
  });

  bot.command("reanudar", async (ctx) => {
    if (!db.isPaused()) return ctx.reply(t.alreadyRunning);
    db.setPaused(false);
    await ctx.reply(t.resumed);
  });

  bot.command("config", async (ctx) => {
    await ctx.reply(`${t.configTitle}\n<pre>${stringify(config)}</pre>`, { parse_mode: "HTML" });
  });

  bot.catch(async (err) => {
    console.error(`[telegram] error handling update ${err.ctx.update.update_id}:`, err.error);
    await err.ctx.reply(t.error).catch((replyErr: unknown) => {
      console.error("[telegram] could not send error reply:", replyErr);
    });
  });

  return {
    async start(): Promise<void> {
      await bot.api.setMyCommands(
        Object.entries(t.commands).map(([command, description]) => ({ command, description })),
      );
      // bot.start() resolves only when the bot stops, so don't await it here.
      void bot.start({
        drop_pending_updates: true,
        onStart: (info) => console.log(`[telegram] polling as @${info.username}`),
      });
      if (chatId !== undefined) await bot.api.sendMessage(chatId, t.started);
    },
    async stop(): Promise<void> {
      if (chatId !== undefined) {
        await bot.api.sendMessage(chatId, t.stopping).catch((err: unknown) => {
          console.error("[telegram] could not send stop message:", err);
        });
      }
      await bot.stop();
    },
  };
}
