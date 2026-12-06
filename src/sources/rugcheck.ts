import { z } from "zod";

// Security report from RugCheck (free, no key). One request per token, ~0.3 s.
const BASE = "https://api.rugcheck.xyz/v1/tokens/";
const RETRY_AFTER_429_MS = 10_000;

const HolderSchema = z.object({
  address: z.string(),
  owner: z.string(),
  pct: z.number(),
  insider: z.boolean().optional(),
});

// For some old tokens (USDC, WBTC…) RugCheck gives the authority as a whole account object instead
// of an address. Either way an authority exists, so the object becomes a placeholder string.
const Authority = z.union([z.string(), z.null(), z.record(z.string(), z.unknown()).transform(() => "account")]);

const ReportSchema = z.object({
  mint: z.string(),
  mintAuthority: Authority,
  freezeAuthority: Authority,
  // RugCheck reports the authorities in two places; the top level can be null while `token` has them.
  token: z.object({ mintAuthority: z.string().nullable(), freezeAuthority: z.string().nullable() }).nullish(),
  rugged: z.boolean(),
  score_normalised: z.number(),
  creator: z.string().nullable().optional(),
  tokenMeta: z.object({ uri: z.string().nullish() }).nullish(), // link to the creator's metadata JSON
  creatorBalance: z.number().optional(),
  totalHolders: z.number().optional(),
  totalMarketLiquidity: z.number().optional(),
  graphInsidersDetected: z.number().optional(),
  risks: z
    .array(z.object({ name: z.string(), level: z.string(), score: z.number().optional() }))
    .nullable()
    .optional(),
  topHolders: z.array(HolderSchema).nullable().optional(),
  // Accounts RugCheck recognises: the pool shows up here as type "AMM", lockers as "LOCKER".
  knownAccounts: z
    .record(z.string(), z.object({ name: z.string(), type: z.string() }))
    .nullable()
    .optional(),
  markets: z
    .array(
      z.object({
        marketType: z.string(),
        lp: z.object({ lpLockedPct: z.number(), lpLockedUSD: z.number().optional() }).nullable().optional(),
      }),
    )
    .nullable()
    .optional(),
});

export type RugReport = z.infer<typeof ReportSchema>;
export type Holder = z.infer<typeof HolderSchema>;

export async function fetchRugReport(mint: string, isRetry = false): Promise<RugReport> {
  const res = await fetch(`${BASE}${mint}/report`, { signal: AbortSignal.timeout(20_000) });
  if (res.status === 429 && !isRetry) {
    console.warn("[rugcheck] rate limited (429), waiting 10 s");
    await new Promise((r) => setTimeout(r, RETRY_AFTER_429_MS));
    return fetchRugReport(mint, true);
  }
  if (!res.ok) throw new Error(`RugCheck answered ${res.status} for ${mint}`);
  const parsed = ReportSchema.safeParse(await res.json());
  if (!parsed.success) {
    throw new Error(`RugCheck report for ${mint} has an unexpected shape:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
