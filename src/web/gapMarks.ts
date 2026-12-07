import type { DatabaseSync } from "node:sqlite";

// Results a hole in the data (power cut, tower off) could have changed: they are shown, marked,
// and left out of totals. Written by scripts/gap-effects.ts (logic in src/sim/gaps.ts).

/** Why a result doesn't count: which hole, and what it could have changed. */
export type GapMark = { gapStart: string; gapEnd: string | null; why: string };

export type GapMarks = {
  /** A parallel/official trade of a wait. Includes the entry itself being in doubt (lateral). */
  trade(watchId: number, arm: "lateral" | "at_proposal", exit: string): GapMark | null;
  /** The entry rule's decision (buy or not) is in doubt. */
  entry(watchId: number): GapMark | null;
  /** Compras → Oficial's best moment may be hidden in the hole. */
  peak(watchId: number): GapMark | null;
  exec(positionId: number): GapMark | null;
};

export function createGapMarks(db: DatabaseSync): { load(): GapMarks } {
  const rows = db.prepare(
    `SELECT e.target, e.ref_id, e.arm, e.exit, e.reason, e.gap_start, g.end_at
     FROM gap_effects e LEFT JOIN data_gaps g ON g.start_at = e.gap_start`,
  );
  return {
    load(): GapMarks {
      const byKey = new Map<string, GapMark>();
      for (const r of rows.all()) {
        const mark = { gapStart: String(r.gap_start), gapEnd: r.end_at === null ? null : String(r.end_at), why: String(r.reason) };
        byKey.set(`${String(r.target)}:${String(r.ref_id)}:${String(r.arm)}:${String(r.exit)}`, mark);
      }
      const get = (key: string): GapMark | null => byKey.get(key) ?? null;
      return {
        trade: (id, arm, exit) => (arm === "lateral" ? get(`watch:${id}:lateral:all`) : null) ?? get(`watch:${id}:${arm}:${exit}`),
        entry: (id) => get(`watch:${id}:lateral:all`),
        peak: (id) => get(`watch:${id}:peak:all`),
        exec: (id) => get(`exec:${id}:exec:all`),
      };
    },
  };
}
