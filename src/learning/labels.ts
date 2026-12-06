// The learner's signals in Spanish, with how to show their values. No imports: used by the
// briefing (server) and by the panel (browser) alike.

export type FeatureUnit = "share" | "usd" | "int" | "pct" | "hours" | "score";
export type FeatureInfo = { label: string; unit: FeatureUnit };

const THEME_NAMES: Record<string, string> = {
  animal: "animales",
  meme_culture: "cultura meme",
  political: "política",
  celebrity_person: "famosos",
  ai_tech: "IA y tecnología",
  utility_project: "proyecto con utilidad",
  news_event: "noticias",
  holiday_season: "fechas señaladas",
  crypto_insider: "jerga cripto",
  other: "otros",
};

const INFO: Record<string, FeatureInfo> = {
  dex_paid: { label: "DEX pagado", unit: "share" },
  liquidity: { label: "liquidez", unit: "usd" },
  buy_pressure: { label: "compras en la última hora", unit: "pct" },
  holders: { label: "holders", unit: "int" },
  coherent_story: { label: "historia coherente", unit: "share" },
  insiders: { label: "carteras conectadas (insiders)", unit: "int" },
  creator_holds: { label: "el creador aún tiene", unit: "share" },
  wash_trading: { label: "volumen falso", unit: "share" },
  copy: { label: "copia de otro ticker", unit: "share" },
  other_chain: { label: "dice ser de otra cadena", unit: "share" },
  impersonation: { label: "suplanta a alguien", unit: "share" },
  claims_utility: { label: "promete utilidad", unit: "share" },
  top10: { label: "top 10 de holders", unit: "pct" },
  top_holder: { label: "mayor holder", unit: "pct" },
  rugcheck_risk: { label: "riesgo según RugCheck", unit: "score" },
  has_website: { label: "tiene web", unit: "share" },
  has_twitter: { label: "tiene X", unit: "share" },
  has_telegram: { label: "tiene Telegram", unit: "share" },
  market_cap: { label: "market cap", unit: "usd" },
  age: { label: "horas desde la migración", unit: "hours" },
};

export function featureInfo(feature: string): FeatureInfo {
  if (feature.startsWith("theme_")) return { label: `tema: ${THEME_NAMES[feature.slice(6)] ?? feature.slice(6)}`, unit: "share" };
  return INFO[feature] ?? { label: feature, unit: "score" };
}

/** A value in its own units, short (for "tus estrellas X · el resto Y"). */
export function featureValue(unit: FeatureUnit, v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "·";
  const n = (x: number, digits = 0): string => x.toLocaleString("es-ES", { maximumFractionDigits: digits });
  switch (unit) {
    case "share":
      return `${n(v * 100)} %`;
    case "pct":
      return `${n(v)} %`;
    case "usd":
      return v >= 1_000_000 ? `${n(v / 1_000_000, 1)} M$` : v >= 1000 ? `${n(v / 1000)} k$` : `${n(v)} $`;
    case "hours":
      return `${n(v, 1)} h`;
    case "int":
    case "score":
      return n(v);
  }
}

/** The model's quality (cross-validated AUC) in words. */
export function qualityWords(auc: number | null): string {
  if (auc === null) return "sin medir";
  if (auc < 0.6) return "como tirar una moneda";
  if (auc < 0.7) return "algo mejor que el azar";
  if (auc < 0.8) return "distingue bastante";
  return "distingue bien";
}
