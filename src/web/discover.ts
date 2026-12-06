import type { Hono } from "hono";
import { z } from "zod";
import type { Db } from "../db.ts";
import type { RequestStep } from "../manualAnalysis.ts";
import { fetchMarkets, searchTokens, type FoundToken } from "../sources/dexscreener.ts";
import { Address } from "./routes.ts";

// Delivery 5 of the panel: any token, by hand. The search also asks DexScreener, "Analizar" queues
// a request and the bot runs it (src/manualAnalysis.ts) with the pipeline's own code. Nothing
// here is official: these tokens never enter blocks, proposals, buys, the funnel or the briefing.

const Query = z.string().trim().min(2).max(64);
const SEARCH_CACHE_MS = 60_000;

export type AnalysisRequest = { id: number; step: RequestStep; requestedAt: string; doneAt: string | null; error: string | null };
type Found = Omit<FoundToken, "marketCapUsd" | "createdAt"> & {
  marketCapUsd: number | null;
  createdAt: string | null;
  status: string | null; // null = the bot never saw it
};

const STEPS: readonly RequestStep[] = ["queued", "security", "narrative", "done", "failed"];

export function createDiscover(db: Db) {
  const raw = db.raw;
  const latest = raw.prepare(
    "SELECT id, step, requested_at, done_at, error FROM analysis_requests WHERE token_address = ? ORDER BY id DESC LIMIT 1",
  );
  const statusOf = raw.prepare("SELECT status FROM tokens WHERE address = ?");
  const insertToken = raw.prepare(
    `INSERT INTO tokens (address, symbol, name, pair_address, dex_url, migrated_at, first_seen_at, status, status_reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'manual', 'by_hand')`,
  );
  const insertRequest = raw.prepare("INSERT INTO analysis_requests (token_address, requested_at) VALUES (?, ?)");
  const cache = new Map<string, { at: number; results: Found[] }>();

  function latestRequest(address: string): AnalysisRequest | null {
    const r = latest.get(address);
    if (r === undefined) return null;
    const step = STEPS.find((s) => s === r.step) ?? "failed";
    return {
      id: Number(r.id),
      step,
      requestedAt: String(r.requested_at),
      doneAt: r.done_at === null ? null : String(r.done_at),
      error: r.error === null ? null : String(r.error),
    };
  }

  const statusFor = (address: string): string | null => {
    const s = statusOf.get(address)?.status;
    return s === undefined || s === null ? null : String(s);
  };

  async function search(q: string): Promise<Found[]> {
    const key = q.toLowerCase();
    const hit = cache.get(key);
    if (hit !== undefined && Date.now() - hit.at < SEARCH_CACHE_MS) return hit.results.map((r) => ({ ...r, status: statusFor(r.address) }));
    const results = (await searchTokens(q)).map((f) => ({
      ...f,
      marketCapUsd: f.marketCapUsd ?? null,
      createdAt: f.createdAt ?? null,
      status: statusFor(f.address),
    }));
    cache.set(key, { at: Date.now(), results });
    for (const [k, v] of cache) if (Date.now() - v.at > SEARCH_CACHE_MS) cache.delete(k);
    return results;
  }

  return { latestRequest, statusFor, search, insertToken, insertRequest };
}

export type Discover = ReturnType<typeof createDiscover>;

export function registerDelivery5(app: Hono, discover: Discover): void {

  app.get("/api/search/external", async (c) => {
    const q = Query.safeParse(c.req.query("q"));
    if (!q.success) return c.json({ results: [] });
    try {
      return c.json({ results: await discover.search(q.data) });
    } catch (err) {
      console.error(`[web] DexScreener search for "${q.data}" failed:`, err);
      return c.json({ error: "DexScreener no responde ahora mismo." }, 502);
    }
  });

  // A token the bot never saw: what DexScreener says about it, before analysing it.
  app.get("/api/token/:address/preview", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "Eso no es una dirección de Solana." }, 400);
    try {
      const m = (await fetchMarkets([address.data])).get(address.data);
      if (m === undefined) return c.json({ error: "DexScreener no conoce este token en Solana." }, 404);
      return c.json({
        symbol: m.symbol,
        name: m.name,
        dexId: m.dexId,
        priceUsd: m.priceUsd ?? null,
        liquidityUsd: m.liquidityUsd,
        marketCapUsd: m.marketCapUsd ?? null,
        volumeH24: m.volumeH24,
        createdAt: m.createdAt ?? null,
      });
    } catch (err) {
      console.error(`[web] preview of ${address.data} failed:`, err);
      return c.json({ error: "DexScreener no responde ahora mismo." }, 502);
    }
  });

  app.get("/api/token/:address/analyze", (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "address" }, 400);
    return c.json({ request: discover.latestRequest(address.data) });
  });

  // Queue an analysis by hand. Only for tokens the bot never saw, or that were already by hand:
  // the pipeline's own tokens keep the bot's analysis.
  app.post("/api/token/:address/analyze", async (c) => {
    const address = Address.safeParse(c.req.param("address"));
    if (!address.success) return c.json({ error: "Eso no es una dirección de Solana." }, 400);
    const status = discover.statusFor(address.data);
    if (status !== null && status !== "manual") return c.json({ error: "Este token ya lo analizó el bot por su cuenta." }, 409);
    const pending = discover.latestRequest(address.data);
    if (pending !== null && pending.step !== "done" && pending.step !== "failed") return c.json({ ok: true, request: pending });

    const now = new Date().toISOString();
    if (status === null) {
      const m = await fetchMarkets([address.data]).then(
        (markets) => markets.get(address.data) ?? null,
        (err: unknown) => {
          console.error(`[web] market check before analysing ${address.data} failed:`, err);
          return undefined;
        },
      );
      if (m === undefined) return c.json({ error: "DexScreener no responde ahora mismo." }, 502);
      if (m === null) return c.json({ error: "DexScreener no conoce este token en Solana." }, 404);
      discover.insertToken.run(address.data, m.symbol, m.name, m.pairAddress, m.url, m.createdAt ?? null, now);
    }
    discover.insertRequest.run(address.data, now);
    console.log(`[web] analysis by hand queued for ${address.data}`);
    return c.json({ ok: true, request: discover.latestRequest(address.data) });
  });
}
