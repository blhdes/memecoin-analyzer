import type { FeedItem } from "./api.ts";
import { int, money, pct, price, usd } from "./format.ts";

// Turns one logged event into the feed's words: a label, its tone, a sentence and a detail line.

export type Tone = "mute" | "up" | "down" | "accent";
export type Described = { label: string; tone: Tone; text: string; meta: string | null };

const REASONS: Record<string, (d: Record<string, unknown>) => string> = {
  rugged: () => "RugCheck lo marca como rug",
  mint_authority: () => "el creador aún puede crear más tokens",
  freeze_authority: () => "el creador puede congelar carteras",
  lp_unlocked: () => "la liquidez no está bloqueada",
  creator_rug_history: () => "el creador tiene rugs anteriores",
  top_holder: (d) => `un solo holder tiene el ${pct(num(d.topHolderPct), false)}`,
  top10: (d) => `el top 10 tiene el ${pct(num(d.top10Pct), false)}`,
};
const CANDIDATE: Record<string, string> = {
  new: "Nuevo candidato: supera los filtros de mercado.",
  traction: "Candidato por tracción: vuelve a moverse.",
  dex_paid: "Candidato porque ha pagado el perfil de DexScreener.",
};
const SOURCES: Record<string, string> = { pumpportal: "PumpPortal", market: "DexScreener", rugcheck: "RugCheck", ollama: "la IA local" };

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const join = (parts: (string | null | false)[]): string | null => {
  const kept = parts.filter((p): p is string => typeof p === "string" && p.length > 0);
  return kept.length > 0 ? kept.join(" · ") : null;
};
const holders = (d: Record<string, unknown>): (string | null)[] => [
  num(d.topHolderPct) === null ? null : `mayor holder ${pct(num(d.topHolderPct), false)}`,
  num(d.top10Pct) === null ? null : `top 10 ${pct(num(d.top10Pct), false)}`,
  d.dexPaid === true ? "DEX pagado" : null,
  num(d.insiders) ? `${int(num(d.insiders))} insiders` : null,
];

