import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { loadConfig } from "../config.ts";
import { openDb } from "../db.ts";
import { installLogRedaction } from "../redact.ts";
import { createAuth } from "./auth.ts";
import { fetchCandles, TIMEFRAMES, type Timeframe } from "./candles.ts";
import { createImages } from "./images.ts";
import { FEED_FILTERS, openQueries, type FeedFilter } from "./queries.ts";
import { Address, registerDelivery2, registerDelivery3 } from "./routes.ts";
import { createDiscover, registerDelivery5 } from "./discover.ts";
import { createLearning } from "../learning/train.ts";
import { registerLearning, tokenLearning } from "./learning.ts";
import { createSettings } from "./settings.ts";
import { registerExec } from "./exec.ts";
import { registerDetail } from "./detail.ts";
import { registerDelivery4 } from "./trades.ts";

// Phase 8: the personal web panel. A separate service from the bot: if the panel breaks, the bot
// keeps running. Listens on 127.0.0.1 only; Tailscale (`tailscale serve`) is the only way in,
// so it is never reachable from the internet. Password + session cookie on top.

const WebEnvSchema = z.object({
  WEB_PASSWORD_HASH: z.string().startsWith("scrypt$", "run `npm run password` on the tower first"),
  WEB_PORT: z.coerce.number().int().min(1024).max(65535).default(8787),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
});

const COOKIE = "mc_session";
const DIST = "web/dist";

/** Midnight in Madrid as a Date (the panel's "today"), whatever the tower's clock zone. */
function madridMidnight(now = new Date()): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((p) => [p.type, Number(p.value)]),
  );
  const asUtc = Date.UTC(parts.year ?? 0, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
  const offsetMs = asUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(parts.year ?? 0, (parts.month ?? 1) - 1, parts.day ?? 1) - offsetMs);
}

/** Is the bot's systemd service running? Cached: the header asks often. */
let botActive: { at: number; value: string } = { at: 0, value: "unknown" };
function botServiceState(): Promise<string> {
  if (Date.now() - botActive.at < 15_000) return Promise.resolve(botActive.value);
  return new Promise((resolve) => {
    execFile("systemctl", ["--user", "is-active", "memecoin"], { timeout: 3000 }, (err, stdout) => {
      const value = stdout.trim() || (err !== null ? "unknown" : "inactive");
      botActive = { at: Date.now(), value };
      resolve(value);
    });
  });
}

