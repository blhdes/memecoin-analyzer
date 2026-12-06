import { z } from "zod";

// Market data from DexScreener. Limit for this endpoint: 300 requests/min, up to 30 tokens each.
const BASE = "https://api.dexscreener.com/tokens/v1/solana/";
const BATCH_SIZE = 30;
const GAP_MS = 300; // between batches: at most ~200 requests/min, well under the limit
const RETRY_AFTER_429_MS = 10_000;

const Txns = z.object({ buys: z.number(), sells: z.number() });

const PairSchema = z.object({
  dexId: z.string(),
  url: z.string(),
  pairAddress: z.string(),
  baseToken: z.object({ address: z.string(), name: z.string(), symbol: z.string() }),
  priceUsd: z.string().optional(),
  liquidity: z.object({ usd: z.number().optional() }).optional(),
  marketCap: z.number().optional(),
  volume: z.object({ m5: z.number(), h1: z.number(), h24: z.number() }).partial().optional(),
  txns: z.object({ m5: Txns, h1: Txns }).partial().optional(),
  pairCreatedAt: z.number().optional(),
});

type Pair = z.infer<typeof PairSchema>;

export type Market = {
  symbol: string;
  name: string;
  pairAddress: string;
  dexId: string;
  url: string;
  priceUsd: number | undefined;
  liquidityUsd: number;
  marketCapUsd: number | undefined;
  volumeM5: number;
  volumeH1: number;
  volumeH24: number;
  buysM5: number;
  sellsM5: number;
  buysH1: number;
  sellsH1: number;
  createdAt: string | undefined; // earliest pool of the token: roughly when it was created or migrated
};

function toMarket(pair: Pair, createdMs: number | undefined): Market {
  const price = pair.priceUsd === undefined ? undefined : Number(pair.priceUsd);
  return {
    symbol: pair.baseToken.symbol,
    name: pair.baseToken.name,
    pairAddress: pair.pairAddress,
    dexId: pair.dexId,
    url: pair.url,
    priceUsd: price !== undefined && Number.isFinite(price) ? price : undefined,
    liquidityUsd: pair.liquidity?.usd ?? 0,
    marketCapUsd: pair.marketCap,
    volumeM5: pair.volume?.m5 ?? 0,
    volumeH1: pair.volume?.h1 ?? 0,
    volumeH24: pair.volume?.h24 ?? 0,
    buysM5: pair.txns?.m5?.buys ?? 0,
    sellsM5: pair.txns?.m5?.sells ?? 0,
    buysH1: pair.txns?.h1?.buys ?? 0,
    sellsH1: pair.txns?.h1?.sells ?? 0,
    createdAt: createdMs === undefined ? undefined : new Date(createdMs).toISOString(),
  };
}

async function fetchBatch(mints: string[], isRetry = false): Promise<unknown[]> {
  const res = await fetch(BASE + mints.join(","), { signal: AbortSignal.timeout(15_000) });
  if (res.status === 429 && !isRetry) {
    console.warn("[dexscreener] rate limited (429), waiting 10 s");
    await new Promise((r) => setTimeout(r, RETRY_AFTER_429_MS));
    return fetchBatch(mints, true);
  }
  if (!res.ok) throw new Error(`DexScreener answered ${res.status} for ${mints.length} tokens`);
  const body: unknown = await res.json();
  if (!Array.isArray(body)) throw new Error("DexScreener answer is not a list");
  return body;
}

// Returns one market per token that DexScreener knows. Tokens it doesn't know yet are absent.
// A token can have several pools: prefer PumpSwap (where migrations land), else the deepest one.
export async function fetchMarkets(mints: string[]): Promise<Map<string, Market>> {
  const best = new Map<string, Pair>();
  const created = new Map<string, number>();
  for (let i = 0; i < mints.length; i += BATCH_SIZE) {
    const batch = mints.slice(i, i + BATCH_SIZE);
    if (i > 0) await new Promise((r) => setTimeout(r, GAP_MS));
    const wanted = new Set(batch);
    for (const item of await fetchBatch(batch)) {
      const parsed = PairSchema.safeParse(item);
      if (!parsed.success) {
        console.warn("[dexscreener] skipped a pair with unexpected shape:", z.prettifyError(parsed.error));
        continue;
      }
      const pair = parsed.data;
      const mint = pair.baseToken.address;
      if (!wanted.has(mint)) continue;
      const current = best.get(mint);
      if (current === undefined || isBetter(pair, current)) best.set(mint, pair);
      const first = created.get(mint);
      if (pair.pairCreatedAt !== undefined && (first === undefined || pair.pairCreatedAt < first)) created.set(mint, pair.pairCreatedAt);
    }
  }
  return new Map([...best].map(([mint, pair]) => [mint, toMarket(pair, created.get(mint))]));
}

// Search by ticker, name or address (panel: tokens the bot never saw). A ticker is not unique:
// dozens of tokens can share one, so this returns one row per token, deepest pool first, and the
// user picks (most traded first). DexScreener returns at most 30 pools per search, across every chain.
const SEARCH_URL = "https://api.dexscreener.com/latest/dex/search?q=";
const SearchSchema = z.object({ pairs: z.array(z.unknown()).nullish() });
const SearchPairSchema = PairSchema.extend({ chainId: z.string() });