export function describe(item: FeedItem): Described {
  const d = item.data ?? {};
  switch (item.type) {
    case "candidate":
      return {
        label: "candidato",
        tone: "mute",
        text: CANDIDATE[str(d.reason)] ?? "Nuevo candidato.",
        meta: join([num(d.liquidityUsd) === null ? null : `liquidez ${usd(num(d.liquidityUsd))}`, num(d.volumeH1) === null ? null : `volumen 1 h ${usd(num(d.volumeH1))}`]),
      };
    case "rejected": {
      const reasons = Array.isArray(d.reasons) ? d.reasons.map((r) => REASONS[String(r)]?.(d) ?? String(r)) : [];
      return { label: "rechazado", tone: "down", text: `Rechazado: ${reasons.join("; ") || "seguridad"}.`, meta: join(holders(d)) };
    }
    case "passed_security":
      return { label: "pasa seguridad", tone: "up", text: "Pasa la seguridad.", meta: join(holders(d)) };
    case "described":
      return { label: "descrito", tone: "mute", text: str(d.summary) ? `La IA: «${str(d.summary)}»` : "La IA ha leído su narrativa.", meta: join([str(d.theme) && `tema ${str(d.theme)}`, str(d.themeDetail)]) };
    case "dex_paid":
      return { label: "DEX pagado", tone: "accent", text: "Ha pagado el perfil de DexScreener.", meta: null };
    case "drained":
      return { label: "vaciado", tone: "down", text: "Le han retirado la liquidez.", meta: num(d.liquidityUsd) === null ? null : `liquidez ${usd(num(d.liquidityUsd))}` };
    case "proposal_sent":
      return { label: "propuesto", tone: "accent", text: `Propuesto con ${int(num(d.score))} pts, el mejor de ${int((num(d.peers) ?? 0) + 1)} candidatos de su bloque.`, meta: "enviado a Telegram" };
    case "block_skipped":
      return { label: "bloque sin propuesta", tone: "mute", text: `Bloque cerrado sin enviar nada: el mejor fue ${str(d.best) ? `$${str(d.best)}` : "ninguno"} con ${int(num(d.score))} pts.`, meta: str(d.reason) || null };
    case "entry_waiting":
      return { label: "esperando entrada", tone: "mute", text: d.kind === "chosen" ? "Elegido: empieza la espera de entrada." : `Control, puesto ${int(num(d.rank))}: se vigila igual para comparar.`, meta: null };
    case "sim_buy":
      return { label: "compra simulada", tone: "accent", text: `Compra simulada de ${usd(num(d.sizeUsd))} a ${price(num(d.entryPrice))}, tras ${int(num(d.waitedMin))} min de espera.`, meta: join([d.kind === "chosen" ? "elegido" : `control, puesto ${int(num(d.rank))}`, num(d.whalesExitedPp) === null ? null : `ballenas ${pct(num(d.whalesExitedPp)).replace(" %", " pp")}`]) };
    case "no_entry":
      return { label: "sin entrada", tone: "mute", text: "La regla de entrada no se cumplió a tiempo.", meta: str(d.reason) || null };
    case "source_down":
      return { label: "fuente caída", tone: "down", text: `Se ha caído ${SOURCES[str(d.source)] ?? str(d.source)}.`, meta: null };
    case "source_up":
      return { label: "fuente conectada", tone: "up", text: `Conectado a ${SOURCES[str(d.source)] ?? str(d.source)}.`, meta: null };
    case "source_error":
      return { label: "error", tone: "down", text: `Fallo en ${SOURCES[str(d.source)] ?? (str(d.step) || "una fuente")}.`, meta: str(d.error).slice(0, 140) || null };
    case "saved":
      if (str(d.from) !== "") return { label: "guardado", tone: "accent", text: `Lo moviste de «${str(d.from)}» a «${str(d.list)}».`, meta: null };
      return { label: "guardado", tone: "accent", text: `Lo guardaste${str(d.list) && str(d.list) !== "general" ? ` en «${str(d.list)}»` : ""}.`, meta: null };
    case "unsaved":
      return { label: "quitado", tone: "mute", text: `Lo quitaste de ${str(d.list) && str(d.list) !== "general" ? `«${str(d.list)}»` : "guardados"}.`, meta: null };
    case "manual_order":
      return { label: "tu orden", tone: "mute", text: `Pusiste una orden: comprar ${money(num(d.sizeUsd), false)} si baja a ${price(num(d.limitPrice))} (−${int(num(d.dropPct))} %), válida ${int(num(d.validHours))} h.`, meta: "simulador manual, no oficial" };
    case "manual_buy":
      return { label: "tu compra", tone: "accent", text: `${d.kind === "limit" ? "Se ejecutó tu orden" : "Compraste"}: ${money(num(d.sizeUsd), false)} a ${price(num(d.entryPrice))}.`, meta: "simulador manual, no oficial" };
    case "manual_sell":
      return { label: "tu venta", tone: "accent", text: `Vendiste ${d.part === "half" ? "la mitad" : "todo"} a ${price(num(d.marketPrice))}: recuperas ${money(num(d.proceedsUsd), false)}.`, meta: "simulador manual, no oficial" };
    case "starred":
      return { label: "⭐ lo que busco", tone: "accent", text: "Lo marcaste como el tipo de memecoin que buscamos.", meta: "el modelo aprende de esto cada mañana" };
    case "unstarred":
      return { label: "estrella quitada", tone: "mute", text: "Le quitaste la estrella.", meta: null };
    case "manual_analyzed": {
      const reasons = Array.isArray(d.reasons) ? d.reasons.map((r) => REASONS[String(r)]?.(d) ?? String(r)) : [];
      const verdict = d.passed === false ? ` No pasaría la seguridad: ${reasons.join("; ") || "seguridad"}.` : " Pasaría la seguridad.";
      return {
        label: "analizado a mano",
        tone: "accent",
        text: `Lo analizaste a mano: ${int(num(d.score))} pts.${verdict}`,
        meta: join([str(d.summary) ? `«${str(d.summary)}»` : null, "a mano, no oficial"]),
      };
    }
    default:
      return { label: item.type, tone: "mute", text: "", meta: null };
  }
}

export const toneClass: Record<Tone, string> = { mute: "text-mute", up: "text-up", down: "text-down", accent: "text-accent" };
