import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { groupStats, type GroupStats } from "../sim/metrics.ts";
import { performance, type Performance } from "../sim/tracker.ts";
import { extract, FEATURES, OFFICIAL, type Extracted } from "./features.ts";
import { contributions, crossValidatedAuc, predict, train, type Model, type Sample } from "./model.ts";
import type { LearningReport, Suggested } from "./report.ts";
import { createStars, type Stars } from "./stars.ts";

export type { LearningReport } from "./report.ts";

// The daily self-improvement: every morning (before the briefing) and on demand from the panel.
// 1. Stars vs the rest of the candidates of the last LEARN_DAYS days → a model → affinity 0–100.
// 2. The same on the official score's own signals → suggested weights for config.yaml. They are
//    ONLY suggestions: applying them is a manual step in Ajustes (decision 2026-12-06, option A).
// 3. Reality check: among tokens I did NOT star, do the star-like ones do better over 24 h?

export const MIN_STARS_MODEL = 5; // below this, no model at all
export const MIN_STARS_SOLID = 20; // below this, "pocos datos" and no suggested weights
export const MIN_QUALITY = 0.6; // below this the model is a coin flip: no suggested weights either
const MIN_OTHERS = 20;
const LEARN_DAYS = 30;
const HOUR = 3_600_000;

const mean = (values: (number | null)[]): number | null => {
  const v = values.filter((x): x is number => x !== null);
  return v.length === 0 ? null : v.reduce((a, b) => a + b, 0) / v.length;
};

function scales(config: Config) {
  const s = config.score;
  return { liquidity_full_usd: s.liquidity_full_usd, holders_full: s.holders_full, wash_avg_trade_usd: s.wash_avg_trade_usd };
}

const RESAMPLES = 20;
const AGREE = 0.9; // a signal counts only if 90 % of the resamples agree on its direction

/**
 * Which signals have a clear direction: the model is retrained on RESAMPLES random draws (with
 * repetition) of the same data, and a signal is clear when nearly all of them push the same way.
 * With few stars, noise flips signs from draw to draw; a real pattern doesn't.
 */
function clearSignals(samples: Sample[], features: readonly string[]): boolean[] {
  let seed = 20261206; // fixed: the same data always gives the same answer
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const positives = samples.filter((s) => s.y === 1);
  const negatives = samples.filter((s) => s.y === 0);
  const draw = (from: Sample[]): Sample[] => from.map(() => from[Math.floor(rnd() * from.length)] ?? from[0]).filter((s): s is Sample => s !== undefined);
  const ups = new Array<number>(features.length).fill(0);
  const downs = new Array<number>(features.length).fill(0);
  for (let r = 0; r < RESAMPLES; r++) {
    const m = train([...draw(positives), ...draw(negatives)], features, 0.05, 800);
    m.coef.forEach((c, j) => {
      if (c > 0.05) ups[j] = (ups[j] ?? 0) + 1;
      if (c < -0.05) downs[j] = (downs[j] ?? 0) + 1;
    });
  }
  return features.map((_, j) => Math.max(ups[j] ?? 0, downs[j] ?? 0) >= AGREE * RESAMPLES);
}

/**
 * Official weights the stars suggest. Only signals with a clear direction change; the rest keep
 * their weight. Points per unit of the model are set so that all the signals together keep the
 * total (sum of |weights|) they have now: the score keeps its spread and min_score still means
 * roughly the same.
 */
export function suggestWeights(samples: Sample[], config: Config): Suggested[] {
  const idx = OFFICIAL.map((f) => FEATURES.indexOf(f));
  const sub = samples.map((s) => ({ x: idx.map((j) => s.x[j] ?? null), y: s.y }));
  const model = train(sub, OFFICIAL);
  const clear = clearSignals(sub, OFFICIAL);
  const current = OFFICIAL.map((name) => config.score[name]);
  // Back to the formula's own scale (each signal is 0–1 or −1–1 there). A signal that never
  // varied in the data (std 0) says nothing.
  const rawCoef = model.coef.map((c, j) => ((model.std[j] ?? 0) < 1e-9 ? null : c / (model.std[j] ?? 1)));
  const known = rawCoef.reduce<number>((sum, c) => sum + Math.abs(c ?? 0), 0);
  const budget = current.reduce((sum, w, j) => sum + (rawCoef[j] === null ? 0 : Math.abs(w)), 0);
  const k = known > 0 ? budget / known : 0;
  return OFFICIAL.map((name, j) => {
    const c = rawCoef[j];
    const now = current[j] ?? 0;
    const keep = !clear[j] || c === null || c === undefined || k === 0;
    // Never more than ±30 points (or twice the current weight, if that is bigger): a hint, not a jump.
    const cap = Math.max(30, 2 * Math.abs(now));
    return { name, current: now, suggested: keep ? now : Math.max(-cap, Math.min(cap, Math.round(c * k))) };
  });
}

