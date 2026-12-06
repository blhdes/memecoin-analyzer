import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { fetchDexPaid } from "../sources/dexscreener.ts";
import type { Holder, RugReport } from "../sources/rugcheck.ts";
import { health } from "../health.ts";
import { fetchRugReport } from "../sources/rugcheck.ts";

// Phase 3: security. Runs once per candidate. Two levels:
// - critical checks: one failure discards the token for good (status "rejected");
// - signals: stored for the score in Phase 4 (DEX paid, insiders, creator still holding…).

const GAP_MS = 500; // between tokens, to stay gentle with the free APIs
const NOT_HOLDERS = new Set(["AMM", "LOCKER"]); // the pool and lockers are not real holders

export type RejectReason =
  | "rugged"
  | "mint_authority"
  | "freeze_authority"
  | "lp_unlocked"
  | "creator_rug_history"
  | "top_holder"
  | "top10";

export type TopHolder = { owner: string; pct: number };

export type SecurityResult = {
  passed: boolean;
  reasons: RejectReason[];
  signals: {
    dexPaid: boolean;
    dexPaidAt: string | undefined;
    rugcheckScore: number; // RugCheck's own risk score, 0–100: lower is safer
    lpLockedPct: number | undefined;
    topHolderPct: number;
    top10Pct: number;
    creatorPct: number;
    creatorHolds: boolean;
    insiders: number;
    holders: number | undefined;
    risks: { name: string; level: string }[];
    topHolders?: TopHolder[]; // top 10 without pool/lockers; absent in checks made before Phase 6
  };
};

/** Liquidity-weighted % of LP locked across all pools (a tiny unlocked side pool barely counts). */
function lpLockedPct(report: RugReport): number | undefined {
  const total = report.totalMarketLiquidity ?? 0;
  if (total <= 0) return undefined;
  const locked = (report.markets ?? []).reduce((sum, m) => sum + (m.lp?.lpLockedUSD ?? 0), 0);
  return Math.min(100, (locked / total) * 100);
}

/** The 10 biggest real holders (pool and lockers excluded), biggest first. */
export function topHolders(report: RugReport): TopHolder[] {
  return realHolders(report)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 10)
    .map((h) => ({ owner: h.owner, pct: Math.round(h.pct * 100) / 100 }));
}

function realHolders(report: RugReport): Holder[] {
  const known = report.knownAccounts ?? {};
  return (report.topHolders ?? []).filter((h) => {
    const type = known[h.owner]?.type ?? known[h.address]?.type;
    return type === undefined || !NOT_HOLDERS.has(type);
  });
}

export function evaluate(report: RugReport, dexPaid: boolean, dexPaidAt: string | undefined, config: Config): SecurityResult {
  const s = config.security;
  const holders = realHolders(report).sort((a, b) => b.pct - a.pct);
  const topHolderPct = holders[0]?.pct ?? 0;
  const top10Pct = holders.slice(0, 10).reduce((sum, h) => sum + h.pct, 0);
  const creatorPct = holders.filter((h) => h.owner === report.creator).reduce((sum, h) => sum + h.pct, 0);
  const lp = lpLockedPct(report);
  const risks = (report.risks ?? []).map((r) => ({ name: r.name, level: r.level }));

  const reasons: RejectReason[] = [];
  if (report.rugged) reasons.push("rugged");
  if ((report.mintAuthority ?? report.token?.mintAuthority ?? null) !== null) reasons.push("mint_authority");
  if ((report.freezeAuthority ?? report.token?.freezeAuthority ?? null) !== null) reasons.push("freeze_authority");
  if (lp !== undefined && lp < s.min_lp_locked_pct) reasons.push("lp_unlocked");
  if (risks.some((r) => r.name.toLowerCase().includes("history of rugged"))) reasons.push("creator_rug_history");
  if (topHolderPct > s.max_top_holder_pct) reasons.push("top_holder");
  if (top10Pct > s.max_top10_pct) reasons.push("top10");

  return {
    passed: reasons.length === 0,
    reasons,
    signals: {
      dexPaid,
      dexPaidAt,
      rugcheckScore: report.score_normalised,
      lpLockedPct: lp,
      topHolderPct,
      top10Pct,
      creatorPct,
      creatorHolds: (report.creatorBalance ?? 0) > 0,
      insiders: report.graphInsidersDetected ?? 0,
      holders: report.totalHolders,
      risks,
      topHolders: topHolders(report),
    },
  };
}

/** RugCheck's report + DEX paid for one token, judged with the security rules. Throws if an API fails. */
export async function checkSecurity(address: string, config: Config): Promise<{ result: SecurityResult; metadataUri: string | undefined }> {
  const [report, paid] = await Promise.all([fetchRugReport(address), fetchDexPaid(address)]);
  return { result: evaluate(report, paid.paid, paid.paidAt, config), metadataUri: report.tokenMeta?.uri ?? undefined };
}

/** A block is one proposal interval (e.g. 30 min); Phase 5 sends the best token of each block. */
export function currentBlockId(now: Date, intervalMinutes: number): string {
  const ms = intervalMinutes * 60_000;
  return new Date(Math.floor(now.getTime() / ms) * ms).toISOString();
}

/**
 * Checks every candidate that has no security result yet. A token whose check fails because an
 * API is down stays pending and is retried next round.
 */
export async function screenPending(config: Config, db: Db): Promise<void> {
  const pending = db.pendingSecurity();
  let passed = 0;
  let rejected = 0;

  for (const [i, token] of pending.entries()) {
    if (i > 0) await new Promise((r) => setTimeout(r, GAP_MS));
    try {
      const { result, metadataUri } = await checkSecurity(token.address, config);
      health.ok("rugcheck");
      const now = new Date();
      db.saveSecurity(token.address, currentBlockId(now, config.proposals.interval_minutes), now, result);
      if (metadataUri !== undefined) db.setMetadataUri(token.address, metadataUri);
      if (result.signals.dexPaid) db.setDexPaid(token.address, result.signals.dexPaidAt, now);
      db.logEvent(result.passed ? "passed_security" : "rejected", token.address, {
        symbol: token.symbol,
        reasons: result.reasons,
        dexPaid: result.signals.dexPaid,
        insiders: result.signals.insiders,
        topHolderPct: result.signals.topHolderPct,
        top10Pct: result.signals.top10Pct,
      });
      if (result.passed) {
        passed++;
        console.log(`[security] ${token.symbol ?? token.address} passed`);
        continue;
      }
      rejected++;
      db.setStatus(token.address, "rejected", result.reasons.join(","));
      console.log(`[security] ${token.symbol ?? token.address} rejected: ${result.reasons.join(", ")}`);
    } catch (err) {
      console.error(`[security] check failed for ${token.address}, will retry next round:`, err);
      health.fail("rugcheck", err);
    }
  }

  if (pending.length > 0) console.log(`[security] ${pending.length} checked: ${passed} passed, ${rejected} rejected`);
}
