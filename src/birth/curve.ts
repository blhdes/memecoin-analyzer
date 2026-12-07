import { createHash } from "node:crypto";
import { z } from "zod";

// The bonding curve's history from Solana's public RPC (free, no key, no wallet): every
// transaction that touched the curve account before the migration. Signatures only (slot, time,
// failed or not), never the transactions' contents, so it costs 1 call per 1,000 transactions.
// summarizeCurve is pure (tested with made-up lists); the fetches below are thin and throw on any
// error, so scripts/birth-curves.ts can count the attempt and retry later.

const RPC_URL = "https://api.mainnet-beta.solana.com";
const PUMP_PROGRAM = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P";
const PAGE_SIZE = 1000;
export const MAX_PAGES = 5; // 5,000 transactions; busier curves are marked capped
const TIMEOUT_MS = 20_000;

export class RpcBusyError extends Error {}

async function rpc<T>(method: string, params: unknown[], schema: z.ZodType<T>): Promise<T> {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 429) throw new RpcBusyError(`public RPC busy (429) on ${method}`);
  if (!res.ok) throw new Error(`public RPC answered ${res.status} on ${method}`);
  const body = z.object({ result: schema.optional(), error: z.object({ message: z.string() }).optional() }).parse(await res.json());
  if (body.error !== undefined) throw new Error(`public RPC error on ${method}: ${body.error.message}`);
  if (body.result === undefined) throw new Error(`public RPC gave no result on ${method}`);
  return body.result;
}

const SignatureSchema = z.object({
  signature: z.string(),
  slot: z.number(),
  blockTime: z.number().nullable(),
  err: z.unknown().nullable(),
});
export type CurveSignature = z.infer<typeof SignatureSchema>;

/** Every signature on the curve, newest first, up to MAX_PAGES pages. */
export async function curveSignatures(curve: string, pause: () => Promise<void>): Promise<{ list: CurveSignature[]; capped: boolean }> {
  const list: CurveSignature[] = [];
  let before: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    if (page > 0) await pause();
    const opts = before === undefined ? { limit: PAGE_SIZE } : { limit: PAGE_SIZE, before };
    const got = await rpc("getSignaturesForAddress", [curve, opts], z.array(SignatureSchema));
    list.push(...got);
    const last = got.at(-1);
    if (got.length < PAGE_SIZE || last === undefined) return { list, capped: false };
    before = last.signature;
  }
  return { list, capped: true };
}

const TxSchema = z
  .object({
    transaction: z.object({
      message: z.object({
        accountKeys: z.array(z.string()),
        instructions: z.array(z.object({ programIdIndex: z.number(), accounts: z.array(z.number()) })),
      }),
    }),
    meta: z
      .object({
        loadedAddresses: z.object({ writable: z.array(z.string()), readonly: z.array(z.string()) }).optional(),
      })
      .nullable(),
  })
  .nullable();

// First 8 bytes of every pump.fun curve account (Anchor: sha256("account:BondingCurve")[0..8]).
const CURVE_DISCRIMINATOR = createHash("sha256").update("account:BondingCurve").digest().subarray(0, 8).toString("base64");

/**
 * The curve account, read from the migration transaction (for tokens created before the bot
 * listened). pump.fun's migrate instruction comes in more than one layout (25 and 29 accounts seen
 * on 2026-12-07), so instead of a fixed position every account of the instruction is asked for its
 * owner and first 8 bytes (one call), and the one that is a pump.fun curve is taken.
 */
export async function curveFromMigration(signature: string, pause: () => Promise<void>): Promise<string> {
  const tx = await rpc("getTransaction", [signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }], TxSchema);
  if (tx === null) throw new Error(`migration transaction ${signature} not found`);
  const m = tx.transaction.message;
  const keys = [...m.accountKeys, ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const ix = m.instructions.find((i) => keys[i.programIdIndex] === PUMP_PROGRAM);
  const accounts = [...new Set((ix?.accounts ?? []).flatMap((i) => (keys[i] === undefined ? [] : [keys[i]])))];
  if (accounts.length === 0) throw new Error(`no pump.fun instruction in ${signature}`);
  await pause();
  const infos = await rpc(
    "getMultipleAccounts",
    [accounts, { encoding: "base64", dataSlice: { offset: 0, length: 8 } }],
    z.object({ value: z.array(z.object({ owner: z.string(), data: z.tuple([z.string(), z.string()]) }).nullable()) }),
  );
  const curves = accounts.filter((_, i) => {
    const info = infos.value[i];
    return info !== null && info !== undefined && info.owner === PUMP_PROGRAM && info.data[0] === CURVE_DISCRIMINATOR;
  });
  const curve = curves[0];
  if (curves.length !== 1 || curve === undefined) throw new Error(`${curves.length} pump.fun curve accounts in ${signature} (expected 1)`);
  return curve;
}

export type CurveSummary = {
  txs: number;
  failed: number;
  capped: boolean;
  firstAt: number | null; // ms
  createSlotTxs: number | null;
  firstMinuteTxs: number | null;
  lastMinuteTxs: number | null;
  migrationAt: number | null; // ms, the migration's block time
};

/**
 * What the curve's history says about the birth. `list` is newest first (as the RPC gives it).
 * Only transactions up to the migration's block count (a few hit the curve after it). Without the
 * migration in the list (it should always be there), its time is unknown and the minute before it
 * isn't counted.
 */
export function summarizeCurve(list: CurveSignature[], capped: boolean, migrationSignature: string | null): CurveSummary {
  const migration = migrationSignature === null ? undefined : list.find((s) => s.signature === migrationSignature);
  const before = migration === undefined ? list : list.filter((s) => s.slot <= migration.slot);
  const oldest = before.at(-1);
  const known = !capped && oldest !== undefined;
  const firstAt = known && oldest.blockTime !== null ? oldest.blockTime * 1000 : null;
  const migrationAt = migration === undefined || migration.blockTime === null ? null : migration.blockTime * 1000;
  return {
    txs: before.length,
    failed: before.filter((s) => s.err !== null && s.err !== undefined).length,
    capped,
    firstAt,
    createSlotTxs: known ? before.filter((s) => s.slot === oldest.slot).length : null,
    firstMinuteTxs: firstAt === null ? null : before.filter((s) => s.blockTime !== null && s.blockTime * 1000 - firstAt < 60_000).length,
    lastMinuteTxs: migrationAt === null ? null : before.filter((s) => s.blockTime !== null && migrationAt - s.blockTime * 1000 <= 60_000).length,
    migrationAt,
  };
}
