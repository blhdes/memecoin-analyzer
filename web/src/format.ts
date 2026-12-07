// Spanish number and time formats for the panel. Times are always shown in Madrid time.

const ZONE = "Europe/Madrid";

export function price(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return "·";
  if (p >= 1) return `${p.toLocaleString("es-ES", { maximumFractionDigits: 2, useGrouping: "always" })} $`;
  return `${p.toLocaleString("es-ES", { maximumSignificantDigits: 3 })} $`;
}

export function usd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "·";
  return `${Math.round(n).toLocaleString("es-ES", { useGrouping: "always" })} $`;
}

/** Market caps and other big amounts, short: 45,3 k$ / 1,25 M$. */
export function capUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "·";
  const f = (v: number, d: number): string => v.toLocaleString("es-ES", { maximumFractionDigits: d });
  if (Math.abs(n) >= 1e6) return `${f(n / 1e6, 2)} M$`;
  if (Math.abs(n) >= 1e3) return `${f(n / 1e3, 1)} k$`;
  return `${f(n, 0)} $`;
}

export function int(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "·";
  return Math.round(n).toLocaleString("es-ES", { useGrouping: "always" });
}

export function pct(n: number | null | undefined, signed = true): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "·";
  const s = Math.abs(n).toLocaleString("es-ES", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
  if (!signed) return `${s} %`;
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${s} %`;
}

export function time(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return "·";
  return new Date(iso).toLocaleTimeString("es-ES", { timeZone: ZONE, hour: "2-digit", minute: "2-digit" });
}

export function dateTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined) return "·";
  const d = new Date(iso);
  const today = new Date().toLocaleDateString("es-ES", { timeZone: ZONE });
  const day = d.toLocaleDateString("es-ES", { timeZone: ZONE });
  if (day === today) return time(iso);
  return d.toLocaleString("es-ES", { timeZone: ZONE, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (iso === null || iso === undefined) return "·";
  const min = Math.round((now - Date.parse(iso)) / 60_000);
  if (min < 1) return "ahora";
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `hace ${h} h`;
  return `hace ${Math.floor(h / 24)} días`;
}

/** Seconds to add to a UTC timestamp so the chart's axis reads Madrid time. */
export function madridOffsetSeconds(unixSeconds: number): number {
  const d = new Date(unixSeconds * 1000);
  const local = new Date(d.toLocaleString("en-US", { timeZone: ZONE }));
  const utc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  return Math.round((local.getTime() - utc.getTime()) / 1000);
}

/** "4 min", "2 h 10 min", "3 días". */
export function minutes(m: number): string {
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 48 * 60) {
    const h = Math.floor(m / 60);
    const rest = Math.round(m - h * 60);
    return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
  }
  return `${Math.round(m / 1440)} días`;
}

export const shortAddress = (a: string): string => `${a.slice(0, 6)}…${a.slice(-8)}`;

/** Dollars with cents, signed by default: "+1,25 $", "−0,40 $". */
export function money(n: number | null | undefined, signed = true): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "·";
  const s = Math.abs(n).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${signed ? (n > 0 ? "+" : n < 0 ? "−" : "") : ""}${s} $`;
}

/** SOL with two to four decimals, unsigned by default: "0,10 SOL", "−0,0312 SOL" (never split from its unit). */
export function sol(n: number | null | undefined, signed = false, unit = true): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "·";
  const s = Math.abs(n).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  return `${signed ? (n > 0 ? "+" : n < 0 ? "−" : "") : ""}${s}${unit ? "\u00a0SOL" : ""}`;
}

/** A fee or setting in %, up to two decimals and unsigned: "1,75 %". */
export const feePct = (n: number): string => `${n.toLocaleString("es-ES", { maximumFractionDigits: 2 })} %`;
