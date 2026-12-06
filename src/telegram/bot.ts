import { Bot, InlineKeyboard } from "grammy";
import { stringify } from "yaml";
import type { Config } from "../config.ts";
import type { Db, RecentToken, SavedToken } from "../db.ts";
import type { Texts } from "../i18n/es.ts";
import { buildBriefing, formatPct } from "../briefing.ts";
import { performance } from "../sim/tracker.ts";
import { escapeHtml, formatPrice, formatTop, formatUsd } from "./messages.ts";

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

function tokenIcon(tk: RecentToken): string {
  if (tk.status === "rejected") return "⛔";
  if (tk.status === "dead") return "💀";
  if (tk.status === "expired") return "⌛";
  if (tk.liquidity_usd === null) return "⏳";
  if (tk.security === "passed") return "🛡";
  return tk.candidate_reason !== null ? "⭐" : "👀";
}

function formatToken(tk: RecentToken, t: Texts): string {
  const name = escapeHtml(tk.symbol ?? `${tk.address.slice(0, 6)}…`);
  const label = tk.dex_url !== null ? `<a href="${escapeHtml(tk.dex_url)}">${name}</a>` : name;
  const parts = [`${tokenIcon(tk)}${tk.dex_paid_at !== null ? "💰" : ""} ${label}`];
  if (tk.score !== null) parts.push(t.points(tk.score));
  if (tk.status === "rejected" && tk.status_reason !== null) {
    parts.push(tk.status_reason.split(",").map((r) => t.rejectReasons[r] ?? r).join(", "));
  }
  if (tk.liquidity_usd !== null) parts.push(`${t.liq} ${formatUsd(tk.liquidity_usd)}`);
  if (tk.volume_h1_usd !== null && tk.volume_h1_usd > 0) parts.push(`${t.vol1h} ${formatUsd(tk.volume_h1_usd)}`);
  if (tk.market_cap_usd !== null) parts.push(`${t.mcap} ${formatUsd(tk.market_cap_usd)}`);
  parts.push(t.minutesAgo(Math.floor((Date.now() - Date.parse(tk.first_seen_at)) / 60_000)));
  return parts.join(" · ");
}

const saveKeyboard = (address: string, t: Texts): InlineKeyboard =>
  new InlineKeyboard().text(t.saveButton, `save:${address}`);
const savedKeyboard = (address: string, t: Texts): InlineKeyboard =>
  new InlineKeyboard().text(t.savedButton, `unsave:${address}`);

