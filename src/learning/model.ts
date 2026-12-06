// The learner: a small logistic regression, retrained every day from the stars. Pure maths, no
// imports. It can't "understand" a token: it only learns which of the measured signals (DEX paid,
// holders, theme…) are more common in what I starred than in the rest of the candidates.
//
// - Each signal is rescaled to mean 0 / spread 1, so their weights can be compared.
// - Unknown values count as "average" (0 after rescaling).
// - Stars are few: both groups weigh the same in total, and a penalty (L2) keeps weights small, so
//   one odd star can't dominate.

export type Sample = { x: (number | null)[]; y: 0 | 1 };
export type Model = { features: string[]; mean: number[]; std: number[]; coef: number[]; bias: number };

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

function scaling(samples: Sample[], width: number): { mean: number[]; std: number[] } {
  const mean: number[] = [];
  const std: number[] = [];
  for (let j = 0; j < width; j++) {
    const vals = samples.map((s) => s.x[j]).filter((v): v is number => v !== null && v !== undefined);
    const m = vals.length === 0 ? 0 : vals.reduce((a, b) => a + b, 0) / vals.length;
    const variance = vals.length === 0 ? 0 : vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length;
    mean.push(m);
    std.push(Math.sqrt(variance));
  }
  return { mean, std };
}

/** Rescaled row. A signal that never varies (std 0) carries no information: always 0. */
function scaled(x: (number | null)[], mean: number[], std: number[]): number[] {
  return mean.map((m, j) => {
    const v = x[j];
    const s = std[j] ?? 0;
    return v === null || v === undefined || s < 1e-9 ? 0 : (v - m) / s;
  });
}

export function train(samples: Sample[], features: readonly string[], l2 = 0.05, iterations = 3000, rate = 0.1): Model {
  const width = features.length;
  const { mean, std } = scaling(samples, width);
  const X = samples.map((s) => scaled(s.x, mean, std));
  const positives = samples.filter((s) => s.y === 1).length;
  const negatives = samples.length - positives;
  if (positives === 0 || negatives === 0) throw new Error("training needs both stars and other tokens");
  // Balanced: all the stars together weigh as much as all the others together.
  const weight = samples.map((s) => (s.y === 1 ? 0.5 / positives : 0.5 / negatives));

  const coef = new Array<number>(width).fill(0);
  let bias = 0;
  for (let it = 0; it < iterations; it++) {
    const grad = new Array<number>(width).fill(0);
    let gradBias = 0;
    for (let i = 0; i < X.length; i++) {
      const row = X[i] ?? [];
      const z = row.reduce((acc, v, j) => acc + v * (coef[j] ?? 0), bias);
      const err = (sigmoid(z) - (samples[i]?.y ?? 0)) * (weight[i] ?? 0);
      for (let j = 0; j < width; j++) grad[j] = (grad[j] ?? 0) + err * (row[j] ?? 0);
      gradBias += err;
    }
    for (let j = 0; j < width; j++) coef[j] = (coef[j] ?? 0) - rate * ((grad[j] ?? 0) + l2 * (coef[j] ?? 0));
    bias -= rate * gradBias;
  }
  return { features: [...features], mean, std, coef, bias };
}

/** 0–1: how much this token looks like the stars (0.5 = can't tell). */
export function predict(model: Model, x: (number | null)[]): number {
  const row = scaled(x, model.mean, model.std);
  return sigmoid(row.reduce((acc, v, j) => acc + v * (model.coef[j] ?? 0), model.bias));
}

/** What pushed this token's affinity up or down: weight × rescaled value, per signal. */
export function contributions(model: Model, x: (number | null)[]): { feature: string; points: number }[] {
  const row = scaled(x, model.mean, model.std);
  return model.features.map((feature, j) => ({ feature, points: (model.coef[j] ?? 0) * (row[j] ?? 0) }));
}

/** Chance that a random star scores above a random other token (0.5 = coin flip, 1 = perfect). */
export function auc(scores: number[], labels: (0 | 1)[]): number | null {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  if (pos.length === 0 || neg.length === 0) return null;
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

/**
 * Honest quality: every token is scored by a model trained WITHOUT it (k groups, each left out
 * once). Scoring the same tokens it learned from would look much better than it really is.
 */
export function crossValidatedAuc(samples: Sample[], features: readonly string[], folds = 5): number | null {
  const positives = samples.filter((s) => s.y === 1).length;
  const k = Math.min(folds, positives, samples.length - positives);
  if (k < 2) return null;
  // Stratified: stars and others are dealt round-robin into the k groups.
  const fold = new Array<number>(samples.length);
  let p = 0;
  let n = 0;
  samples.forEach((s, i) => {
    fold[i] = s.y === 1 ? p++ % k : n++ % k;
  });
  const scores = new Array<number>(samples.length).fill(0.5);
  for (let f = 0; f < k; f++) {
    const trainSet = samples.filter((_, i) => fold[i] !== f);
    const model = train(trainSet, features, 0.05, 1500);
    samples.forEach((s, i) => {
      if (fold[i] === f) scores[i] = predict(model, s.x);
    });
  }
  return auc(scores, samples.map((s) => s.y));
}
