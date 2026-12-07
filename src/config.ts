import { existsSync, readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be HH:MM (24h)");

export const ConfigSchema = z.object({
  language: z.enum(["es", "en"]),
  timezone: z.string().min(1),
  proposals: z.object({
    interval_minutes: z.number().int().min(5).max(24 * 60),
    min_score: z.number().min(0).max(100),
  }),
  simulation: z.object({
    buy_usd: z.number().min(1).max(10),
    max_buys_per_block: z.number().int().min(1).max(30),
    // Start of the current frozen test week ("Prueba" in the panel): results are judged from here.
    trial_since: z.string().refine((s) => Number.isFinite(Date.parse(s)), "must be a date, e.g. 2026-12-07T16:00:00Z"),
  }),
  detection: z.object({
    first_check_minutes: z.number().int().min(1).max(60),
    check_minutes: z.number().int().min(1).max(60),
    dead_liquidity_usd: z.number().min(0),
  }),
  entry: z.object({
    max_wait_hours: z.number().min(0.5).max(48),
    window_minutes: z.number().int().min(10).max(240),
    min_drop_from_peak_pct: z.number().min(0).max(100),
    max_range_pct: z.number().min(0),
    min_buy_share: z.number().min(0).max(1),
    max_liquidity_drop_pct: z.number().min(0).max(100),
    max_holder_sell_pct: z.number().min(0).max(100),
    fee_pct: z.number().min(0).max(10),
    priority_fee_usd: z.number().min(0).max(5),
  }),
  strategies: z.object({
    take_profit_pct: z.number().min(5).max(1000),
    stop_loss_pct: z.number().min(5).max(95),
    max_hold_hours: z.number().min(1).max(168),
    ladder_1_pct: z.number().min(5).max(1000),
    ladder_1_sell_pct: z.number().min(0).max(100),
    ladder_2_pct: z.number().min(5).max(5000),
    ladder_2_sell_pct: z.number().min(0).max(100),
    ladder_3_pct: z.number().min(5).max(5000),
    window_hours: z.number().min(0.5).max(24),
    window_target_hours: z.number().min(0).max(24),
    window_1_pct: z.number().min(5).max(5000),
    window_1_sell_pct: z.number().min(0).max(100),
    window_2_pct: z.number().min(5).max(5000),
    window_trail_pct: z.number().min(1).max(90),
  }),
  watchlist: z.object({
    window_hours: z.number().int().min(1).max(168),
    traction_growth: z.number().min(0).max(10),
  }),
  tracking: z.object({
    snapshot_minutes: z.number().int().min(1).max(60),
    intensive_hours: z.number().int().min(1).max(168),
  }),
  briefing: z.object({
    time: hhmm,
    horizon_hours: z.number().int().min(1).max(168),
    sections: z.array(z.enum(["funnel", "buys", "strategies", "comparisons", "stars", "market", "health"])).min(1),
  }),
  security: z.object({
    max_top_holder_pct: z.number().min(0).max(100),
    max_top10_pct: z.number().min(0).max(100),
    min_lp_locked_pct: z.number().min(0).max(100),
  }),
  filters: z.object({
    min_liquidity_usd: z.number().min(0),
    max_age_hours: z.number().int().min(1),
  }),
  llm: z.object({
    host: z.url(),
    model: z.string().min(1),
    keep_alive_minutes: z.number().int().min(0).max(24 * 60),
  }),
  score: z.object({
    base: z.number(),
    dex_paid: z.number(),
    liquidity: z.number(),
    liquidity_full_usd: z.number().positive(),
    buy_pressure: z.number(),
    holders: z.number(),
    holders_full: z.number().positive(),
    coherent_story: z.number(),
    insiders: z.number(),
    creator_holds: z.number(),
    wash_trading: z.number(),
    wash_avg_trade_usd: z.number().min(0),
    copy: z.number(),
    other_chain: z.number(),
    impersonation: z.number(),
    claims_utility: z.number(),
  }),
  alerts: z.object({
    after_failures: z.number().int().min(1).max(20),
    pumpportal_down_minutes: z.number().int().min(1).max(120),
  }),
  database: z.object({
    path: z.string().min(1),
  }),
});

const EnvSchema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().regex(/^\d+:[\w-]+$/, "looks wrong, copy it again from @BotFather"),
  // Empty on first run: the bot then only answers with the sender's chat id.
  TELEGRAM_CHAT_ID: z
    .string()
    .optional()
    .transform((v) => (v ? Number(v) : undefined))
    .pipe(z.number().int().optional()),
});

export type Config = z.infer<typeof ConfigSchema>;

/**
 * Simulated cost per side, in % of the buy: the percentage fees plus the fixed Solana priority fee
 * (a set amount per transaction, so it weighs more on small buys). Used for every simulated buy and
 * sell, so the simulator matches what a real 0.1 SOL trade would pay.
 */
export function simFeePct(config: Config): number {
  return config.entry.fee_pct + (config.entry.priority_fee_usd / config.simulation.buy_usd) * 100;
}
export type Env = z.infer<typeof EnvSchema>;

export function loadConfig(path = "config.yaml"): Config {
  if (!existsSync(path)) throw new Error(`Config file not found: ${path}`);
  const result = ConfigSchema.safeParse(parse(readFileSync(path, "utf8")));
  if (!result.success) {
    throw new Error(`Invalid ${path}:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function loadEnv(path = ".env"): Env {
  if (existsSync(path)) process.loadEnvFile(path);
  const result = EnvSchema.safeParse(process.env);
  if (!result.success) {
    throw new Error(`Invalid environment (${path}):\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