function formatSaved(tk: SavedToken, t: Texts): string {
  const name = escapeHtml(tk.symbol ?? `${tk.address.slice(0, 6)}…`);
  const label = tk.dex_url !== null ? `<a href="${escapeHtml(tk.dex_url)}">${name}</a>` : name;
  const parts = [`⭐ ${label}`];
  if (tk.score !== null) parts.push(t.points(tk.score));
  if (tk.liquidity_usd !== null) parts.push(`${t.liq} ${formatUsd(tk.liquidity_usd)}`);
  if (tk.market_cap_usd !== null) parts.push(`${t.mcap} ${formatUsd(tk.market_cap_usd)}`);
  parts.push(t.savedAgo(Math.floor((Date.now() - Date.parse(tk.saved_at)) / 60_000)));
  return `${parts.join(" · ")}\n<code>${escapeHtml(tk.address)}</code>`;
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

  // /ultimos → watched tokens; /ultimos todos → also the drained and expired ones.
  bot.command("ultimos", async (ctx) => {
    const all = ctx.match.trim().toLowerCase() === "todos";
    const tokens = db.recentTokens(10, !all);
    const { watching, last24h } = db.counts();
    const body = tokens.length === 0 ? t.recentEmpty : tokens.map((tk) => formatToken(tk, t)).join("\n");
    await ctx.reply(`${t.recentTitle(watching, last24h)}\n\n${body}\n\n<i>${t.recentLegend}</i>`, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  // Personal watchlist (no expiry). The web panel will add named lists; Telegram uses "general".
  bot.callbackQuery(/^save:(.+)$/, async (ctx) => {
    const address = ctx.match[1] ?? "";
    if (!db.knowsToken(address)) return ctx.answerCallbackQuery({ text: t.unknownToken });
    if (db.saveToken(address)) db.logEvent("saved", address, { via: "telegram_button" });
    await ctx.editMessageReplyMarkup({ reply_markup: savedKeyboard(address, t) });
    await ctx.answerCallbackQuery({ text: t.savedToast });
  });

  bot.callbackQuery(/^unsave:(.+)$/, async (ctx) => {
    const address = ctx.match[1] ?? "";
    if (db.unsaveToken(address)) db.logEvent("unsaved", address, { via: "telegram_button" });
    await ctx.editMessageReplyMarkup({ reply_markup: saveKeyboard(address, t) });
    await ctx.answerCallbackQuery({ text: t.unsavedToast });
  });

  bot.command("guardados", async (ctx) => {
    const saved = db.savedTokens(20);
    const body = saved.length === 0 ? t.savedEmpty : saved.map((tk) => formatSaved(tk, t)).join("\n\n");
    await ctx.reply(`${t.savedTitle(saved.length)}\n\n${body}`, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command("guardar", async (ctx) => {
    const address = ctx.match.trim();
    if (address === "") return ctx.reply(t.saveUsage, { parse_mode: "HTML" });
    if (!db.knowsToken(address)) return ctx.reply(t.unknownToken);
    if (db.saveToken(address)) db.logEvent("saved", address, { via: "telegram_command" });
    await ctx.reply(t.savedToast);
  });

  bot.command("quitar", async (ctx) => {
    const address = ctx.match.trim();
    if (address === "") return ctx.reply(t.unsaveUsage, { parse_mode: "HTML" });
    if (!db.unsaveToken(address)) return ctx.reply(t.notSaved);
    db.logEvent("unsaved", address, { via: "telegram_command" });
    await ctx.reply(t.unsavedToast);
  });

  // /compras → simulated buys of chosen tokens; /compras todas → every ranked candidate too.
  bot.command("compras", async (ctx) => {
    const all = ctx.match.trim().toLowerCase() === "todas";
    const rows = db.buys(all ? 15 : 10, all);
    if (rows.length === 0) return ctx.reply(t.buysEmpty);
    const now = Date.now();
    const lines = rows.map((b) => {
      const p = performance(b.entry_price, b.size_usd, Date.parse(b.bought_at), db.pricePoints(b.token_address), now, Infinity);
      const name = `$${escapeHtml(b.symbol ?? `${b.token_address.slice(0, 6)}…`)}`;
      const label = b.dex_url !== null ? `<a href="${escapeHtml(b.dex_url)}">${name}</a>` : name;
      const ago = t.minutesAgo(Math.floor((now - Date.parse(b.bought_at)) / 60_000));
      return t.buyLine(label, all ? ` #${b.rank ?? "?"}` : "", formatPrice(b.entry_price), formatPct(p.pnlPct), formatPct(p.peakPct), ago);
    });
    await ctx.reply(`${t.buysTitle(all)}\n\n${lines.join("\n")}`, {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command("briefing", async (ctx) => {
    await ctx.reply(await buildBriefing(config, db, t, startedAt), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  bot.command("top", async (ctx) => {
    await ctx.reply(formatTop(db.topScored(5), t), {
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
  });

  bot.catch(async (err) => {
    console.error(`[telegram] error handling update ${err.ctx.update.update_id}:`, err.error);
    await err.ctx.reply(t.error).catch((replyErr: unknown) => {
      console.error("[telegram] could not send error reply:", replyErr);
    });
  });

  return {
    async start(): Promise<void> {
      // Right after a restart (or at boot, before the network is up) the first call can time out:
      // retry a few times before giving up (systemd would then restart the whole bot anyway).
      for (let attempt = 1; ; attempt++) {
        try {
          await bot.api.setMyCommands(
            Object.entries(t.commands).map(([command, description]) => ({ command, description })),
          );
          break;
        } catch (err) {
          if (attempt >= 5) throw err;
          console.warn(`[telegram] can't reach Telegram yet (attempt ${attempt}/5), retrying in 3 s:`, String(err));
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
      // bot.start() resolves only when the bot stops, so don't await it here.
      void bot.start({
        drop_pending_updates: true,
        onStart: (info) => console.log(`[telegram] polling as @${info.username}`),
      });
      if (chatId !== undefined) await bot.api.sendMessage(chatId, t.started);
    },
    /** Sends an HTML message to the owner's chat (with a save button if `saveAddress`); returns its id. */
    async sendHtml(html: string, saveAddress?: string): Promise<number | undefined> {
      if (chatId === undefined) {
        console.warn("[telegram] no chat id yet, message not sent");
        return undefined;
      }
      const message = await bot.api.sendMessage(chatId, html, {
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(saveAddress === undefined ? {} : { reply_markup: saveKeyboard(saveAddress, t) }),
      });
      return message.message_id;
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
