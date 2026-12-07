// Chosen vs the rest of each proposal block (2026-12-08, the user's question: "the ones not chosen
// do better at 24 h than the chosen ones"). Every candidate is measured the same way: market price
// when the block closed, then the price 3, 6 and 24 h later (no costes, no exit: just "how did it
// go"), and the highest price in those 24 h. Then: does the score order them at all, and which of
// its parts point the right way? Pure; scripts/lab.ts loads and prints.
import type { LabSnap, LabToken } from "./points.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
export const BLOCK_HORIZONS_H = [3, 6, 24] as const;
const LATE_OK_MS = 60 * MIN; // tokens stop being priced ~24 h after being seen: a price up to 1 h short still counts as "24 h"

export type BlockCandidate = { address: string; rank: number; score: number; parts: Record<string, number> | null };
export type Block = { id: string; sent: boolean; closeAt: number; candidates: BlockCandidate[] };

export type CandidateResult = {
  blockId: string;
  sent: boolean;
  rank: number;
  score: number;
  parts: Record<string, number> | null;
  ret: Record<number, number | null>; // % change by horizon (hours), null = unknown
  peakPct: number | null; // highest snapshot in 24 h, vs the close price
};

function priceAt(t: LabToken, target: number): number | null {
  let best: LabSnap | undefined;
  for (const s of t.snaps) {
    if (Math.abs(s.at - target) > LATE_OK_MS) continue;
    if (best === undefined || Math.abs(s.at - target) < Math.abs(best.at - target)) best = s;
  }
  if (best !== undefined) return best.price;
  const last = t.snaps.at(-1);
  return t.dead && last !== undefined && last.at < target ? last.price : null; // drained: what was left
}

export function blockResults(blocks: Block[], tokens: Map<string, LabToken>, now: number): CandidateResult[] {
  const out: CandidateResult[] = [];
  for (const b of blocks) {
    for (const c of b.candidates) {
      const t = tokens.get(c.address);
      if (t === undefined) continue;
      const start = t.snaps.filter((s) => s.at <= b.closeAt).at(-1);
      if (start === undefined || b.closeAt - start.at > 10 * MIN) continue;
      const ret: Record<number, number | null> = {};
      for (const h of BLOCK_HORIZONS_H) {
        const target = b.closeAt + h * HOUR;
        const p = target > now ? null : priceAt(t, target);
        ret[h] = p === null ? null : (p / start.price - 1) * 100;
      }
      const day = t.snaps.filter((s) => s.at > b.closeAt && s.at <= b.closeAt + 24 * HOUR);
      const top = day.length === 0 ? null : Math.max(...day.map((s) => s.price));
      out.push({ blockId: b.id, sent: b.sent, rank: c.rank, score: c.score, parts: c.parts, ret, peakPct: top === null ? null : (top / start.price - 1) * 100 });
    }
  }
  return out;
}

/** Rank correlation with ties (average ranks): −1 to +1, 0 = doesn't order anything. Null under 8 pairs. */
export function spearman(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 8) return null;
  const ranks = (v: number[]): number[] => {
    const order = v.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
    const r = new Array<number>(v.length).fill(0);
    for (let i = 0; i < order.length; ) {
      let j = i;
      while (j + 1 < order.length && order[j + 1]?.[0] === order[i]?.[0]) j++;
      for (let k = i; k <= j; k++) r[order[k]?.[1] ?? 0] = (i + j) / 2;
      i = j + 1;
    }
    return r;
  };
  const rx = ranks(xs);
  const ry = ranks(ys);
  const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < rx.length; i++) {
    const a = (rx[i] ?? 0) - mx;
    const b = (ry[i] ?? 0) - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  return dx === 0 || dy === 0 ? null : num / Math.sqrt(dx * dy);
}

/** Score (and each score part) against the 24 h result, ranked inside each block (so a busy hour doesn't count as "a good score"). */
export function withinBlockSpearman(results: CandidateResult[], horizon: number, value: (r: CandidateResult) => number | null): { rho: number | null; n: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  const byBlock = new Map<string, CandidateResult[]>();
  for (const r of results) byBlock.set(r.blockId, [...(byBlock.get(r.blockId) ?? []), r]);
  for (const list of byBlock.values()) {
    const ok = list.flatMap((r) => {
      const v = value(r);
      const y = r.ret[horizon];
      return v === null || y === null || y === undefined ? [] : [{ v, y }];
    });
    if (ok.length < 2) continue;
    const mv = ok.reduce((a, b) => a + b.v, 0) / ok.length;
    const my = ok.reduce((a, b) => a + b.y, 0) / ok.length;
    for (const o of ok) {
      xs.push(o.v - mv); // centred inside its block
      ys.push(o.y - my);
    }
  }
  return { rho: spearman(xs, ys), n: xs.length };
}