function main(): void {
  const config = loadConfig();
  if (existsSync(".env")) process.loadEnvFile(".env");
  const envResult = WebEnvSchema.safeParse(process.env);
  if (!envResult.success) {
    // Not configured yet (no password): exit with 78 so systemd doesn't keep restarting us.
    console.error(`[web] not configured (.env):\n${z.prettifyError(envResult.error)}`);
    process.exit(78);
  }
  const env = envResult.data;
  installLogRedaction(env.TELEGRAM_BOT_TOKEN === undefined ? [] : [env.TELEGRAM_BOT_TOKEN]);

  const db = openDb(config.database.path); // writes: saved tokens + their events
  const q = openQueries(config.database.path); // reads
  const auth = createAuth(env.WEB_PASSWORD_HASH);
  const images = createImages(join(dirname(config.database.path), "images"), db, (address) => q.imageSource(address));
  // The thresholds the ticker page compares each value against (read-only here).
  // config.yaml can be edited from the panel (Ajustes): always read the current one through this.
  const settings = createSettings(config.database.path);
  const rules = (): Record<string, unknown> => {
    const c = settings.get();
    return { security: c.security, entry: c.entry, score: c.score, minScore: c.proposals.min_score };
  };

  const discover = createDiscover(db); // analyses by hand (any token)
  const learning = createLearning(db, settings.get); // stars ⭐ + the daily learner
  const app = new Hono();

  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", "data:"], // token images go through our own proxy, never straight from their hosts
        fontSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameSrc: ["https://dexscreener.com"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
      },
      referrerPolicy: "no-referrer",
      strictTransportSecurity: false, // Tailscale terminates HTTPS
    }),
  );

  // Writes only from our own pages: the browser's Origin must match the host it called.
  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET") {
      const origin = c.req.header("origin");
      const host = c.req.header("x-forwarded-host") ?? c.req.header("host");
      if (origin === undefined || host === undefined || new URL(origin).host !== host) {
        console.warn(`[web] blocked ${c.req.method} ${c.req.path}: origin ${origin ?? "none"} vs host ${host ?? "none"}`);
        return c.json({ error: "forbidden" }, 403);
      }
    }
    if (c.req.path === "/api/login") return next();
    if (!auth.isValid(getCookie(c, COOKIE))) return c.json({ error: "login" }, 401);
    return next();
  });

  app.post("/api/login", async (c) => {
    const body = z.object({ password: z.string().min(1).max(200) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "wrong" }, 400);
    const result = auth.login(body.data.password);
    if (!result.ok) return c.json({ error: result.reason, retryInMin: result.retryInMin }, result.reason === "locked" ? 429 : 401);
    setCookie(c, COOKIE, result.token, { httpOnly: true, secure: true, sameSite: "Strict", path: "/", maxAge: auth.maxAgeSeconds });
    console.log("[web] login ok");
    return c.json({ ok: true });
  });

  app.post("/api/logout", (c) => {
    auth.logout(getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  app.get("/api/session", (c) => c.json({ ok: true }));

  const FilterParam = z.enum(FEED_FILTERS as [FeedFilter, ...FeedFilter[]]).catch("all");

  app.get("/api/feed", (c) => {
    const filter = FilterParam.parse(c.req.query("filter"));
    const before = z.coerce.number().int().positive().optional().catch(undefined).parse(c.req.query("before"));
    const items = q.feed({ filter, before, limit: 50 });
    return c.json({ items, tokens: q.summaries(items) });
  });

  // Live feed: pushes new events as they are logged (Server-Sent Events, no page reload).
  app.get("/api/feed/live", (c) => {
    const filter = FilterParam.parse(c.req.query("filter"));
    return streamSSE(c, async (stream) => {
      let open = true;
      stream.onAbort(() => {
        open = false;
      });
      let last = q.lastEventId();
      await stream.writeSSE({ event: "ready", data: String(last) }); // tells the page it is live
      while (open) {
        const items = q.feed({ filter, after: last, limit: 50 });
        const newest = items[0];
        if (newest !== undefined) {
          last = newest.id;
          await stream.writeSSE({ event: "items", data: JSON.stringify({ items, tokens: q.summaries(items) }) });
        }
        await stream.sleep(2000);
      }
    });
  });

  app.get("/api/today", (c) =>
    c.json({ since: madridMidnight().toISOString(), funnel: db.funnel(madridMidnight()), minScore: settings.get().proposals.min_score }),
  );

  app.get("/api/watching", (c) => c.json({ items: q.watching() }));

  app.get("/api/rules", (c) => c.json(rules()));

  app.get("/api/status", async (c) => c.json({ ...q.status(), bot: await botServiceState() }));

  app.get("/api/search", (c) => {
    const term = z.string().trim().min(1).max(64).safeParse(c.req.query("q"));
    if (!term.success) return c.json({ results: [] });
    return c.json({ results: q.search(term.data) });
  });

  app.get("/api/token/:address", (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    const detail = q.token(address.data);
    if (detail === undefined) return c.json({ error: "unknown" }, 404);
    return c.json({ ...detail, rules: rules(), request: discover.latestRequest(address.data), ...tokenLearning(learning, address.data) });
  });

  // The token's image, downloaded and shrunk by the server (see images.ts).
  app.get("/api/token/:address/image", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    const image = await images.get(address.data);
    if (image === null) {
      c.header("Cache-Control", "private, max-age=600");
      return c.json({ error: "no image" }, 404);
    }
    c.header("Content-Type", "image/webp");
    c.header("Cache-Control", "private, max-age=604800");
    return c.body(new Uint8Array(image));
  });

  // Market cap / price: pump.fun tokens have a fixed supply, so the chart can show market cap too.
  const supplyOf = db.raw.prepare(
    `SELECT market_cap_usd / price_usd AS s FROM price_snapshots
     WHERE token_address = ? AND market_cap_usd > 0 AND price_usd > 0 ORDER BY taken_at DESC LIMIT 1`,
  );
  // The test week's saved 1-min candles (src/sim/archive.ts): GeckoTerminal drops them after ~16 h.
  const savedMinutes = db.raw.prepare(
    "SELECT t, open, high, low, close, volume_usd FROM candles_1m WHERE token_address = ? ORDER BY t",
  );

  app.get("/api/token/:address/candles", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    const tf = z.enum(Object.keys(TIMEFRAMES) as [Timeframe, ...Timeframe[]]).catch("5m").parse(c.req.query("tf"));
    const detail = q.token(address.data);
    if (detail === undefined) return c.json({ error: "unknown" }, 404);
    const pool = detail.token.pair_address;
    const s = Number(supplyOf.get(address.data)?.s);
    const supply = Number.isFinite(s) && s > 0 ? s : null;
    const snapshots = (): { source: "snapshots"; points: { at: string; price: number }[]; supply: number | null } => ({
      source: "snapshots",
      points: q.snapshots(address.data),
      supply,
    });
    if (tf === "1m") {
      const saved = savedMinutes.all(address.data).map((r) => ({
        time: Number(r.t),
        open: Number(r.open),
        high: Number(r.high),
        low: Number(r.low),
        close: Number(r.close),
        volume: Number(r.volume_usd ?? 0),
      }));
      if (saved.length > 0) return c.json({ source: "geckoterminal", tf, cached: true, archived: true, candles: saved, supply });
    }
    if (typeof pool !== "string") return c.json({ ...snapshots(), note: "no pool yet" });
    try {
      const { candles, cached } = await fetchCandles(pool, tf);
      return c.json({ source: "geckoterminal", tf, cached, archived: false, candles, supply });
    } catch (err) {
      console.error(`[web] candles failed for ${address.data}, using our snapshots:`, err);
      return c.json({ ...snapshots(), note: String(err) });
    }
  });

  // Compras, Propuestas, Guardados (saving and lists included) and Estado.
  registerDelivery2(app, { getConfig: settings.get, db, q });
  // Análisis and Ajustes (config editor + "¿Y si…?").
  registerDelivery3(app, { settings, db });
  // Manual simulator + the experimental "En paralelo" tab of Compras (neither is official).
  registerDelivery4(app, { db, getConfig: settings.get });
  registerDetail(app, { db, getConfig: settings.get }); // Compras → Detalle (test week)
  registerExec(app, { db }); // Compras → Ensayo (read-only)
  // Any token by hand: DexScreener search + "Analizar" (never official).
  registerDelivery5(app, discover);
  // Stars ⭐, affinity and suggested weights (never official until applied by hand in Ajustes).
  registerLearning(app, { db, learning });

  app.all("/api/*", (c) => c.json({ error: "not found" }, 404));

  // The built React app (npm run build:web). Unknown paths get index.html: the app routes itself.
  app.use("/assets/*", serveStatic({ root: DIST }));
  app.use("/favicon.svg", serveStatic({ root: DIST }));
  app.use("/logos/*", serveStatic({ root: DIST })); // official logos of the linked sites
  app.get("*", (c) => {
    const index = `${DIST}/index.html`;
    if (!existsSync(index)) return c.text("Frontend not built yet: run `npm run build:web` on the tower.", 503);
    c.header("Cache-Control", "no-cache");
    return c.html(readFileSync(index, "utf8"));
  });

  const server = serve({ fetch: app.fetch, port: env.WEB_PORT, hostname: "127.0.0.1" }, (info) => {
    console.log(`[web] panel on http://127.0.0.1:${info.port} (reach it through Tailscale)`);
  });

  const shutdown = (signal: string): void => {
    console.log(`[web] ${signal} received, shutting down`);
    server.close();
    q.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

try {
  main();
} catch (err) {
  console.error("[web] fatal error during startup:", err);
  process.exit(1);
}