export function createLearning(db: Db, getConfig: () => Config) {
  const stars: Stars = createStars(db);
  const saveRun = db.raw.prepare(
    "INSERT INTO learning_runs (ran_at, trigger, stars, others, model_json, report_json) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const latestQ = db.raw.prepare("SELECT id, model_json, report_json FROM learning_runs ORDER BY id DESC LIMIT 1");
  let cache: { id: number; model: Model | null; report: LearningReport | null } = { id: -1, model: null, report: null };

  function features(address: string): Extracted | null {
    const src = stars.source(address);
    return src === null ? null : extract(src, scales(getConfig()));
  }

  function run(trigger: "daily" | "panel", now = new Date()): LearningReport {
    const config = getConfig();
    const positives = stars.starred().flatMap((s) => {
      const src = stars.source(s.address);
      return src === null ? [] : [{ src, f: extract(src, scales(config)) }];
    });
    const negatives = stars.others(new Date(now.getTime() - LEARN_DAYS * 24 * HOUR)).flatMap((a) => {
      const f = features(a);
      return f === null ? [] : [f];
    });
    const samples: Sample[] = [...positives.map((p) => ({ x: p.f.x, y: 1 as const })), ...negatives.map((f) => ({ x: f.x, y: 0 as const }))];
    const report: LearningReport = {
      ranAt: now.toISOString(),
      trigger,
      stars: positives.length,
      lateStars: positives.filter((p) => p.src.late).length,
      others: negatives.length,
      quality: null,
      traits: [],
      suggested: null,
      reality: null,
      note: positives.length === 0 ? "no_stars" : positives.length < MIN_STARS_MODEL ? "few_stars" : negatives.length < MIN_OTHERS ? "few_others" : null,
    };

    let model: Model | null = null;
    if (report.note === null) {
      model = train(samples, FEATURES);
      report.quality = crossValidatedAuc(samples, FEATURES);
      report.traits = model.coef
        .map((coef, j) => ({
          feature: FEATURES[j] ?? "",
          coef,
          stars: mean(positives.map((p) => p.f.raw[j] ?? null)),
          others: mean(negatives.map((f) => f.raw[j] ?? null)),
        }))
        .filter((t) => Math.abs(t.coef) >= 0.05)
        .sort((a, b) => Math.abs(b.coef) - Math.abs(a.coef))
        .slice(0, 8);
      if (positives.length >= MIN_STARS_SOLID && (report.quality ?? 0) >= MIN_QUALITY) report.suggested = suggestWeights(samples, config);
      report.reality = realityCheck(model, config, now.getTime());
      if (positives.length < MIN_STARS_SOLID) report.note = "few_stars";
    }

    saveRun.run(report.ranAt, trigger, report.stars, report.others, model === null ? null : JSON.stringify(model), JSON.stringify(report));
    cache = { id: -1, model: null, report: null }; // read the new run next time
    console.log(`[learning] ${trigger}: ${report.stars} stars vs ${report.others} others, quality ${report.quality?.toFixed(2) ?? "—"}`);
    return report;
  }

  /** Unstarred tokens that waited for the entry rule and finished their horizon: high vs low affinity. */
  function realityCheck(model: Model, config: Config, now: number): { high: GroupStats; low: GroupStats } {
    const horizonMs = config.briefing.horizon_hours * HOUR;
    const high: Performance[] = [];
    const low: Performance[] = [];
    for (const w of db.watchRows()) {
      if (w.start_price_usd === null || stars.isStarred(w.token_address) !== null) continue;
      const f = features(w.token_address);
      if (f === null) continue;
      // "Buy at proposal" with the same fee, like the briefing's comparisons.
      const entry = w.start_price_usd * (1 + config.entry.fee_pct / 100);
      const p = performance(entry, 1, Date.parse(w.started_at), db.pricePoints(w.token_address), now, horizonMs);
      (predict(model, f.x) >= 0.5 ? high : low).push(p);
    }
    return { high: groupStats(high), low: groupStats(low) };
  }

  function latest(): { model: Model | null; report: LearningReport | null } {
    const r = latestQ.get();
    const id = r === undefined ? 0 : Number(r.id);
    if (cache.id === id) return cache;
    const parse = <T>(text: unknown): T | null => {
      if (typeof text !== "string") return null;
      try {
        return JSON.parse(text) as T;
      } catch (err) {
        console.error("[learning] stored model could not be parsed:", err);
        return null;
      }
    };
    cache = { id, model: parse<Model>(r?.model_json), report: parse<LearningReport>(r?.report_json) };
    return cache;
  }

  /** Affinity 0–100 of one token with the latest model, and the signals that moved it most. */
  function affinity(address: string): { value: number; drivers: { feature: string; points: number }[] } | null {
    const { model } = latest();
    if (model === null) return null;
    const f = features(address);
    if (f === null) return null;
    const drivers = contributions(model, f.x)
      .filter((d) => Math.abs(d.points) >= 0.05)
      .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
      .slice(0, 5);
    return { value: Math.round(predict(model, f.x) * 100), drivers };
  }

  return { run, latest, affinity, stars };
}

export type Learning = ReturnType<typeof createLearning>;
