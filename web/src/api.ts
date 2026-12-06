// Calls to the panel's own server. Everything is same-origin, with the session cookie.

export class LoginRequired extends Error {
  constructor() {
    super("login required");
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
    credentials: "same-origin",
  });
  if (res.status === 401) {
    window.dispatchEvent(new Event("panel:logout")); // App shows the login page
    throw new LoginRequired();
  }
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${path} failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export type FeedItem = { id: number; at: string; type: string; address: string | null; symbol: string | null; data: Record<string, unknown> | null };
export type FeedFilter = "all" | "proposals" | "rejections" | "buys" | "sources";
export type Funnel = {
  migrations: number;
  drained: number;
  candidates: number;
  passed: number;
  rejected: number;
  proposals: number;
  skippedBlocks: number;
  buysChosen: number;
  buysOthers: number;
  noEntry: number;
  waiting: number;
};
export type Status = { paused: boolean; lastEventAt: string | null; lastSnapshotAt: string | null; lastMigrationAt: string | null; pumpportal: string | null; bot: string };
export type SearchResult = { address: string; symbol: string | null; name: string | null; status: string; status_reason: string | null; migrated_at: string | null; score: number | null };

export type Security = {
  passed: boolean;
  reasons: string[];
  signals: {
    dexPaid?: boolean;
    rugcheckScore?: number;
    lpLockedPct?: number | null;
    topHolderPct?: number | null;
    top10Pct?: number | null;
    creatorPct?: number | null;
    insiders?: number;
    holders?: number | null;
  };
};
export type Narrative = {
  theme: string;
  theme_detail: string;
  coherence: string;
  claims_utility: boolean;
  other_chain: boolean;
  impersonation: boolean;
  red_flags_es: string;
  summary_es: string;
};
export type TokenDetail = {
  token: {
    address: string;
    symbol: string | null;
    name: string | null;
    pair_address: string | null;
    dex_url: string | null;
    migrated_at: string | null;
    first_seen_at: string;
    sent_at: string | null;
    status: string;
    status_reason: string | null;
    description: string | null;
    website: string | null;
    twitter: string | null;
    telegram: string | null;
    dex_paid_at: string | null;
  };
  analysis: { score: number | null; decision: string; reason: string | null; analyzedAt: string; security: Security | null; narrative: Narrative | null; scoreParts: Record<string, number> | null } | null;
  snapshot: { taken_at: string; price_usd: number; liquidity_usd: number | null; market_cap_usd: number | null; volume_h1_usd: number | null } | null;
  proposals: { blockId: string; chosen: boolean; score: number | null; sentAt: string | null; skipReason: string | null; candidates: { address: string; symbol: string | null; score: number }[] | null }[];
  watches: { id: number; block_id: string; kind: string; rank: number | null; started_at: string; deadline: string; start_price_usd: number | null; status: string; status_reason: string | null; closed_at: string | null; whales_exited_pp: number | null }[];
  buys: { id: number; bought_at: string; entry_price: number; size_usd: number; kind: string; rank: number | null }[];
  events: FeedItem[];
  lists: string[];
};
export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type CandlesAnswer =
  | { source: "geckoterminal"; tf: string; cached: boolean; candles: Candle[] }
  | { source: "snapshots"; points: { at: string; price: number }[]; note?: string };

export const api = {
  session: () => call<{ ok: true }>("/api/session"),
  logout: () => call<{ ok: true }>("/api/logout", { method: "POST", body: "{}" }),
  feed: (filter: FeedFilter, before?: number) =>
    call<{ items: FeedItem[] }>(`/api/feed?filter=${filter}${before === undefined ? "" : `&before=${before}`}`),
  today: () => call<{ since: string; funnel: Funnel }>("/api/today"),
  status: () => call<Status>("/api/status"),
  search: (q: string) => call<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  token: (address: string) => call<TokenDetail>(`/api/token/${address}`),
  candles: (address: string, tf: string) => call<CandlesAnswer>(`/api/token/${address}/candles?tf=${tf}`),
  save: (address: string) => call<{ ok: true; lists: string[] }>(`/api/token/${address}/save`, { method: "POST", body: "{}" }),
  unsave: (address: string) => call<{ ok: true; lists: string[] }>(`/api/token/${address}/save`, { method: "DELETE" }),
};
