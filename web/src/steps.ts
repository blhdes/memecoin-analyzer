import {
  BadgeCheck,
  Bookmark,
  BookmarkX,
  CircleDot,
  CircleSlash,
  DropletOff,
  Hourglass,
  Plug,
  PlugZap,
  ScanSearch,
  ScanText,
  Send,
  ShieldCheck,
  ShieldX,
  ShoppingCart,
  Star,
  SkipForward,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import type { FeedItem, Rules } from "./api.ts";
import type { Tone } from "./events.ts";
import { int, pct, price } from "./format.ts";

// One event as a short step with an icon: the chips on a feed card and the rows of the history.

export type Step = { Icon: LucideIcon; label: string; tone: Tone };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const SOURCES: Record<string, string> = { pumpportal: "PumpPortal", market: "DexScreener", rugcheck: "RugCheck", ollama: "la IA local" };
const NO_ENTRY: Record<string, string> = { timeout: "se acabó el tiempo", drained: "lo vaciaron" };

/** Why security rejected it, with the limit it broke when we know it. */
function rejectReason(d: Record<string, unknown>, limits: Rules["security"] | null): string {
  const reasons = Array.isArray(d.reasons) ? d.reasons.map(String) : [];
  const words = reasons.map((r) => {
    switch (r) {
      case "top_holder":
        return `un holder tiene el ${pct(num(d.topHolderPct), false)}${limits === null ? "" : ` (máx. ${int(limits.max_top_holder_pct)} %)`}`;
      case "top10":
        return `el top 10 tiene el ${pct(num(d.top10Pct), false)}${limits === null ? "" : ` (máx. ${int(limits.max_top10_pct)} %)`}`;
      case "rugged":
        return "RugCheck lo marca como rug";
      case "mint_authority":
        return "puede crear más tokens";
      case "freeze_authority":
        return "puede congelar carteras";
      case "lp_unlocked":
        return "liquidez sin bloquear";
      case "creator_rug_history":
        return "el creador tiene rugs";
      default:
        return r;
    }
  });
  return words.length > 0 ? `rechazado: ${words.join("; ")}` : "rechazado";
}

export function step(item: FeedItem, limits: Rules["security"] | null = null): Step {
  const d = item.data ?? {};
  switch (item.type) {
    case "candidate":
      return {
        Icon: CircleDot,
        tone: "mute",
        label: d.reason === "traction" ? "candidato por tracción" : d.reason === "dex_paid" ? "candidato: DEX pagado" : "candidato",
      };
    case "rejected":
      return { Icon: ShieldX, tone: "down", label: rejectReason(d, limits) };
    case "passed_security":
      return { Icon: ShieldCheck, tone: "up", label: "pasa seguridad" };
    case "described":
      return { Icon: ScanText, tone: "mute", label: "leído por la IA" };
    case "dex_paid":
      return { Icon: BadgeCheck, tone: "accent", label: "DEX pagado" };
    case "drained":
      return { Icon: DropletOff, tone: "down", label: "vaciado" };
    case "proposal_sent":
      return { Icon: Send, tone: "accent", label: `propuesto con ${int(num(d.score))} pts` };
    case "block_skipped":
      return { Icon: SkipForward, tone: "mute", label: "bloque sin propuesta" };
    case "entry_waiting":
      return {
        Icon: Hourglass,
        tone: "mute",
        label: d.kind === "chosen" ? "esperando entrada" : num(d.rank) === null ? "control del bloque" : `control del bloque, puesto ${int(num(d.rank))}`,
      };
    case "sim_buy":
      return { Icon: ShoppingCart, tone: "accent", label: `compra simulada a ${price(num(d.entryPrice))}` };
    case "no_entry":
      return { Icon: CircleSlash, tone: "mute", label: `sin entrada${NO_ENTRY[String(d.reason)] === undefined ? "" : `: ${NO_ENTRY[String(d.reason)]}`}` };
    case "saved":
      return { Icon: Bookmark, tone: "accent", label: "guardado" };
    case "unsaved":
      return { Icon: BookmarkX, tone: "mute", label: "quitado de guardados" };
    case "source_down":
      return { Icon: PlugZap, tone: "down", label: `se ha caído ${SOURCES[String(d.source)] ?? String(d.source)}` };
    case "source_up":
      return { Icon: Plug, tone: "up", label: `conectado a ${SOURCES[String(d.source)] ?? String(d.source)}` };
    case "source_error":
      return { Icon: TriangleAlert, tone: "down", label: `fallo en ${typeof d.step === "string" ? d.step : "una fuente"}` };
    case "starred":
      return { Icon: Star, tone: "accent", label: "lo que busco" };
    case "unstarred":
      return { Icon: Star, tone: "mute", label: "estrella quitada" };
    case "manual_analyzed":
      return { Icon: ScanSearch, tone: "accent", label: `analizado a mano: ${int(num(d.score))} pts` };
    case "manual_order":
      return { Icon: Hourglass, tone: "mute", label: "tu orden de compra" };
    case "manual_buy":
      return { Icon: ShoppingCart, tone: "accent", label: `tu compra a ${price(num(d.entryPrice))}` };
    case "manual_sell":
      return { Icon: ShoppingCart, tone: "mute", label: `tu venta a ${price(num(d.marketPrice))}` };
    default:
      return { Icon: CircleDot, tone: "mute", label: item.type };
  }
}
