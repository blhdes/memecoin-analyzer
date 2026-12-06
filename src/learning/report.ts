// The daily learner's report, as stored in learning_runs and shown by the panel and the briefing.
// Types only, no imports: the browser reads them too.

/** Same shape as GroupStats (sim/metrics.ts): how a group of tokens did over the horizon. */
export type GroupSummary = {
  n: number;
  medianPeakPct: number | undefined;
  reached50Pct: number | undefined;
  reached100Pct: number | undefined;
  meanHorizonPnlPct: number | undefined;
  medianMinutesToPeak: number | undefined;
};

export type Trait = { feature: string; coef: number; stars: number | null; others: number | null };
export type Suggested = { name: string; current: number; suggested: number };

export type LearningReport = {
  ranAt: string;
  trigger: "daily" | "panel";
  stars: number;
  lateStars: number; // old tokens analysed by hand: only their narrative counts
  others: number;
  quality: number | null; // cross-validated AUC: 0.5 = coin flip, 1 = perfect
  traits: Trait[]; // the strongest signals, stars vs the rest (in human units)
  suggested: Suggested[] | null;
  reality: { high: GroupSummary; low: GroupSummary } | null; // affinity ≥ 50 vs < 50, unstarred only
  note: "no_stars" | "few_stars" | "few_others" | null;
};
