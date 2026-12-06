import type { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { createManual, openValueUsd, realized, type ManualTrade, type Market } from "../sim/manual.ts";
import { fetchMarkets } from "../sources/dexscreener.ts";
import { mayHaveImage } from "./images.ts";
import { createParallel, ParallelFilters } from "./parallel.ts";
import { Address } from "./routes.ts";

// Delivery 4 of the panel: the manual simulator (my own paper trades from the ticker page) and the
// experimental "En paralelo" tab. Neither is official: the entry rule's buys are.
// Every price comes from here (DexScreener right now), never from the browser.

const FRESH_MS = 10_000; // a buy or a sell uses a price at most this old
const LIST_MS = 60_000; // lists can show a price up to a minute old

export type Quote = { price: number; liquidity: number; at: string; live: boolean };
export type TradeView = ManualTrade & {
  symbol: string | null;
  name: string | null;
  image: boolean;
  now: Quote | null; // price used for the numbers below
  valueUsd: number | null; // what is left, as if sold now (fee + impact paid)
  realizedUsd: number; // sold so far: money back minus what that part cost
  pnlUsd: number | null; // realized + open value − cost of what is left
  pnlPct: number | null; // over the size
  toLimitPct: number | null; // pending order: how far the price still has to fall
};
export type TradeTotals = { open: number; pending: number; closed: number; investedUsd: number; valueUsd: number; pnlUsd: number; closedPnlUsd: number; winRatePct: number | null };

const SizeUsd = z.number().min(1).max(1000);
const BuyBody = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("now"), sizeUsd: SizeUsd }),
  z.object({ mode: z.literal("limit"), sizeUsd: SizeUsd, dropPct: z.number().min(1).max(90), validHours: z.union([z.literal(1), z.literal(6), z.literal(24)]) }),
]);
const SellBody = z.object({ part: z.enum(["half", "all"]) });
const Id = z.coerce.number().int().positive();

const NO_PRICE = "DexScreener no da precio para este token ahora mismo. Prueba en un momento.";

function createLive(db: DatabaseSync) {
  const cache = new Map<string, Quote>();
  const lastSnap = db.prepare("SELECT taken_at, price_usd, liquidity_usd FROM price_snapshots WHERE token_address = ? ORDER BY taken_at DESC LIMIT 1");

  /** Prices at most `maxAgeMs` old from DexScreener; without one, the bot's last snapshot (live: false). */
  async function quotes(addresses: string[], maxAgeMs: number): Promise<Map<string, Quote>> {
    const stale = [...new Set(addresses)].filter((a) => {
      const q = cache.get(a);
      return q === undefined || !q.live || Date.now() - Date.parse(q.at) > maxAgeMs;
    });
    if (stale.length > 0) {
      try {
        const markets = await fetchMarkets(stale);
        const at = new Date().toISOString();
        for (const [address, m] of markets) {
          if (m.priceUsd !== undefined) cache.set(address, { price: m.priceUsd, liquidity: m.liquidityUsd, at, live: true });
        }
      } catch (err) {
        console.error(`[web] live prices for ${stale.length} manual-trade tokens failed, using the last snapshots:`, err);
      }
    }
    const out = new Map<string, Quote>();
    for (const a of addresses) {
      const q = cache.get(a);
      if (q !== undefined && q.live && Date.now() - Date.parse(q.at) <= maxAgeMs) {
        out.set(a, q);
        continue;
      }
      const s = lastSnap.get(a);
      if (s !== undefined) out.set(a, { price: Number(s.price_usd), liquidity: Number(s.liquidity_usd ?? 0), at: String(s.taken_at), live: false });
    }
    return out;
  }

  /** A price for a buy or a sell: only from DexScreener, just now. */
  async function fresh(address: string): Promise<Market | null> {
    const q = (await quotes([address], FRESH_MS)).get(address);
    return q === undefined || !q.live ? null : { price: q.price, liquidity: q.liquidity };
  }

  return { quotes, fresh };
}

