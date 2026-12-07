import { z } from "zod";

// Candles for the ticker page from GeckoTerminal's free API (OHLCV by pool, USD). Tested 2026-12-06:
// returns 5-min candles for a token migrated minutes earlier. Free tier ≈ 30 calls/min, so every
// answer is cached and we stay well below that.

export const TIMEFRAMES = {
  "1m": { path: "minute", aggregate: 1, limit: 1000, ttlMs: 60_000 }, // last ~16 h (older: our saved copy, src/sim/archive.ts)
  "5m": { path: "minute", aggregate: 5, limit: 288, ttlMs: 60_000 }, // last 24 h
  "1h": { path: "hour", aggregate: 1, limit: 168, ttlMs: 5 * 60_000 }, // last 7 days
  "1d": { path: "day", aggregate: 1, limit: 180, ttlMs: 30 * 60_000 }, // last ~6 months (saved tokens)
} as const;
export type Timeframe = keyof typeof TIMEFRAMES;

export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };

const OhlcvSchema = z.object({
  data: z.object({
    attributes: z.object({
      ohlcv_list: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()])),
    }),
  }),
});

const MAX_CALLS_PER_MINUTE = 20;
const cache = new Map<string, { at: number; candles: Candle[] }>();
const calls: number[] = [];

export async function fetchCandles(pool: string, tf: Timeframe): Promise<{ candles: Candle[]; cached: boolean }> {
  const spec = TIMEFRAMES[tf];
  const key = `${pool}:${tf}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit !== undefined && now - hit.at < spec.ttlMs) return { candles: hit.candles, cached: true };

  while (calls.length > 0 && (calls[0] ?? 0) < now - 60_000) calls.shift();
  if (calls.length >= MAX_CALLS_PER_MINUTE) {
    if (hit !== undefined) return { candles: hit.candles, cached: true }; // stale beats nothing
    throw new Error("GeckoTerminal: too many requests this minute, try again shortly");
  }
  calls.push(now);

  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${pool}/ohlcv/${spec.path}?aggregate=${spec.aggregate}&limit=${spec.limit}&currency=usd`;
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`GeckoTerminal answered ${res.status} for pool ${pool}`);
  const parsed = OhlcvSchema.parse(await res.json());
  const candles = parsed.data.attributes.ohlcv_list
    .map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }))
    .sort((a, b) => a.time - b.time);
  cache.set(key, { at: now, candles });
  if (cache.size > 500) cache.delete(cache.keys().next().value ?? key); // keep memory bounded
  return { candles, cached: false };
}
