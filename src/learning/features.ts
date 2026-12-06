// What the learner looks at: one number per feature, from the token AS THE BOT FIRST SAW IT (its
// first analysis and the market at that moment), never from after a pump. Otherwise it would learn
// something useless like "what already went up has lots of liquidity".
// Pure: no imports, so the same code turns positives (stars) and negatives (the rest) into numbers.

export const THEMES = [
  "animal", "meme_culture", "political", "celebrity_person", "ai_tech", "utility_project",
  "news_event", "holiday_season", "crypto_insider", "other",
] as const;

// The official score's own signals, with the same scale as scoreFormula.ts: a weight suggested
// for one of these can go straight into config.yaml.
export const OFFICIAL = [
  "dex_paid", "liquidity", "buy_pressure", "holders", "coherent_story", "insiders", "creator_holds",
  "wash_trading", "copy", "other_chain", "impersonation", "claims_utility",
] as const;

// Extra signals only for the affinity (not in the official score).
const EXTRA = ["top10", "top_holder", "rugcheck_risk", "has_website", "has_twitter", "has_telegram", "market_cap", "age"] as const;

export const FEATURES: readonly string[] = [...OFFICIAL, ...EXTRA, ...THEMES.map((t) => `theme_${t}`)];

export type FeatureSource = {
  // First analysed when it was already more than a day old (an old token analysed by hand): its
  // market, holder and security numbers are those of a grown token, not comparable. Only what it
  // says about itself (narrative, links) counts.
  late: boolean;
  security: { insiders: number; creatorHolds: boolean; holders: number | null; topHolderPct: number; top10Pct: number; rugcheckScore: number | null } | null;
  narrative: { theme: string; coherence: string; claims_utility: boolean; other_chain: boolean; impersonation: boolean } | null;
  market: { liquidityUsd: number; marketCapUsd: number | null; volumeH1: number; buysH1: number; sellsH1: number } | null;
  dexPaid: boolean;
  isCopy: boolean;
  links: { website: boolean; twitter: boolean; telegram: boolean } | null;
  ageHours: number | null;
};

export type Scales = { liquidity_full_usd: number; holders_full: number; wash_avg_trade_usd: number };

/** `x` feeds the model (null = unknown); `raw` is the same in human units for the panel. */
export type Extracted = { x: (number | null)[]; raw: (number | null)[] };

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));
const bit = (b: boolean): number => (b ? 1 : 0);

export function extract(src: FeatureSource, s: Scales): Extracted {
  const v = new Map<string, { x: number | null; raw: number | null }>();
  const set = (name: string, x: number | null, raw: number | null = x): void => {
    v.set(name, { x, raw });
  };
  const { security: sec, narrative: nar, market } = src;
  const early = !src.late;

  set("dex_paid", early ? bit(src.dexPaid) : null);
  if (early && market !== null) {
    set("liquidity", clamp(market.liquidityUsd / s.liquidity_full_usd, 0, 1), market.liquidityUsd);
    const trades = market.buysH1 + market.sellsH1;
    const share = trades > 0 ? market.buysH1 / trades : null;
    set("buy_pressure", share === null ? null : clamp((share - 0.5) / 0.2, -1, 1), share === null ? null : share * 100);
    set("wash_trading", bit(trades >= 50 && market.volumeH1 / trades < s.wash_avg_trade_usd));
    if (market.marketCapUsd !== null && market.marketCapUsd > 0) {
      set("market_cap", clamp((Math.log10(market.marketCapUsd) - 4) / 4, 0, 1), market.marketCapUsd); // 10 k → 0, 100 M → 1
    }
  }
  if (early && sec !== null) {
    if (sec.holders !== null) set("holders", clamp(sec.holders / s.holders_full, 0, 1), sec.holders);
    set("insiders", bit(sec.insiders > 0), sec.insiders);
    set("creator_holds", bit(sec.creatorHolds));
    set("top10", sec.top10Pct / 100, sec.top10Pct);
    set("top_holder", sec.topHolderPct / 100, sec.topHolderPct);
    if (sec.rugcheckScore !== null) set("rugcheck_risk", clamp(sec.rugcheckScore / 100, 0, 1), sec.rugcheckScore);
  }
  if (early) set("copy", bit(src.isCopy));
  if (early && src.ageHours !== null) set("age", clamp(src.ageHours / 24, 0, 1), src.ageHours);
  if (nar !== null) {
    set("coherent_story", nar.coherence === "consistent" ? 1 : nar.coherence === "mixed" ? 0.5 : 0);
    set("claims_utility", bit(nar.claims_utility));
    set("other_chain", bit(nar.other_chain));
    set("impersonation", bit(nar.impersonation));
    for (const t of THEMES) set(`theme_${t}`, bit(nar.theme === t));
  }
  if (src.links !== null) {
    set("has_website", bit(src.links.website));
    set("has_twitter", bit(src.links.twitter));
    set("has_telegram", bit(src.links.telegram));
  }

  return {
    x: FEATURES.map((f) => v.get(f)?.x ?? null),
    raw: FEATURES.map((f) => v.get(f)?.raw ?? null),
  };
}
