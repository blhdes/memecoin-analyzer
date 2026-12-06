import type { EntryCheck, Rules } from "./api.ts";
import { int, pct, time } from "./format.ts";

// The entry rule's six conditions in words, each with the value the bot measured last time.

export type EntryRow = { label: string; value: string; state: "ok" | "no" | "unknown" };

export const ENTRY_TOTAL = 6;

/** The big-holder check lives on the watch: the bot refreshes it once per window, not every check. */
export type HolderInfo = { holdersAt: string | null; lastBigSellAt: string | null };

/** No big sell inside the window before the check? null = never checked. */
function holdersClean(c: EntryCheck, h: HolderInfo, r: Rules["entry"]): boolean | null {
  if (c.holders !== undefined) return c.holders.cleanWindow;
  if (h.holdersAt === null) return null;
  if (h.lastBigSellAt === null) return true;
  const at = c.at === undefined ? Date.now() : Date.parse(c.at);
  return at - Date.parse(h.lastBigSellAt) >= r.window_minutes * 60_000;
}

/** How many of the six conditions held at the last check. */
export function entryMet(c: EntryCheck | null, h: HolderInfo, r: Rules["entry"]): number {
  if (c === null) return 0;
  return Object.values(c.conditions).filter(Boolean).length + (holdersClean(c, h, r) === true ? 1 : 0);
}

export function entryRows(c: EntryCheck, h: HolderInfo, r: Rules["entry"]): EntryRow[] {
  const enough = c.conditions.enough_data;
  const d = c.details;
  // Without enough data the other conditions were never evaluated.
  const measured = (ok: boolean, value: string): Pick<EntryRow, "state" | "value"> =>
    enough ? { state: ok ? "ok" : "no", value } : { state: "unknown", value: "·" };
  const clean = holdersClean(c, h, r);
  const lastSell = c.holders?.lastBigSellAt ?? h.lastBigSellAt;
  return [
    { label: "Datos suficientes", state: enough ? "ok" : "no", value: `${int(d.snapshots)} fotos de precio` },
    { label: `Ha caído al menos un ${int(r.min_drop_from_peak_pct)} % desde su máximo`, ...measured(c.conditions.dropped, pct(d.dropFromPeakPct, false)) },
    { label: `Precio lateral: se mueve un ${int(r.max_range_pct)} % como mucho en ${int(r.window_minutes)} min`, ...measured(c.conditions.sideways, d.rangePct === null ? "·" : pct(d.rangePct, false)) },
    { label: `Más del ${int(r.min_buy_share * 100)} % son compras, y van a más`, ...measured(c.conditions.accumulation, pct(d.buyShare * 100, false)) },
    {
      label: `Sigue viva: la liquidez cae un ${int(r.max_liquidity_drop_pct)} % como mucho y no está en su mínimo`,
      // When the liquidity is fine, what failed is the price sitting at its low.
      ...measured(c.conditions.alive, !c.conditions.alive && d.liquidityDropPct <= r.max_liquidity_drop_pct ? "en su mínimo" : `liquidez ${pct(-d.liquidityDropPct)}`),
    },
    {
      label: `Ningún holder grande vende en ${int(r.window_minutes)} min`,
      state: clean === null ? "unknown" : clean ? "ok" : "no",
      value: clean === null ? "sin comprobar aún" : lastSell === null ? "ninguna venta" : `última venta ${time(lastSell)}`,
    },
  ];
}
