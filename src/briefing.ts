import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import type { Texts } from "./i18n/es.ts";
import type { GroupStats } from "./sim/metrics.ts";
import { computeComparisons, computeStrategies, strategyParams } from "./sim/metrics.ts";
import { STRATEGY_IDS, type StrategyStats } from "./sim/strategies.ts";
import type { PricePoint } from "./sim/tracker.ts";
import { performance } from "./sim/tracker.ts";
import { fetchMarkets, fetchSolPrice } from "./sources/dexscreener.ts";
import { featureInfo, featureValue, qualityWords } from "./learning/labels.ts";
import { createLearning, MIN_QUALITY, MIN_STARS_MODEL, type LearningReport } from "./learning/train.ts";
import { escapeHtml } from "./telegram/messages.ts";

// Phase 7: daily briefing (also the bot's daily heartbeat, improvement 14) and daily market
// context (improvement 8). Sections are chosen in config.yaml.

const HOUR = 3600_000;
const LAST_DAY_KEY = "briefing_last_day";

function localParts(date: Date, timezone: string): { day: string; time: string } {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  return { day, time };
}

export function formatPct(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "—";
  const r = Math.round(n);
  return r > 0 ? `+${r} %` : `${r} %`.replace("-", "−");
}

const share = (n: number | undefined): string => (n === undefined ? "—" : `${Math.round(n)} %`);

function statsLine(label: string, s: GroupStats, t: Texts): string {
  if (s.n === 0) return t.statsEmpty(label);
  const line = t.statsLine(label, s.n, formatPct(s.medianPeakPct), share(s.reached50Pct), share(s.reached100Pct),
    formatPct(s.meanHorizonPnlPct));
  return s.n < 30 ? `${line} · ${t.fewData}` : line;
}

