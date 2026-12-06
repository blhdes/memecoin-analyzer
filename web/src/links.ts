import { Globe, type LucideIcon } from "lucide-react";
import type { TokenDetail } from "./api.ts";

// The ticker page's outside links. Official logos live in web/public/logos (downloaded from each
// site, never redrawn). The token's own links come from an anonymous creator: only http(s) passes.

export type OutLink = { label: string; href: string; logo?: string; Icon?: LucideIcon };

function safeUrl(raw: string | null): URL | null {
  // Not a link (e.g. "soon"): simply not shown.
  if (raw === null || !URL.canParse(raw.trim())) return null;
  const url = new URL(raw.trim());
  return url.protocol === "https:" || url.protocol === "http:" ? url : null;
}

const isHost = (url: URL, hosts: string[]): boolean => hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));

export function tokenLinks(t: TokenDetail["token"]): OutLink[] {
  const links: OutLink[] = [];
  const dex = safeUrl(t.dex_url);
  if (dex !== null) links.push({ label: "DexScreener", href: dex.href, logo: "/logos/dexscreener.png" });

  // A bare handle ("@name") is turned into its X link.
  const handle = t.twitter?.trim().match(/^@?([A-Za-z0-9_]{1,15})$/)?.[1];
  const x = handle === undefined ? safeUrl(t.twitter) : new URL(`https://x.com/${handle}`);
  if (x !== null) links.push(isHost(x, ["x.com", "twitter.com"]) ? { label: "X", href: x.href, logo: "/logos/x.png" } : { label: x.hostname, href: x.href, Icon: Globe });

  const tg = safeUrl(t.telegram);
  if (tg !== null) links.push(isHost(tg, ["t.me", "telegram.me"]) ? { label: "Telegram", href: tg.href, logo: "/logos/telegram.svg" } : { label: tg.hostname, href: tg.href, Icon: Globe });

  const web = safeUrl(t.website);
  if (web !== null) links.push({ label: "Web", href: web.href, Icon: Globe });

  links.push({ label: "RugCheck", href: `https://rugcheck.xyz/tokens/${t.address}`, logo: "/logos/rugcheck.png" });
  // Tokens analysed by hand can come from anywhere: pump.fun only for its own (their addresses end in "pump").
  if (t.status !== "manual" || t.address.endsWith("pump")) links.push({ label: "pump.fun", href: `https://pump.fun/coin/${t.address}`, logo: "/logos/pumpfun.png" });
  return links;
}