export type FoundToken = {
  address: string;
  symbol: string;
  name: string;
  dexId: string;
  liquidityUsd: number;
  marketCapUsd: number | undefined;
  volumeH24: number;
  createdAt: string | undefined;
};

export async function searchTokens(query: string): Promise<FoundToken[]> {
  const q = query.trim();
  const res = await fetch(SEARCH_URL + encodeURIComponent(q), { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`DexScreener search answered ${res.status} for "${q}"`);
  const body = SearchSchema.parse(await res.json());
  const needle = q.toLowerCase();
  const found = new Map<string, { pair: Pair; created: number | undefined }>();
  for (const item of body.pairs ?? []) {
    const parsed = SearchPairSchema.safeParse(item);
    if (!parsed.success || parsed.data.chainId !== "solana") continue;
    const pair = parsed.data;
    const b = pair.baseToken;
    // Only pools where the token itself matches, not its quote side (every X/SOL pool for "sol").
    if (b.address !== q && !b.symbol.toLowerCase().includes(needle) && !b.name.toLowerCase().includes(needle)) continue;
    const current = found.get(b.address);
    const created =
      pair.pairCreatedAt === undefined ? current?.created : Math.min(pair.pairCreatedAt, current?.created ?? Infinity);
    const deeper = current === undefined || (pair.liquidity?.usd ?? 0) > (current.pair.liquidity?.usd ?? 0);
    found.set(b.address, { pair: deeper ? pair : (current?.pair ?? pair), created });
  }
  return [...found.values()]
    .map(({ pair, created }): FoundToken => ({
      address: pair.baseToken.address,
      symbol: pair.baseToken.symbol,
      name: pair.baseToken.name,
      dexId: pair.dexId,
      liquidityUsd: pair.liquidity?.usd ?? 0,
      marketCapUsd: pair.marketCap,
      volumeH24: pair.volume?.h24 ?? 0,
      createdAt: created === undefined ? undefined : new Date(created).toISOString(),
    }))
    // Real trading first: fake tokens can show huge liquidity and market cap, but rarely volume.
    .sort((a, b) => b.volumeH24 - a.volumeH24 || b.liquidityUsd - a.liquidityUsd)
    .slice(0, 12);
}

function isBetter(a: Pair, b: Pair): boolean {
  const aSwap = a.dexId === "pumpswap";
  const bSwap = b.dexId === "pumpswap";
  if (aSwap !== bSwap) return aSwap;
  return (a.liquidity?.usd ?? 0) > (b.liquidity?.usd ?? 0);
}

// "DEX paid": the creator paid DexScreener for a token profile (logo, links, description).
// It costs money, so it shows some commitment, but fresh migrations rarely have it yet.
const ORDERS_URL = "https://api.dexscreener.com/orders/v1/solana/";

const OrdersSchema = z.object({
  orders: z.array(
    z.object({ type: z.string(), status: z.string(), paymentTimestamp: z.number().optional() }),
  ),
});

export type DexPaid = { paid: boolean; paidAt: string | undefined };

export async function fetchDexPaid(mint: string): Promise<DexPaid> {
  const res = await fetch(ORDERS_URL + mint, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`DexScreener orders answered ${res.status} for ${mint}`);
  const parsed = OrdersSchema.safeParse(await res.json());
  if (!parsed.success) {
    throw new Error(`DexScreener orders for ${mint} have an unexpected shape:\n${z.prettifyError(parsed.error)}`);
  }
  const profile = parsed.data.orders.find((o) => o.type === "tokenProfile" && o.status === "approved");
  return {
    paid: profile !== undefined,
    paidAt: profile?.paymentTimestamp === undefined ? undefined : new Date(profile.paymentTimestamp).toISOString(),
  };
}

// SOL price for the daily market context (improvement 8): SOL/stablecoin pool with most liquidity.
const SOL_MINT = "So11111111111111111111111111111111111111112";

const SolPairSchema = z.object({
  baseToken: z.object({ address: z.string() }),
  quoteToken: z.object({ symbol: z.string() }),
  priceUsd: z.string(),
  liquidity: z.object({ usd: z.number().optional() }).optional(),
  priceChange: z.object({ h24: z.number().optional() }).partial().optional(),
});

export async function fetchSolPrice(): Promise<{ priceUsd: number; change24hPct: number | undefined }> {
  const pairs = (await fetchBatch([SOL_MINT]))
    .map((item) => SolPairSchema.safeParse(item))
    .flatMap((r) => (r.success ? [r.data] : []))
    .filter((p) => p.baseToken.address === SOL_MINT && ["USDC", "USDT"].includes(p.quoteToken.symbol))
    .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0));
  const best = pairs[0];
  if (best === undefined) throw new Error("DexScreener returned no SOL/stablecoin pool");
  const price = Number(best.priceUsd);
  if (!Number.isFinite(price)) throw new Error(`DexScreener SOL price is not a number: ${best.priceUsd}`);
  return { priceUsd: price, change24hPct: best.priceChange?.h24 };
}
