// The lab's raw material (2026-12-08): every migrated token at fixed ages (minutes since its
// migration), with only what was known at that moment. A rule then picks some of these points and
// is judged against random points of the same age (src/lab/replay.ts). Pure, no imports:
// scripts/lab.ts reads the database and passes plain data in.

/** Ages (minutes after the migration) where a rule may buy. */
export const AGES_MIN = [10, 20, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720] as const;

const MIN = 60_000;
const SNAP_EARLY_MS = 2.5 * MIN; // a snapshot this much before the age still counts as "at that age"...
const SNAP_LATE_MS = 6 * MIN; // ...and up to this much after (snapshots come every 5 min)

export type LabSnap = {
  at: number;
  price: number;
  liquidity: number;
  marketCap: number | null;
  volumeH1: number;
  volumeM5: number;
  buysH1: number;
  sellsH1: number;
  buysM5: number;
  sellsM5: number;
};

/** The birth certificate (token_births), null where unknown. */
export type Birth = {
  secondsToGraduate: number | null;
  creatorLaunches24h: number | null;
  initialBuySol: number | null;
  curveTxs: number | null;
  curveFailed: number | null;
  createSlotTxs: number | null;
  lastMinuteTxs: number | null;
  mayhem: number | null;
};

export type LabToken = {
  address: string;
  symbol: string | null;
  migratedAt: number;
  dead: boolean; // drained: its last snapshot is what's left, so it "covers" any horizon
  snaps: LabSnap[]; // oldest first
  birth: Birth | null;
  candidateAt: number | null; // first time it became a candidate
  proposedAt: number | null; // sent as the block's pick
};

export const FEATURES = [
  "age_min",
  "liquidity_usd",
  "market_cap_usd",
  "volume_h1_usd",
  "volume_m5_usd",
  "trades_h1",
  "buy_share_h1", // 0..1: buys / (buys + sells), last hour
  "buy_share_m5",
  "avg_trade_usd", // last hour's volume / trades (tiny = bots)
  "return_since_first_pct", // vs the first snapshot (~7 min after the migration)
  "drawdown_from_top_pct", // 0 or negative: how far below its highest snapshot so far
  "rise_from_low_pct", // 0 or positive: how far above its lowest snapshot so far
  "liquidity_change_30m_pct",
  "volume_h1_change_30m_pct",
  "was_candidate", // 1 / 0: had become a candidate by then
  "was_proposed", // 1 / 0: had been sent as a pick by then
  "seconds_to_graduate", // birth: creation → migration
  "creator_launches_24h", // birth: other tokens by the same creator in the 24 h before
  "initial_buy_sol", // birth: the creator's own first buy
  "curve_txs", // birth: transactions on the curve
  "curve_failed_share", // birth: share of them that failed (snipers fighting)
  "create_slot_txs", // birth: transactions in the creation block (2+ = bundle)
  "last_minute_share", // birth: share of the curve's transactions in its last minute
  "mayhem", // birth: pump.fun "mayhem mode" 1 / 0
] as const;
export type Feature = (typeof FEATURES)[number];
export type Features = Record<Feature, number | null>;

export type Point = {
  token: LabToken;
  ageMin: number;
  at: number;
  snap: LabSnap;
  f: Features;
  /** Prices are known up to here: a trade must end before it (or the token died). */
  coveredUntil: number;
};

const pct = (now: number, before: number): number | null => (before > 0 ? (now / before - 1) * 100 : null);
const share = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);

function snapNear(snaps: LabSnap[], target: number): LabSnap | undefined {
  const s = snaps.find((x) => x.at >= target - SNAP_EARLY_MS);
  return s !== undefined && s.at <= target + SNAP_LATE_MS ? s : undefined;
}

function features(t: LabToken, ageMin: number, s: LabSnap): Features {
  const past = t.snaps.filter((x) => x.at <= s.at);
  const first = past[0];
  const top = Math.max(...past.map((x) => x.price));
  const low = Math.min(...past.map((x) => x.price));
  const ago = snapNear(t.snaps, s.at - 30 * MIN);
  const trades = s.buysH1 + s.sellsH1;
  const b = t.birth;
  return {
    age_min: ageMin,
    liquidity_usd: s.liquidity,
    market_cap_usd: s.marketCap,
    volume_h1_usd: s.volumeH1,
    volume_m5_usd: s.volumeM5,
    trades_h1: trades,
    buy_share_h1: share(s.buysH1, trades),
    buy_share_m5: share(s.buysM5, s.buysM5 + s.sellsM5),
    avg_trade_usd: trades > 0 ? s.volumeH1 / trades : null,
    return_since_first_pct: first === undefined ? null : pct(s.price, first.price),
    drawdown_from_top_pct: pct(s.price, top),
    rise_from_low_pct: pct(s.price, low),
    liquidity_change_30m_pct: ago === undefined || ago.at >= s.at ? null : pct(s.liquidity, ago.liquidity),
    volume_h1_change_30m_pct: ago === undefined || ago.at >= s.at ? null : pct(s.volumeH1, ago.volumeH1),
    was_candidate: t.candidateAt !== null && t.candidateAt <= s.at ? 1 : 0,
    was_proposed: t.proposedAt !== null && t.proposedAt <= s.at ? 1 : 0,
    seconds_to_graduate: b?.secondsToGraduate ?? null,
    creator_launches_24h: b?.creatorLaunches24h ?? null,
    initial_buy_sol: b?.initialBuySol ?? null,
    curve_txs: b?.curveTxs ?? null,
    curve_failed_share: b === null || b.curveFailed === null || b.curveTxs === null ? null : share(b.curveFailed, b.curveTxs),
    create_slot_txs: b?.createSlotTxs ?? null,
    last_minute_share: b === null || b.lastMinuteTxs === null || b.curveTxs === null ? null : share(b.lastMinuteTxs, b.curveTxs),
    mayhem: b?.mayhem ?? null,
  };
}

/** A point at an exact moment and price (a live buy), with the features of the latest snapshot before it. */
export function pointAt(t: LabToken, at: number, ageMin: number, price: number, liquidity: number): Point | null {
  const last = t.snaps.filter((s) => s.at <= at).at(-1);
  const end = t.snaps.at(-1);
  if (last === undefined || end === undefined) return null;
  const snap = { ...last, at, price, liquidity };
  return { token: t, ageMin, at, snap, f: features(t, ageMin, last), coveredUntil: t.dead ? Infinity : end.at + SNAP_LATE_MS };
}

/**
 * One point per token and age where the token was alive (a snapshot near that age, pool not
 * drained). Tokens that died before an age simply have no point there: a rule can't buy them.
 */
export function buildPoints(tokens: LabToken[], deadLiquidityUsd: number, ages: readonly number[] = AGES_MIN): Point[] {
  const points: Point[] = [];
  for (const t of tokens) {
    const last = t.snaps.at(-1);
    if (last === undefined) continue;
    const coveredUntil = t.dead ? Infinity : last.at + SNAP_LATE_MS;
    for (const ageMin of ages) {
      const s = snapNear(t.snaps, t.migratedAt + ageMin * MIN);
      if (s === undefined || s.liquidity < deadLiquidityUsd) continue;
      points.push({ token: t, ageMin, at: s.at, snap: s, f: features(t, ageMin, s), coveredUntil });
    }
  }
  return points;
}
