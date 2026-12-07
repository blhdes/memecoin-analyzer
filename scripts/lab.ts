// The lab (2026-12-08): judges rules on EVERY migration, not only the bot's picks, against random
// tokens of the same age. Read-only: it never writes to the database, never touches config.yaml,
// executor.json or the test week. Each run is appended to data/lab-runs.jsonl, so the number of
// variants tried is always visible.
//
//   node scripts/lab.ts                      every rule in lab/rules/
//   node scripts/lab.ts mas-ventas-30-60     only these rule ids
//   node scripts/lab.ts --official           the live simulator's buys vs random tokens of the same age
//   node scripts/lab.ts --blocks             chosen vs the rest of each proposal block (3, 6, 24 h)
//   --since 2026-12-08 --until 2026-12-15    period, by migration time (default: everything)
//   --size 30                                buy size in $ (default config's simulation.buy_usd; the fixed
//                                            priority fee weighs less on bigger buys)
import { appendFileSync, mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.ts";
import { strategyParams } from "../src/sim/metrics.ts";
import { AGES_MIN, buildPoints, pointAt, type Point } from "../src/lab/points.ts";
import { loadRules, type Rule } from "../src/lab/rules.ts";
import { loadBlocks, loadGaps, loadSimBuys, loadTokens } from "../src/lab/load.ts";
import { baselineByAge, baselineCount, edgeInterval, matchedBaseline, ruleTrades, stats, tradeAt, type LabTrade } from "../src/lab/replay.ts";
import { BLOCK_HORIZONS_H, blockResults, withinBlockSpearman, type CandidateResult } from "../src/lab/blocks.ts";
import { day, edgeLine, fmt, statsLine, when } from "../src/lab/report.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const since = flag("--since") ?? "2000-01-01";
const until = flag("--until") ?? "2100-01-01";
const sizeArg = flag("--size");
const valueArgs = new Set([flag("--since"), flag("--until"), sizeArg]);
const ids = args.filter((a) => !a.startsWith("--") && !valueArgs.has(a));

const config = loadConfig();
const db = new DatabaseSync(config.database.path, { readOnly: true });
const size = sizeArg === undefined ? config.simulation.buy_usd : Number(sizeArg);
if (!Number.isFinite(size) || size <= 0) throw new Error(`--size must be a positive number of dollars, got "${sizeArg ?? ""}"`);
// Same costs as the simulator (simFeePct), for the chosen size: % fees + the fixed priority fee as a share of the buy.
const params = { ...strategyParams(config), size_usd: size, fee_pct: config.entry.fee_pct + (config.entry.priority_fee_usd / size) * 100 };
const now = Date.now();
const tokens = loadTokens(db, since, until);
const gaps = loadGaps(db);
const points = buildPoints(tokens, config.detection.dead_liquidity_usd);
const withBirth = tokens.filter((t) => (t.birth?.secondsToGraduate ?? null) !== null).length;
console.log(`Laboratorio · ${tokens.length} tokens (${withBirth} con partida de nacimiento) · ${points.length} puntos · compras de ${size} $ · costes ${params.fee_pct.toFixed(1).replace(".", ",")} % por lado + impacto`);

const runs: object[] = [];

if (args.includes("--official")) official();
else if (args.includes("--blocks")) blocks();
else for (const rule of loadRules("lab/rules", ids)) judge(rule);

if (runs.length > 0) {
  mkdirSync("data", { recursive: true });
  appendFileSync("data/lab-runs.jsonl", runs.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
db.close();

function judge(rule: Rule): void {
  const frozen = Date.parse(rule.frozen_at);
  const exitText = rule.exit.mode === "window" ? `ventana ${params.window_hours} h (la oficial)` : `${rule.exit.mode} ${rule.exit.hours ?? ""}`.trim();
  console.log(`\n■ ${rule.id} · ${rule.description}`);
  console.log(`  congelada ${when(frozen)} · edades ${rule.ages_min.join(", ")} min · salida ${exitText}`);
  const result: Record<string, unknown> = { at: new Date(now).toISOString(), rule: rule.id, sha: rule.sha, since, until, sizeUsd: size };
  for (const [label, key, keep] of [
    ["Prueba real (migrados tras congelar)", "out", (p: Point) => p.token.migratedAt > frozen],
    ["Desarrollo (antes de congelar)", "dev", (p: Point) => p.token.migratedAt <= frozen],
  ] as const) {
    const pts = points.filter(keep);
    const trades = ruleTrades(rule, pts, params, gaps, now);
    const byAge = baselineByAge(rule, pts, params, gaps, now);
    const ruleStats = stats(trades.map((t) => t.returnPct));
    const baseStats = stats(matchedBaseline(trades, byAge));
    console.log(`  ${label}`);
    console.log(statsLine("la regla", ruleStats));
    console.log(statsLine("azar de la misma edad", baseStats, baselineCount(trades, byAge)));
    const interval = edgeInterval(trades, byAge);
    const edge = edgeLine(ruleStats, baseStats, interval);
    if (edge !== "") console.log(edge);
    if (trades.length > 0) console.log(`  por día: ${byDay(trades)}`);
    result[key] = { rule: ruleStats, random: baseStats, randomBuys: baselineCount(trades, byAge), interval };
  }
  runs.push(result);
}

function byDay(trades: LabTrade[]): string {
  const days = new Map<string, number[]>();
  for (const t of trades) days.set(day(t.point.at), [...(days.get(day(t.point.at)) ?? []), t.returnPct]);
  return [...days].map(([d, r]) => `${d.slice(5)} n=${r.length} ${fmt(stats(r)?.mean)}`).join(" · ");
}

/** The live buys (official entry rule) with the official exit, vs random tokens of the nearest age. */
function official(): void {
  const byAddress = new Map(tokens.map((t) => [t.address, t]));
  const nearestAge = (min: number): number => AGES_MIN.reduce((a, b) => (Math.abs(b - min) < Math.abs(a - min) ? b : a));
  const exit = { mode: "window" as const };
  const universe = points.filter((p) => (p.f.volume_h1_usd ?? 0) >= 2000);
  for (const kind of ["chosen", "control"] as const) {
    const own: LabTrade[] = [];
    for (const b of loadSimBuys(db, since, until).filter((x) => x.kind === kind)) {
      const t = byAddress.get(b.address);
      if (t === undefined) continue;
      const pt = pointAt(t, b.boughtAt, nearestAge((b.boughtAt - t.migratedAt) / 60_000), b.marketPrice, b.liquidity);
      if (pt === null) continue;
      const trade = tradeAt(pt, exit, params, gaps, now);
      if (trade !== null) own.push(trade);
    }
    const byAge = new Map<number, number[]>();
    for (const p of universe) {
      const tr = tradeAt(p, exit, params, gaps, now);
      if (tr !== null) byAge.set(p.ageMin, [...(byAge.get(p.ageMin) ?? []), tr.returnPct]);
    }
    const ruleStats = stats(own.map((t) => t.returnPct));
    const baseStats = stats(matchedBaseline(own, byAge));
    console.log(`\n■ Compras de la regla oficial · ${kind === "chosen" ? "elegidos" : "control (compañeros de bloque)"} · salida ventana ${params.window_hours} h`);
    console.log(`  edades al comprar (min): ${own.map((t) => t.point.ageMin).sort((a, b) => a - b).join(", ") || "—"}`);
    console.log(statsLine("compras de la regla", ruleStats));
    console.log(statsLine("azar de la misma edad (activos)", baseStats, baselineCount(own, byAge)));
    const edge = edgeLine(ruleStats, baseStats, edgeInterval(own, byAge));
    if (edge !== "") console.log(edge);
    runs.push({ at: new Date(now).toISOString(), report: "official", kind, since, until, rule: ruleStats, random: baseStats });
  }
}

/** Chosen vs the rest of each block, and whether the score (and each of its parts) orders anything. */
function blocks(): void {
  const results = blockResults(loadBlocks(db, since, until), new Map(tokens.map((t) => [t.address, t])), now);
  const groups: [string, (r: CandidateResult) => boolean][] = [
    ["elegido (1.º, bloque enviado)", (r) => r.sent && r.rank === 1],
    ["2.º y 3.º del bloque enviado", (r) => r.sent && (r.rank === 2 || r.rank === 3)],
    ["4.º o peor del bloque enviado", (r) => r.sent && r.rank >= 4],
    ["bloques sin envío (todos)", (r) => !r.sent],
  ];
  console.log("\n■ Elegidos frente al resto del bloque · precio al cerrar el bloque → precio después (sin costes ni salida)");
  for (const h of BLOCK_HORIZONS_H) {
    console.log(`  a ${h} h`);
    for (const [label, keep] of groups) console.log(statsLine(label, stats(results.filter(keep).flatMap((r) => known(r.ret[h])))));
  }
  console.log("  máximo en 24 h");
  for (const [label, keep] of groups) console.log(statsLine(label, stats(results.filter(keep).flatMap((r) => (r.peakPct === null ? [] : [r.peakPct])))));
  console.log("\n  ¿Ordena la puntuación? Spearman dentro de cada bloque (+1 = ordena bien, 0 = nada, −1 = al revés)");
  const partNames = [...new Set(results.flatMap((r) => Object.keys(r.parts ?? {})))].sort();
  for (const h of BLOCK_HORIZONS_H) {
    const cells = [`puntuación ${rho(withinBlockSpearman(results, h, (r) => r.score))}`];
    for (const part of partNames) cells.push(`${part} ${rho(withinBlockSpearman(results, h, (r) => (r.parts === null ? null : (r.parts[part] ?? 0))))}`);
    console.log(`  a ${h} h: ${cells.join(" · ")}`);
  }
  runs.push({ at: new Date(now).toISOString(), report: "blocks", since, until, candidates: results.length });
}

function known(v: number | null | undefined): number[] {
  return v === null || v === undefined ? [] : [v];
}

function rho(r: { rho: number | null; n: number }): string {
  return r.rho === null ? `— (n=${r.n})` : `${r.rho >= 0 ? "+" : "−"}${Math.abs(r.rho).toFixed(2).replace(".", ",")} (n=${r.n})`;
}
