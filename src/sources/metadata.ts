import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { z } from "zod";

// Token metadata (the JSON file the creator uploaded at launch) and a text excerpt of its website.
// Every URL here comes from an anonymous token creator: treat it all as untrusted.

const IPFS_GATEWAYS = ["https://i.degencdn.com/ipfs/", "https://pump.mypinata.cloud/ipfs/"]; // ipfs.io answers 429
const MAX_BYTES = 500_000;
const MAX_REDIRECTS = 3;
const SITE_TEXT_CHARS = 1500;
// Sites that need a login or a browser: their HTML says nothing useful.
const SKIP_HOSTS = ["x.com", "twitter.com", "t.me", "telegram.me", "instagram.com", "tiktok.com", "youtube.com",
  "youtu.be", "facebook.com", "discord.gg", "discord.com", "pump.fun", "dexscreener.com"];

const MetadataSchema = z.object({
  name: z.string().nullish(),
  symbol: z.string().nullish(),
  description: z.string().nullish(),
  twitter: z.string().nullish(),
  telegram: z.string().nullish(),
  website: z.string().nullish(),
  image: z.string().nullish(),
});

export type TokenMetadata = {
  description: string | undefined;
  twitter: string | undefined;
  telegram: string | undefined;
  website: string | undefined;
  image: string | undefined;
};

export type SiteExcerpt = { url: string; title: string | undefined; description: string | undefined; text: string };

function isPrivateAddress(ip: string): boolean {
  if (ip === "::1" || ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe80")) return true;
  const v4 = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  const parts = v4.split(".").map(Number);
  if (parts.length !== 4) return false;
  const [a = 0, b = 0] = parts;
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** Refuses URLs that point into the home network (router, the tower itself…). */
async function assertPublicUrl(url: URL): Promise<void> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`unsupported protocol ${url.protocol}`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.some(isPrivateAddress)) throw new Error(`${host} points to a private address`);
}

/** GET with redirects checked one by one and a size cap (`tooBig`: what to do past `maxBytes`). */
async function fetchLimited(
  rawUrl: string,
  timeoutMs: number,
  maxBytes: number,
  tooBig: "cut" | "fail",
): Promise<{ url: string; bytes: Buffer }> {
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(url);
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "Mozilla/5.0 (compatible; memecoin-analyzer)" },
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location !== null) {
      url = new URL(location, url);
      continue;
    }
    if (!res.ok) throw new Error(`${url.hostname} answered ${res.status}`);
    const reader = res.body?.getReader();
    if (reader === undefined) return { url: url.href, bytes: Buffer.alloc(0) };
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size <= maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    await reader.cancel();
    if (size > maxBytes && tooBig === "fail") throw new Error(`${url.hostname} sent more than ${maxBytes} bytes`);
    return { url: url.href, bytes: Buffer.concat(chunks).subarray(0, maxBytes) };
  }
  throw new Error(`too many redirects for ${rawUrl}`);
}

async function fetchText(rawUrl: string, timeoutMs: number): Promise<{ url: string; body: string }> {
  const { url, bytes } = await fetchLimited(rawUrl, timeoutMs, MAX_BYTES, "cut");
  return { url, body: new TextDecoder().decode(bytes) };
}

/** IPFS links rewritten to gateways that answer (ipfs.io rate-limits); other links as they are. */
function viaGateways(uri: string): string[] {
  const cid = uri.match(/\/ipfs\/([A-Za-z0-9]+)/)?.[1] ?? uri.match(/^ipfs:\/\/([A-Za-z0-9]+)/)?.[1];
  return cid === undefined ? [uri] : IPFS_GATEWAYS.map((g) => g + cid);
}

const IMAGE_MAX_BYTES = 5_000_000;
// Only plain bitmap formats, recognized by their first bytes (never SVG: it can carry scripts).
const IMAGE_MAGIC: [type: string, bytes: number[], offset?: number][] = [
  ["png", [0x89, 0x50, 0x4e, 0x47]],
  ["jpeg", [0xff, 0xd8, 0xff]],
  ["gif", [0x47, 0x49, 0x46, 0x38]],
  ["webp", [0x57, 0x45, 0x42, 0x50], 8],
];

export function imageType(bytes: Buffer): string | undefined {
  return IMAGE_MAGIC.find(([, magic, offset = 0]) => magic.every((b, i) => bytes[offset + i] === b))?.[0];
}

/** The token's image (an untrusted URL from its metadata): bitmap formats only, 5 MB at most. */
export async function fetchImage(uri: string): Promise<Buffer> {
  let lastError: unknown;
  for (const url of viaGateways(uri)) {
    try {
      const { bytes } = await fetchLimited(url, 15_000, IMAGE_MAX_BYTES, "fail");
      if (imageType(bytes) === undefined) throw new Error("not a PNG, JPEG, GIF or WebP image");
      return bytes;
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`could not read image ${uri}: ${String(lastError)}`);
}

function clean(value: string | null | undefined): string | undefined {
  const v = value?.trim();
  return v === undefined || v === "" ? undefined : v;
}

export async function fetchMetadata(uri: string): Promise<TokenMetadata> {
  let lastError: unknown;
  for (const url of viaGateways(uri)) {
    try {
      const { body } = await fetchText(url, 15_000);
      const parsed = MetadataSchema.safeParse(JSON.parse(body));
      if (!parsed.success) throw new Error(`metadata has an unexpected shape:\n${z.prettifyError(parsed.error)}`);
      const m = parsed.data;
      return {
        description: clean(m.description),
        twitter: clean(m.twitter),
        telegram: clean(m.telegram),
        website: clean(m.website),
        image: clean(m.image),
      };
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(`could not read metadata ${uri}: ${String(lastError)}`);
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&");
}

function metaContent(html: string, name: string): string | undefined {
  const tag = html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*>`, "i"))?.[0];
  return clean(tag?.match(/content=["']([^"']*)["']/i)?.[1]);
}

/** Title, description and the first lines of visible text, or undefined if the site is skipped. */
export async function fetchSiteExcerpt(website: string): Promise<SiteExcerpt | undefined> {
  let host: string;
  try {
    host = new URL(website).hostname.replace(/^www\./, "");
  } catch (err) {
    console.warn(`[metadata] website is not a URL, skipped: ${website}`, err);
    return undefined; // e.g. "soon"
  }
  if (SKIP_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return undefined;

  const { url, body } = await fetchText(website, 10_000);
  const title = clean(body.match(/<title[^>]*>([^<]*)/i)?.[1]);
  const description = metaContent(body, "description") ?? metaContent(body, "og:description");
  const text = body
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    url,
    title: title === undefined ? undefined : decodeEntities(title),
    description: description === undefined ? undefined : decodeEntities(description),
    text: decodeEntities(text).slice(0, SITE_TEXT_CHARS),
  };
}
