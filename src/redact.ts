import { format } from "node:util";

// Secrets must never reach the logs (journald keeps them on disk). Telegram network errors include
// the request URL, which contains the bot token: every console line is filtered before printing.

const TOKEN_PATTERN = /\d{6,}:[A-Za-z0-9_-]{30,}/g; // shape of any Telegram bot token

export function installLogRedaction(secrets: string[]): void {
  const known = secrets.filter((s) => s.length >= 8);
  const clean = (text: string): string =>
    known.reduce((out, s) => out.replaceAll(s, "<secret>"), text).replace(TOKEN_PATTERN, "<telegram-token>");

  for (const method of ["log", "info", "warn", "error"] as const) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]): void => original(clean(format(...args)));
  }
}
