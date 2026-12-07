import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { AGES_MIN, FEATURES, type Point } from "./points.ts";

// A lab rule is a small JSON file in lab/rules/: where it may buy (ages), which tokens count at all
// (universe), what it asks of them (when) and how it sells (exit). Written and FROZEN before
// looking at the data it will be judged on: only tokens migrated after `frozen_at` count as its
// real test; the earlier ones are "development" and prove nothing. Never edit a frozen rule:
// write a new file with a new id and a new date (the old one stays, so every variant tried is
// visible).

const Condition = z.object({
  feature: z.enum(FEATURES),
  op: z.enum([">=", "<=", ">", "<", "="]),
  value: z.number(),
});
export type Condition = z.infer<typeof Condition>;

const ExitSchema = z.object({
  // window = the official exit in config.yaml (strategies.window_*); simple = +X % / −Y % / N h;
  // ladder = config's ladder; hold = sell after N hours, whatever happens.
  mode: z.enum(["window", "simple", "ladder", "hold"]),
  hours: z.number().positive().max(12).optional(),
  take_profit_pct: z.number().positive().optional(),
  stop_loss_pct: z.number().positive().max(100).optional(),
});
export type RuleExit = z.infer<typeof ExitSchema>;

export const RuleSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  description: z.string().min(1),
  frozen_at: z.iso.datetime(),
  ages_min: z
    .array(z.number().int())
    .min(1)
    .refine((ages) => ages.every((a) => (AGES_MIN as readonly number[]).includes(a)), { message: `ages must be among ${AGES_MIN.join(", ")}` }),
  // Default universe: tokens with real trading (1 h volume ≥ 2,000 $), so quiet pools don't flatter the random baseline.
  universe: z.array(Condition).default([{ feature: "volume_h1_usd", op: ">=", value: 2000 }]),
  when: z.array(Condition).default([]),
  exit: ExitSchema.default({ mode: "window" }),
});
export type Rule = z.infer<typeof RuleSchema> & { file: string; sha: string };

/** All conditions hold. An unknown value (null) fails: a rule never buys on missing data. */
export function passes(conditions: Condition[], p: Point): boolean {
  return conditions.every((c) => {
    const v = p.f[c.feature];
    if (v === null) return false;
    switch (c.op) {
      case ">=":
        return v >= c.value;
      case "<=":
        return v <= c.value;
      case ">":
        return v > c.value;
      case "<":
        return v < c.value;
      case "=":
        return v === c.value;
    }
  });
}

/** Reads and checks every rule file in `dir` (or only the ids given). A bad file stops the run with its name. */
export function loadRules(dir: string, only: string[] = []): Rule[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".")).sort();
  const rules = files.map((file) => {
    const text = readFileSync(join(dir, file), "utf8");
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (err) {
      throw new Error(`lab rule ${file} is not valid JSON: ${String(err)}`);
    }
    const parsed = RuleSchema.safeParse(json);
    if (!parsed.success) throw new Error(`lab rule ${file} is not valid: ${parsed.error.message}`);
    return { ...parsed.data, file, sha: createHash("sha256").update(text).digest("hex").slice(0, 12) };
  });
  const ids = new Set(rules.map((r) => r.id));
  if (ids.size !== rules.length) throw new Error("two lab rules share an id: every rule needs its own");
  const missing = only.filter((id) => !ids.has(id));
  if (missing.length > 0) throw new Error(`no lab rule with id ${missing.join(", ")} in ${dir}`);
  return only.length === 0 ? rules : rules.filter((r) => only.includes(r.id));
}
