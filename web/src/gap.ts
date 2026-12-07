import type { GapMark } from "./api.ts";
import { time } from "./format.ts";

// Results a hole in the data (power cut, tower off) could have changed: shown, but out of totals.

const WHY: Record<string, string> = {
  entry: "la regla pudo decidir otra cosa",
  exit: "la venta pudo ser otra",
  peak: "su máximo pudo quedar dentro",
  exec_time: "tocaba vender por tiempo",
  exec_cut: "pudo saltar el corte",
  exec_target: "pudo vender en un objetivo",
  exec_trail: "su última fase quedó a oscuras",
};

/** Short label for a cell. */
export const GAP_LABEL = "apagón";

/** "no cuenta · apagón 20:28–21:25: la venta pudo ser otra" */
export function gapNote(g: GapMark): string {
  return `no cuenta · apagón ${time(g.gapStart)}–${g.gapEnd === null ? "?" : time(g.gapEnd)}: ${WHY[g.why] ?? g.why}`;
}