const usd = (v: number): string => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)} $`;

function strategyLine(label: string, s: StrategyStats, t: Texts): string {
  if (s.bought === 0) return t.stratNoBuys(label, s.watches);
  const open = s.open > 0 ? t.stratOpen(s.open, usd(s.openPnlUsd)) : "";
  if (s.closed === 0) return [t.stratNoneClosed(label, s.bought, s.watches), open].filter(Boolean).join(" · ");
  const line = t.stratLine(label, s.bought, s.watches, s.closed, s.takeProfit, s.stopLoss, s.timeExit,
    formatPct(s.meanReturnPct), share(s.winRatePct), usd(s.pnlUsd));
  return [line, open, s.closed < 30 ? t.fewData : ""].filter(Boolean).join(" · ");
}

function pointsFor(db: Db, addresses: string[]): Map<string, PricePoint[]> {
  return new Map([...new Set(addresses)].map((a) => [a, db.pricePoints(a)]));
}

function starsSection(report: LearningReport | null, t: Texts): string {
  const out = [t.starsTitle];
  if (report === null || report.note === "no_stars") return [...out, t.starsNone].join("\n");
  if (report.quality === null && report.note === "few_stars") return [...out, t.starsFew(report.stars, MIN_STARS_MODEL)].join("\n");
  if (report.note === "few_others") return [...out, t.starsFewOthers].join("\n");
  out.push(t.starsModel(report.stars, report.others, qualityWords(report.quality), report.note === null));
  const traits = report.traits.slice(0, 4).map((tr) => {
    const info = featureInfo(tr.feature);
    return `${escapeHtml(info.label)} (${featureValue(info.unit, tr.stars)} vs ${featureValue(info.unit, tr.others)})`;
  });
  if ((report.quality ?? 0) < MIN_QUALITY) out.push(t.starsNoPattern);
  else if (traits.length > 0) out.push(t.starsTraits(traits.join(", ")));
  if (report.reality !== null) {
    const g = (s: GroupStats): string => (s.n === 0 ? "sin datos" : `${share(s.reached50Pct)} llegan a +50 % (n=${s.n}${s.n < 30 ? `, ${t.fewData}` : ""})`);
    out.push(t.starsReality(g(report.reality.high), g(report.reality.low)));
  }
  if (report.suggested !== null) out.push(t.starsSuggested);
  return out.join("\n");
}

export async function buildBriefing(config: Config, db: Db, t: Texts, startedAt: Date, now = new Date()): Promise<string> {
  const sections = new Set(config.briefing.sections);
  const since = new Date(now.getTime() - 24 * HOUR);
  const out = [t.briefingTitle(new Intl.DateTimeFormat("es-ES", { timeZone: config.timezone, weekday: "long", day: "numeric", month: "short" }).format(now))];
  const f = db.funnel(since);

  if (sections.has("funnel")) out.push(t.briefingFunnel(f));

  if (sections.has("buys")) {
    const chosen = db.buys(1000, false);
    const points = pointsFor(db, chosen.map((b) => b.token_address));
    const perfs = chosen.map((b) => ({
      b,
      p: performance(b.entry_price, b.size_usd, Date.parse(b.bought_at), points.get(b.token_address) ?? [], now.getTime(), Infinity),
    }));
    const invested = perfs.reduce((s, x) => s + x.b.size_usd, 0);
    const value = perfs.reduce((s, x) => s + x.b.size_usd * (1 + (x.p.pnlPct ?? 0) / 100), 0);
    const ranked = perfs.filter((x) => x.p.pnlPct !== undefined).sort((a, b) => (b.p.pnlPct ?? 0) - (a.p.pnlPct ?? 0));
    const name = (x: (typeof perfs)[number] | undefined): string =>
      x === undefined ? "—" : `$${escapeHtml(x.b.symbol ?? x.b.token_address.slice(0, 6))} ${formatPct(x.p.pnlPct)}`;
    out.push(
      t.briefingBuys(f, chosen.length, invested, value, formatPct(invested > 0 ? (value / invested - 1) * 100 : undefined),
        name(ranked[0]), name(ranked.at(-1))),
    );
  }

  if (sections.has("strategies")) {
    const rows = db.watchRows();
    const snaps = new Map([...new Set(rows.map((r) => r.token_address))].map((a) => [a, db.entrySnapshots(a)]));
    const s = computeStrategies(rows, snaps, now.getTime(), strategyParams(config));
    const p = config.strategies;
    out.push([
      t.stratTitle(config.simulation.buy_usd, p.take_profit_pct, p.stop_loss_pct, p.max_hold_hours),
      ...STRATEGY_IDS.map((id) => strategyLine(t.strategyName(id, p.limit_drop_pct), s[id], t)),
    ].join("\n"));
  }

  if (sections.has("comparisons")) {
    const rows = db.watchRows();
    const c = computeComparisons(rows, pointsFor(db, rows.map((r) => r.token_address)), now.getTime(),
      config.briefing.horizon_hours * HOUR, config.entry.fee_pct);
    out.push([
      t.compTitle(config.briefing.horizon_hours),
      `<i>${t.compAlgorithm}</i>`,
      statsLine(t.groupChosen, c.algorithm.chosen, t),
      statsLine(t.groupSecondThird, c.algorithm.secondThird, t),
      statsLine(t.groupRandomPeer, c.algorithm.randomPeer, t),
      statsLine(t.groupRest, c.algorithm.rest, t),
      `<i>${t.compRule}</i>`,
      statsLine(t.groupAtProposal, c.rule.atProposal, t),
      `${statsLine(t.groupWithRule, c.rule.withRule, t)} · ${t.boughtOf(c.rule.bought, c.rule.closed)}`,
      statsLine(t.groupNotBought, c.rule.notBoughtByRule, t),
      `<i>${t.compMinScore(config.proposals.min_score)}</i>`,
      statsLine(t.groupChosenAtProposal, c.minScore.chosen, t),
      statsLine(t.groupBestSkipped, c.minScore.bestOfSkippedBlocks, t),
      `<i>${t.compWhales}</i>`,
      statsLine(t.groupWhalesExited, c.whales.exited, t),
      statsLine(t.groupWhalesStayed, c.whales.stayed, t),
    ].join("\n"));
  }

  if (sections.has("stars")) out.push(starsSection(createLearning(db, () => config).latest().report, t));

  if (sections.has("market")) {
    try {
      const sol = await fetchSolPrice();
      out.push(t.briefingMarket(sol.priceUsd.toFixed(2), formatPct(sol.change24hPct), f.migrations));
    } catch (err) {
      console.error("[briefing] SOL price unavailable:", err);
      out.push(t.briefingMarket("—", "—", f.migrations));
    }
  }

  if (sections.has("health")) {
    const e = db.eventCounts(since);
    const uptimeH = Math.floor((now.getTime() - startedAt.getTime()) / HOUR);
    out.push(t.briefingHealth(uptimeH, e["source_down"] ?? 0, e["source_error"] ?? 0));
  }

  return out.join("\n\n");
}

/** Once a day: refresh prices of old buys, save the market context, send the briefing. */
export function startBriefing(config: Config, db: Db, t: Texts, startedAt: Date, send: (html: string) => Promise<unknown>) {
  let running = false;

  async function runDaily(day: string): Promise<void> {
    const now = new Date();
    // Buys past the 5-min tracking window get one price a day for their PnL.
    const old = db.oldBuyTokens(new Date(now.getTime() - config.tracking.intensive_hours * HOUR));
    if (old.length > 0) {
      const markets = await fetchMarkets(old);
      for (const [address, m] of markets) {
        if (m.priceUsd !== undefined) db.saveCheck(address, m, { ...m, priceUsd: m.priceUsd }, now);
      }
    }

    const f = db.funnel(new Date(now.getTime() - 24 * HOUR));
    let sol: { priceUsd: number; change24hPct: number | undefined } | undefined;
    try {
      sol = await fetchSolPrice();
    } catch (err) {
      console.error("[briefing] SOL price unavailable for the market context:", err);
    }
    db.saveMarketContext(day, sol?.priceUsd ?? null, f.migrations, { solChange24hPct: sol?.change24hPct, funnel: f });

    // The daily self-improvement: retrain on the stars, so the briefing shows today's lesson.
    try {
      createLearning(db, () => config).run("daily", now);
    } catch (err) {
      console.error("[briefing] daily training on the stars failed, the briefing goes without it:", err);
    }

    await send(await buildBriefing(config, db, t, startedAt, now));
    db.setState(LAST_DAY_KEY, day);
    console.log(`[briefing] sent for ${day}`);
  }

  // Checked every 30 s against local time: survives DST changes, and if the bot was off at the
  // briefing time it sends that day's briefing as soon as it starts.
  const timer = setInterval(() => {
    if (running) return;
    const { day, time } = localParts(new Date(), config.timezone);
    if (time < config.briefing.time || db.getState(LAST_DAY_KEY) === day) return;
    running = true;
    runDaily(day)
      .catch((err: unknown) => console.error("[briefing] daily run failed, will retry in 30 s:", err))
      .finally(() => {
        running = false;
      });
  }, 30_000);

  return {
    stop(): void {
      clearInterval(timer);
    },
  };
}
