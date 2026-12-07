// Jupiter Swap V2 quotes (https://developers.jup.ag/docs/swap/order-and-execute), with fetch only.
// Without `taker` /order returns a quote and no transaction: that is all "ensayo" needs. The quote
// already has Jupiter's fee and the pools' fees and price impact taken out of outAmount.
// Rate limits (60 s sliding window): 0.5 requests/s without a key, 1/s with a free key.

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const ORDER_URL = "https://api.jup.ag/swap/v2/order";

export type Quote = {
  inAmount: bigint;
  outAmount: bigint;
  priceImpactPct: number | null; // percentage points, negative = worse
  feeBps: number | null;
  router: string | null;
};

export class NoRouteError extends Error {}

export function createJupiter(apiKey: string | undefined) {
  const gapMs = apiKey === undefined ? 2_100 : 1_050;
  let nextAt = 0;
  let chain: Promise<unknown> = Promise.resolve();

  /** Runs requests one after another, spaced to stay under the rate limit. */
  function queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(async () => {
      const wait = nextAt - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await fn();
      } finally {
        nextAt = Date.now() + gapMs;
      }
    });
    chain = run.catch(() => undefined);
    return run;
  }

  async function order(inputMint: string, outputMint: string, amount: bigint): Promise<Quote> {
    const url = `${ORDER_URL}?${new URLSearchParams({ inputMint, outputMint, amount: amount.toString() })}`;
    const headers: Record<string, string> = { accept: "application/json" };
    if (apiKey !== undefined) headers["x-api-key"] = apiKey;
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    const text = await res.text();
    if (res.status === 429) throw new Error("Jupiter rate limit (429)");
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`Jupiter /order ${res.status}: ${text.slice(0, 200)}`);
    }
    const out = body.outAmount;
    if (!res.ok || typeof out !== "string") {
      const msg = String(body.errorMessage ?? body.error ?? text).slice(0, 200);
      if (/no route|not tradable|no liquidity/i.test(msg)) throw new NoRouteError(msg);
      throw new Error(`Jupiter /order ${res.status}: ${msg}`);
    }
    const impact = Number(body.priceImpact);
    const fee = Number(body.feeBps);
    return {
      inAmount: BigInt(String(body.inAmount ?? amount)),
      outAmount: BigInt(out),
      priceImpactPct: Number.isFinite(impact) ? impact : null,
      feeBps: Number.isFinite(fee) ? fee : null,
      router: typeof body.router === "string" ? body.router : null,
    };
  }

  return {
    /** How many tokens `lamports` of SOL buy now. */
    buyQuote: (mint: string, lamports: bigint) => queued(() => order(SOL_MINT, mint, lamports)),
    /** How many lamports selling `tokens` gives now. */
    sellQuote: (mint: string, tokens: bigint) => queued(() => order(mint, SOL_MINT, tokens)),
  };
}

export type Jupiter = ReturnType<typeof createJupiter>;
