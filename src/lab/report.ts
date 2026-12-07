// How the lab prints (in Spanish, for reading in the terminal). No logic here.
import type { Stats } from "./replay.ts";

export const fmt = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined || !Number.isFinite(x) ? "—" : `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(digits).replace(".", ",")} %`;

const pad = (s: string, n: number): string => (s.length >= n ? s : s + " ".repeat(n - s.length));

/** `distinct` = how many different buys (the random side repeats each age's buys once per rule buy). */
export function statsLine(label: string, s: Stats | null, distinct?: number): string {
  if (s === null) return `  ${pad(label, 34)} sin datos`;
  return (
    `  ${pad(label, 34)} n=${pad(String(distinct ?? s.n), 5)} media ${pad(fmt(s.mean), 9)} mediana ${pad(fmt(s.median), 9)} ` +
    `ganan ${pad(`${Math.round(s.winPct)} %`, 5)} sin la mejor ${fmt(s.meanWithoutBest)}`
  );
}

export function edgeLine(rule: Stats | null, base: Stats | null, interval: [number, number] | null): string {
  if (rule === null || base === null) return "";
  const pts = (x: number): string => fmt(x).replace(" %", " pts");
  const diff = rule.mean - base.mean;
  const range = interval === null ? "pocos datos para un intervalo" : `90 %: ${pts(interval[0])} a ${pts(interval[1])}`;
  const verdict =
    interval === null ? "" : interval[0] > 0 ? " → mejor que el azar" : interval[1] < 0 ? " → peor que el azar" : " → no se distingue del azar";
  return `  ${pad("diferencia de medias", 34)} ${pts(diff)} (${range})${verdict}`;
}

export const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const when = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