export function registerDelivery4(app: Hono, deps: { db: Db; getConfig: () => Config }): void {
  const { db, getConfig } = deps;
  const manual = createManual(db.raw);
  const live = createLive(db.raw);
  const parallel = createParallel(db, getConfig);
  const tokenInfo = db.raw.prepare("SELECT symbol, name, image_url, metadata_uri FROM tokens WHERE address = ?");

  async function views(trades: ManualTrade[], maxAgeMs: number): Promise<TradeView[]> {
    const active = trades.filter((t) => t.status === "open" || t.status === "pending").map((t) => t.address);
    const prices = await live.quotes(active, maxAgeMs);
    return trades.map((t): TradeView => {
      const info = tokenInfo.get(t.address);
      const now = prices.get(t.address) ?? null;
      const r = realized(t);
      const value = t.status === "open" && now !== null ? openValueUsd(t, now.price, now.liquidity) : t.status === "closed" ? 0 : null;
      const remainingCost = t.units === null || t.units === 0 || t.unitsLeft === null ? 0 : (t.sizeUsd * t.unitsLeft) / t.units;
      const bought = t.status === "open" || t.status === "closed";
      const pnlUsd = bought && value !== null ? r.proceedsUsd - r.costUsd + value - remainingCost : null;
      return {
        ...t,
        symbol: info?.symbol == null ? null : String(info.symbol),
        name: info?.name == null ? null : String(info.name),
        image: mayHaveImage({ image_url: info?.image_url == null ? null : String(info.image_url), metadata_uri: info?.metadata_uri == null ? null : String(info.metadata_uri) }),
        now: t.status === "open" || t.status === "pending" ? now : null,
        valueUsd: value,
        realizedUsd: r.proceedsUsd - r.costUsd,
        pnlUsd,
        pnlPct: pnlUsd === null ? null : (pnlUsd / t.sizeUsd) * 100,
        toLimitPct: t.status === "pending" && now !== null && t.limitPrice !== null ? (t.limitPrice / now.price - 1) * 100 : null,
      };
    });
  }

  function totals(v: TradeView[]): TradeTotals {
    const bought = v.filter((t) => t.status === "open" || t.status === "closed");
    const closed = v.filter((t) => t.status === "closed");
    return {
      open: v.filter((t) => t.status === "open").length,
      pending: v.filter((t) => t.status === "pending").length,
      closed: closed.length,
      investedUsd: bought.reduce((s, t) => s + t.sizeUsd, 0),
      valueUsd: v.filter((t) => t.status === "open").reduce((s, t) => s + (t.valueUsd ?? 0), 0),
      pnlUsd: bought.reduce((s, t) => s + (t.pnlUsd ?? 0), 0),
      closedPnlUsd: closed.reduce((s, t) => s + (t.pnlUsd ?? 0), 0),
      winRatePct: closed.length === 0 ? null : (closed.filter((t) => (t.pnlUsd ?? 0) > 0).length / closed.length) * 100,
    };
  }

  app.get("/api/trades", async (c) => {
    const v = await views(manual.list(), LIST_MS);
    return c.json({ trades: v, totals: totals(v) });
  });

  app.get("/api/token/:address/trades", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    const quote = (await live.quotes([address.data], FRESH_MS)).get(address.data) ?? null;
    const config = getConfig();
    return c.json({
      trades: await views(manual.list(address.data), FRESH_MS),
      quote,
      feePct: config.entry.fee_pct,
      defaultSizeUsd: config.simulation.buy_usd,
    });
  });

  app.post("/api/token/:address/trades", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success || !db.knowsToken(address.data)) return c.json({ error: "No conozco este token." }, 404);
    const body = BuyBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Importe entre 1 y 1.000 $; caída entre 1 y 90 %." }, 400);
    const market = await live.fresh(address.data);
    if (market === null) return c.json({ error: NO_PRICE }, 502);
    const feePct = getConfig().entry.fee_pct;
    const b = body.data;
    if (b.mode === "now") {
      const trade = manual.buyNow(address.data, b.sizeUsd, market, feePct);
      db.logEvent("manual_buy", address.data, { tradeId: trade.id, kind: "market", sizeUsd: b.sizeUsd, marketPrice: market.price, entryPrice: trade.entryPrice });
      console.log(`[web] manual buy ${trade.id}: ${b.sizeUsd} $ of ${address.data} at ${market.price}`);
      return c.json({ ok: true, trade });
    }
    const level = market.price * (1 - b.dropPct / 100);
    const trade = manual.placeLimit(address.data, b.sizeUsd, level, new Date(Date.now() + b.validHours * 3_600_000), feePct);
    db.logEvent("manual_order", address.data, { tradeId: trade.id, sizeUsd: b.sizeUsd, limitPrice: level, dropPct: b.dropPct, validHours: b.validHours });
    console.log(`[web] manual limit order ${trade.id}: ${b.sizeUsd} $ of ${address.data} at ${level} (−${b.dropPct} %)`);
    return c.json({ ok: true, trade });
  });

  app.post("/api/trades/:id/sell", async (c) => {
    const id = Id.safeParse(c.req.param("id"));
    const body = SellBody.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !body.success) return c.json({ error: "Datos no válidos." }, 400);
    const trade = manual.get(id.data);
    if (trade === undefined || trade.status !== "open") return c.json({ error: "Esa posición ya no está abierta." }, 409);
    const market = await live.fresh(trade.address);
    if (market === null) return c.json({ error: NO_PRICE }, 502);
    const after = manual.sell(id.data, body.data.part, market);
    if (after === null) return c.json({ error: "Esa posición ya no está abierta." }, 409);
    const sold = after.sells.at(-1);
    db.logEvent("manual_sell", trade.address, { tradeId: trade.id, part: body.data.part, marketPrice: market.price, proceedsUsd: sold?.proceedsUsd, closed: after.status === "closed" });
    console.log(`[web] manual sell ${trade.id} (${body.data.part}) at ${market.price}`);
    return c.json({ ok: true, trade: after });
  });

  app.post("/api/trades/:id/cancel", (c) => {
    const id = Id.safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Datos no válidos." }, 400);
    if (!manual.cancel(id.data)) return c.json({ error: "Esa orden ya no está pendiente." }, 409);
    return c.json({ ok: true });
  });

  app.get("/api/parallel", (c) => c.json(parallel.list(ParallelFilters.parse(c.req.query()))));
}
