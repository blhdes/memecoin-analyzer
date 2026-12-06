import { NarrativeSchema } from "../analysis/narrative.ts";
import type { SecurityResult } from "../analysis/security.ts";
import type { TokenView, WaitingEntry } from "../db.ts";
import type { EntryCheck } from "../sim/entry.ts";
import type { ManualTrade } from "../sim/manual.ts";
import type { Texts } from "../i18n/es.ts";

// Telegram HTML messages. Everything that comes from a token creator is escaped.

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function formatUsd(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M $`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k $`;
  return `${Math.round(n)} $`;
}

// Which score parts belong to which group in the message.
const GROUPS = {
  security: ["dex_paid", "insiders", "creator_holds"],
  market: ["liquidity", "buy_pressure", "holders", "wash_trading"],
  narrative: ["coherent_story", "claims_utility", "other_chain", "impersonation", "copy"],
} as const;

function signed(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return rounded > 0 ? `+${rounded}` : `${rounded}`.replace("-", "−");
}

function scoreLines(parts: Record<string, number>, t: Texts): string[] {
  return (Object.keys(GROUPS) as (keyof typeof GROUPS)[]).flatMap((group) => {
    const items = GROUPS[group].filter((k) => parts[k] !== undefined);
    if (items.length === 0) return [];
    const total = items.reduce((sum, k) => sum + (parts[k] ?? 0), 0);
    const detail = items.map((k) => `${t.scoreParts[k]} ${signed(parts[k] ?? 0)}`).join(", ");
    return [`<b>${t.scoreGroups[group]}</b> ${signed(total)}: ${detail}`];
  });
}

function timeIn(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("es-ES", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );
}

function shortName(v: TokenView): string {
  return escapeHtml(v.symbol ?? `${v.address.slice(0, 6)}…`);
}

export function formatProposal(v: TokenView, block: { start: string; end: string }, timezone: string, t: Texts): string {
  const narrative = NarrativeSchema.safeParse(JSON.parse(v.narrative_json));
  const security = JSON.parse(v.security_json) as SecurityResult;
  const parts = JSON.parse(v.score_json ?? "{}") as Record<string, number>;
  const name = v.name !== null && v.name !== v.symbol ? ` · ${escapeHtml(v.name)}` : "";

  const lines = [
    `🎯 <b>$${shortName(v)}</b>${name}`,
    `${t.points(v.score)} · ${t.block(timeIn(block.start, timezone), timeIn(block.end, timezone))}`,
    "",
  ];
  if (narrative.success) lines.push(`<i>${escapeHtml(narrative.data.summary_es)}</i>`, "");
  lines.push(...scoreLines(parts, t), "");

  const risks: string[] = [];
  if (narrative.success && !["", "ninguna", "none"].includes(narrative.data.red_flags_es.trim().toLowerCase())) {
    risks.push(escapeHtml(narrative.data.red_flags_es));
  }
  const rug = security.signals.risks.map((r) => t.rugRisks[r.name] ?? r.name);
  if (rug.length > 0) risks.push(`RugCheck: ${escapeHtml(rug.join(", "))}`);
  if (security.signals.insiders > 0) risks.push(t.insiders(security.signals.insiders));
  if (risks.length > 0) lines.push(`⚠️ ${risks.join(" · ")}`, "");

  const market: string[] = [];
  if (v.liquidity_usd !== null) market.push(`${t.liq} ${formatUsd(v.liquidity_usd)}`);
  if (v.market_cap_usd !== null) market.push(`${t.mcap} ${formatUsd(v.market_cap_usd)}`);
  if (v.volume_h1_usd !== null) market.push(`${t.vol1h} ${formatUsd(v.volume_h1_usd)}`);
  if (v.buys_h1 !== null && v.sells_h1 !== null) market.push(t.buysSells(v.buys_h1, v.sells_h1));
  if (security.signals.holders !== undefined) market.push(t.holders(security.signals.holders));
  if (v.migrated_at !== null) market.push(t.migratedAgo(Math.floor((Date.now() - Date.parse(v.migrated_at)) / 60_000)));
  lines.push(`📊 ${market.join(" · ")}`);
  lines.push(v.dex_paid_at !== null ? t.dexPaid(timeIn(v.dex_paid_at, timezone)) : t.dexUnpaid, "");

  lines.push(`<code>${escapeHtml(v.address)}</code>`);
  const links = [`<a href="https://rugcheck.xyz/tokens/${escapeHtml(v.address)}">RugCheck</a>`];
  if (v.dex_url !== null) links.unshift(`<a href="${escapeHtml(v.dex_url)}">DexScreener</a>`);
  lines.push(links.join(" · "));
  return lines.join("\n");
}

export function formatTop(views: TokenView[], t: Texts): string {
  if (views.length === 0) return t.topEmpty;
  const rows = views.map((v, i) => {
    const narrative = NarrativeSchema.safeParse(JSON.parse(v.narrative_json));
    const label = v.dex_url !== null ? `<a href="${escapeHtml(v.dex_url)}">${shortName(v)}</a>` : shortName(v);
    const flags = `${v.dex_paid_at !== null ? "💰" : ""}${v.sent_at !== null ? "✉️" : ""}`;
    const theme = narrative.success ? ` · ${escapeHtml(narrative.data.theme_detail)}` : "";
    return `${i + 1}. ${t.points(v.score)} · ${label}${flags}${theme}`;
  });
  return `${t.topTitle}\n\n${rows.join("\n")}\n\n<i>${t.topLegend}</i>`;
}

/** Memecoin prices can be 0.0000001 $: show 3 significant digits without scientific notation. */
export function formatPrice(n: number): string {
  if (n <= 0 || !Number.isFinite(n)) return "0 $";
  const decimals = Math.min(18, Math.max(2, -Math.floor(Math.log10(n)) + 2));
  return `${n.toFixed(decimals)} $`;
}

export function formatSimBuy(
  watch: WaitingEntry,
  marketPrice: number,
  fill: { price: number; impactPct: number },
  sizeUsd: number,
  feePct: number,
  check: EntryCheck,
  now: Date,
  t: Texts,
): string {
  const name = escapeHtml(watch.symbol ?? `${watch.token_address.slice(0, 6)}…`);
  const waited = Math.round((now.getTime() - Date.parse(watch.started_at)) / 60_000);
  const d = check.details;
  const lines = [
    `🛒 <b>${t.simBuyTitle}</b> · $${name}`,
    t.simBuyFill(sizeUsd, formatPrice(fill.price), formatPrice(marketPrice), feePct, Math.round(fill.impactPct * 100) / 100),
    t.simBuyWhy(waited, Math.round(d.dropFromPeakPct), Math.round(d.rangePct), Math.round(d.buyShare * 100)),
    "",
    `<code>${escapeHtml(watch.token_address)}</code>`,
  ];
  if (watch.dex_url !== null) lines.push(`<a href="${escapeHtml(watch.dex_url)}">DexScreener</a>`);
  return lines.join("\n");
}

/** A "buy if it drops to…" order from the panel's manual simulator just filled. */
export function formatManualFill(trade: ManualTrade, symbol: string | null, t: Texts): string {
  const name = escapeHtml(symbol ?? `${trade.address.slice(0, 6)}…`);
  return [
    `🧪 <b>${t.manualFillTitle}</b> · $${name}`,
    t.manualFill(trade.sizeUsd, formatPrice(trade.entryPrice ?? 0), formatPrice(trade.limitPrice ?? 0)),
    t.manualNotOfficial,
  ].join("\n");
}
