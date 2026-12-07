import type { ScoreInput } from "../../src/analysis/scoreFormula.ts";
import type { LearningReport } from "../../src/learning/report.ts";
import type { ExitMode, ExitReason, StrategyId, StrategyParams, StrategyStats } from "../../src/sim/strategies.ts";

// Calls to the panel's own server. Everything is same-origin, with the session cookie.

export class LoginRequired extends Error {
  constructor() {
    super("login required");
  }
}

/** A refused call, with the server's own words (shown to the user as they are, in Spanish). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly serverMessage: string | null,
    detail: string,
  ) {
    super(detail);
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
  if (!res.ok) {
    const text = await res.text();
    let serverMessage: string | null = null;
    try {
      const body = JSON.parse(text) as { error?: unknown };
      serverMessage = typeof body.error === "string" ? body.error : null;
    } catch {
      serverMessage = null; // not JSON: the detail below keeps the raw text
    }
    throw new ApiError(res.status, serverMessage, `${init?.method ?? "GET"} ${path} failed: ${res.status} ${text}`);
  }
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
export type SearchResult = { address: string; symbol: string | null; name: string | null; status: string; status_reason: string | null; migrated_at: string | null; score: number | null; image: boolean };

/** The entry rule's latest evaluation (src/sim/entry.ts), as the bot stored it. */
export type EntryCheck = {
  ok: boolean;
  conditions: Record<"enough_data" | "dropped" | "sideways" | "accumulation" | "alive", boolean>;
  details: { dropFromPeakPct: number; rangePct: number | null; buyShare: number; liquidityDropPct: number; snapshots: number };
  holders?: { recentSellers: number; lastBigSellAt: string | null; whalesExitedPp: number; cleanWindow: boolean };
  at?: string;
};
export type WatchInfo = {
  kind: string;
  rank: number | null;
  status: string;
  startedAt: string;
  deadline: string;
  closedAt: string | null;
  startPrice: number | null;
  changePct: number | null;
  peakPct: number | null;
  peakAt: string | null;
  entryPrice: number | null;
  boughtAt: string | null;
  lastCheck: EntryCheck | null;
  holdersAt: string | null;
  lastBigSellAt: string | null;
};
export type TokenSummary = {
  address: string;
  symbol: string | null;
  name: string | null;
  status: string;
  image: boolean;
  score: number | null;
  price: number | null;
  liquidity: number | null;
  topHolderPct: number | null;
  top10Pct: number | null;
  insiders: number | null;
  holders: number | null;
  watch: WatchInfo | null;
  spark: number[] | null;
};
export type FeedPage = { items: FeedItem[]; tokens: Record<string, TokenSummary> };
/** The thresholds from config.yaml that each value is compared against. */
export type Rules = {
  security: { max_top_holder_pct: number; max_top10_pct: number; min_lp_locked_pct: number };
  entry: {
    max_wait_hours: number;
    window_minutes: number;
    min_drop_from_peak_pct: number;
    max_range_pct: number;
    min_buy_share: number;
    max_liquidity_drop_pct: number;
    max_holder_sell_pct: number;
    fee_pct: number;
  };
  score: Record<string, number>;
  minScore: number;
};

export type Security = {
  passed: boolean;
  reasons: string[];
  signals: {
    dexPaid?: boolean;
    rugcheckScore?: number;
    creatorHolds?: boolean;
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
    image: boolean;
  };
  analysis: { score: number | null; decision: string; reason: string | null; analyzedAt: string; security: Security | null; narrative: Narrative | null; scoreParts: Record<string, number> | null } | null;
  snapshot: { taken_at: string; price_usd: number; liquidity_usd: number | null; market_cap_usd: number | null; volume_h1_usd: number | null } | null;
  proposals: { blockId: string; chosen: boolean; score: number | null; sentAt: string | null; skipReason: string | null; candidates: { address: string; symbol: string | null; score: number }[] | null }[];
  watches: {
    id: number;
    block_id: string;
    kind: string;
    rank: number | null;
    started_at: string;
    deadline: string;
    start_price_usd: number | null;
    status: string;
    status_reason: string | null;
    closed_at: string | null;
    whales_exited_pp: number | null;
    last_big_sell_at: string | null;
    holders_at: string | null;
    lastCheck: EntryCheck | null;
    peak_price: number | null;
    peak_at: string | null;
  }[];
  buys: { id: number; bought_at: string; entry_price: number; size_usd: number; kind: string; rank: number | null }[];
  events: FeedItem[];
  lists: string[];
  rules: Rules;
  request: AnalysisRequest | null; // analyses by hand only
  starredAt: string | null; // ⭐ "es lo que busco"
  affinity: Affinity;
};
// Delivery 2: Compras, Propuestas, Guardados, Estado.
export type Period = "24h" | "7d" | "all";
export type BuyStatus = "bought" | "no_entry" | "waiting";
export type BuysQuery = { status: BuyStatus | "all"; kind: "all" | "chosen" | "others"; period: Period; sort: "recent" | "pnl" | "pnl_low" | "peak" };
/** A hole in the data (power cut) could have changed this result, so it doesn't count (src/web/gapMarks.ts). */
export type GapMark = { gapStart: string; gapEnd: string | null; why: string };

export type BuyItem = {
  watchId: number;
  address: string;
  symbol: string | null;
  name: string | null;
  image: boolean;
  blockId: string;
  kind: "chosen" | "control";
  rank: number | null;
  status: BuyStatus;
  startedAt: string;
  deadline: string;
  closedAt: string | null;
  startPrice: number | null;
  boughtAt: string | null;
  entryPrice: number | null;
  sizeUsd: number | null;
  basis: "entry" | "proposal";
  perf: {
    pnlPct: number | null;
    pnlUsd: number | null;
    currentPrice: number | null;
    peakPct: number | null;
    minutesToPeak: number | null;
    maxDrawdownPct: number | null;
    reached50: boolean;
    reached100: boolean;
  } | null;
  spark: number[] | null;
  gap: { entry: GapMark | null; peak: GapMark | null };
};
export type BuysAnswer = {
  items: BuyItem[];
  summary: { counts: Record<BuyStatus, number>; shown: number; invested: number; valueNow: number; reached50: number; medianPeakPct: number | null; leftOut: number };
};
export type BlocksQuery = { show: "all" | "sent" | "skipped"; period: Period };
export type BlockCandidate = {
  address: string;
  symbol: string | null;
  image: boolean;
  score: number;
  rank: number;
  startPrice: number | null;
  peakPct: number | null;
  changePct: number | null;
  watch: BuyStatus | null;
};
export type BlockItem = { blockId: string; sentAt: string | null; skipReason: string | null; chosen: string | null; candidates: BlockCandidate[] };
export type BlocksAnswer = { items: BlockItem[]; counts: { sent: number; skipped: number; belowMin: number } };
export type SavedList = { name: string; createdAt: string; count: number };
export type SavedItem = {
  address: string;
  symbol: string | null;
  name: string | null;
  image: boolean;
  status: string;
  list: string;
  savedAt: string;
  savedPrice: number | null;
  note: string | null;
  score: number | null;
  price: number | null;
  priceAt: string | null;
  live: boolean;
  liquidity: number | null;
  marketCap: number | null;
  changePct: number | null;
};
export type SourceId = "pumpportal" | "market" | "rugcheck" | "ollama";
export type FullStatus = {
  at: string;
  bot: { state: string; since: string | null; memoryMb: number | null; restarts: number | null; paused: boolean; lastBriefing: string | null };
  sources: { id: SourceId; down: boolean; downSince: string | null; lastWorkAt: string | null; lastHour: number; errors24h: number; reconnects24h: number }[];
  ollama: {
    reachable: boolean;
    version: string | null;
    model: string;
    keepAliveMinutes: number;
    loaded: { name: string; sizeMb: number; vramMb: number; expiresAt: string | null }[];
  };
  gpu: { name: string; memUsedMb: number; memTotalMb: number; utilPct: number; tempC: number; powerW: number | null } | null;
  system: { uptimeH: number; load1: number; ramUsedMb: number; ramTotalMb: number; dbMb: number; diskFreeGb: number; diskTotalGb: number };
  recent: { at: string; type: string; source: string | null; detail: string | null; minutes: number | null }[];
};

// Delivery 3: Análisis and Ajustes.
export type FunnelStage = "migrations" | "drained" | "candidates" | "passed" | "rejected" | "proposals" | "buys";
export type FunnelHours = { bucketHours: number; buckets: ({ start: string } & Record<FunnelStage, number>)[] };
export type GroupStats = {
  n: number;
  medianPeakPct?: number;
  reached50Pct?: number;
  reached100Pct?: number;
  meanHorizonPnlPct?: number;
  medianMinutesToPeak?: number;
};
export type Comparisons = {
  algorithm: { chosen: GroupStats; secondThird: GroupStats; randomPeer: GroupStats; rest: GroupStats };
  rule: { atProposal: GroupStats; withRule: GroupStats; notBoughtByRule: GroupStats; bought: number; closed: number };
  minScore: { chosen: GroupStats; bestOfSkippedBlocks: GroupStats };
  whales: { exited: GroupStats; stayed: GroupStats };
};
export type WhatIfCandidate = {
  address: string;
  symbol: string | null;
  image: boolean;
  storedScore: number;
  input: ScoreInput;
  perf: { peakPct: number | null; horizonPnlPct: number | null; reached50: boolean; matured: boolean } | null;
};
export type WhatIfBlock = { blockId: string; sent: string | null; skipReason: string | null; candidates: WhatIfCandidate[] };
export type SettingField = {
  path: string;
  type: "number" | "integer" | "string" | "time" | "enum-list";
  min: number | null;
  max: number | null;
  options: string[] | null;
  locked: boolean;
};
export type ConfigValues = Record<string, Record<string, unknown> | unknown>;
export type SaveResult = { ok: true; changed: { path: string; from: unknown; to: unknown }[]; restarted: boolean };

// Delivery 4: manual simulator (not official) and the experimental parallel ways to buy.
export type Quote = { price: number; liquidity: number; at: string; live: boolean };
export type TradeStatus = "pending" | "open" | "closed" | "cancelled" | "expired";
export type Trade = {
  id: number;
  address: string;
  createdAt: string;
  kind: "market" | "limit";
  status: TradeStatus;
  sizeUsd: number;
  limitPrice: number | null;
  expiresAt: string | null;
  boughtAt: string | null;
  marketPrice: number | null;
  entryPrice: number | null;
  feePct: number;
  impactPct: number | null;
  units: number | null;
  unitsLeft: number | null;
  closedAt: string | null;
  sells: { at: string; units: number; marketPrice: number; proceedsUsd: number }[];
  symbol: string | null;
  name: string | null;
  image: boolean;
  now: Quote | null;
  valueUsd: number | null;
  realizedUsd: number;
  pnlUsd: number | null;
  pnlPct: number | null;
  toLimitPct: number | null;
};
export type TradeTotals = { open: number; pending: number; closed: number; investedUsd: number; valueUsd: number; pnlUsd: number; closedPnlUsd: number; winRatePct: number | null };
export type TokenTrades = { trades: Trade[]; quote: Quote | null; feePct: number; defaultSizeUsd: number };
export type BuyRequest = { mode: "now"; sizeUsd: number } | { mode: "limit"; sizeUsd: number; dropPct: number; validHours: 1 | 6 | 24 };
export type { ExitMode, StrategyId, StrategyParams, StrategyStats };
export type ParallelQuery = { kind: "all" | "chosen" | "control"; period: Period | "trial"; exit: ExitMode };
export type ParallelCell = {
  status: "waiting" | "no_entry" | "open" | "closed";
  entryAt: string | null;
  entryMarketPrice: number | null;
  exitAt: string | null;
  reason: ExitReason | null;
  sold: { at: string; levelPct: number }[];
  returnPct: number | null;
  gap: GapMark | null;
};
export type ParallelRow = {
  watchId: number;
  address: string;
  symbol: string | null;
  image: boolean;
  kind: "chosen" | "control";
  rank: number | null;
  startedAt: string;
  cells: Record<StrategyId, ParallelCell>;
};
export type ParallelAnswer = {
  params: StrategyParams;
  exit: ExitMode;
  summary: Record<StrategyId, StrategyStats>;
  leftOut: Record<StrategyId, number>;
  rows: ParallelRow[];
};

// Compras → Ensayo: the executor's positions with real Jupiter quotes (src/web/exec.ts). Copied by
// hand: that file uses Node types the panel doesn't load.
export type ExecPlan = {
  exit: "simple" | "ladder" | "window";
  take_profit_pct: number;
  stop_loss_pct: number;
  ladder: { at_pct: number; sell_pct: number }[];
  max_hold_hours: number;
  window?: { hours: number; target_hours: number; steps: { at_pct: number; sell_pct: number }[]; trail_pct: number };
};
export type ExecFill = {
  at: string;
  side: "buy" | "sell";
  reason: string | null;
  sol: number;
  sharePct: number;
  returnPct: number | null;
  impactPct: number | null;
  feeBps: number | null;
  router: string | null;
};
export type ExecPosition = {
  id: number;
  address: string;
  symbol: string | null;
  image: boolean;
  openedAt: string;
  status: "open" | "closed";
  closedAt: string | null;
  closeReason: "take_profit" | "stop_loss" | "time" | "peak" | "no_route" | null;
  costSol: number;
  soldSol: number;
  leftPct: number;
  valueSol: number | null;
  pnlSol: number | null;
  pnlPct: number | null;
  peakPct: number | null;
  lowPct: number | null;
  checkedAt: string | null;
  plan: ExecPlan;
  gap: GapMark | null;
  fills: ExecFill[];
};
export type ExecAnswer = {
  settings: { mode: "ensayo"; bankroll_sol: number; size_sol: number; max_open: number | null; max_loss_sol: number | null; check_seconds: number; priority_fee_sol?: number; plan: ExecPlan } | null;
  settingsError: string | null;
  watching: boolean;
  lastCheckAt: string | null;
  loss: { sinceAt: string | null; pnlSol: number; stoppedAt: string | null };
  totals: {
    open: number;
    closed: number;
    investedSol: number;
    pnlSol: number;
    closedPnlSol: number;
    winRatePct: number | null;
    freeSol: number | null;
    walletPnlSol: number; // every position, for the wallet
    leftOut: number; // positions a hole in the data could have changed
  };
  positions: ExecPosition[];
  skips: { at: string; address: string; symbol: string | null; reason: string }[];
};

// Delivery 5: any token by hand (not official).
export type FoundToken = {
  address: string;
  symbol: string;
  name: string;
  dexId: string;
  liquidityUsd: number;
  marketCapUsd: number | null;
  volumeH24: number;
  createdAt: string | null;
  status: string | null; // null = the bot never saw it
};
export type TokenPreview = { symbol: string; name: string; dexId: string; priceUsd: number | null; liquidityUsd: number; marketCapUsd: number | null; volumeH24: number; createdAt: string | null };
export type AnalysisStep = "queued" | "security" | "narrative" | "done" | "failed";
export type AnalysisRequest = { id: number; step: AnalysisStep; requestedAt: string; doneAt: string | null; error: string | null };

// Stars ⭐ and the daily learner (not official).
export type { LearningReport };
export type Affinity = {
  value: number | null; // 0–100, null without a model
  drivers: { feature: string; points: number }[];
  stars: number;
  quality: number | null;
  trainedAt: string | null;
  minStars: number;
  solidStars: number;
};
export type LearningCard = { address: string; symbol: string | null; name: string | null; status: string; image: boolean; affinity: number | null };
export type LearningAnswer = {
  report: LearningReport | null;
  starred: (LearningCard & { starredAt: string })[];
  top: LearningCard[];
  minStars: number;
  solidStars: number;
  minQuality: number;
};

const query = (params: Record<string, string>): string => new URLSearchParams(params).toString();
const listPath = (name: string): string => `/api/lists/${encodeURIComponent(name)}`;

// Compras → Detalle (src/web/detail.ts). Copied by hand: that file uses Node types the panel doesn't load.
export type DetailQuery = { kind: "all" | "chosen" | "control"; period: Period | "trial" };
type DetailExit = { status: "waiting" | "no_entry" | "open" | "closed"; returnPct: number | null; reason: "take_profit" | "stop_loss" | "time" | "peak" | null; gap: GapMark | null };
export type DetailRow = {
  watchId: number;
  address: string;
  symbol: string | null;
  image: boolean;
  kind: "chosen" | "control";
  rank: number | null;
  score: number | null;
  proposedAt: string;
  minutesFromMigration: number | null;
  at: { price: number | null; marketCap: number | null; liquidity: number | null; volumeM5: number | null; volumeH1: number | null; buysM5: number | null; sellsM5: number | null };
  next3h: {
    done: boolean;
    source: "1m" | "5m" | null;
    peakPct: number | null;
    peakMarketCap: number | null;
    minutesToPeak: number | null;
    lowPct: number | null;
    first: "up50" | "down30" | null;
    minutesToUp50: number | null;
    endPct: number | null;
    endMarketCap: number | null;
  };
  rule: { status: "waiting" | "bought" | "no_entry"; minutesAfter: number | null; vsProposalPct: number | null; marketCap: number | null; gap: GapMark | null };
  window: { lateral: DetailExit; atProposal: DetailExit };
};
export type DetailAnswer = { since: string | null; trialSince: string; rows: DetailRow[] };
export const detailCsvUrl = (q: DetailQuery): string => `/api/sim/detail.csv?${new URLSearchParams(q).toString()}`;

export type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };
export type CandlesAnswer =
  | { source: "geckoterminal"; tf: string; cached: boolean; archived?: boolean; candles: Candle[]; supply?: number | null }
  | { source: "snapshots"; points: { at: string; price: number }[]; note?: string; supply?: number | null };

export const api = {
  session: () => call<{ ok: true }>("/api/session"),
  logout: () => call<{ ok: true }>("/api/logout", { method: "POST", body: "{}" }),
  feed: (filter: FeedFilter, before?: number) =>
    call<FeedPage>(`/api/feed?filter=${filter}${before === undefined ? "" : `&before=${before}`}`),
  today: () => call<{ since: string; funnel: Funnel; minScore: number }>("/api/today"),
  watching: () => call<{ items: TokenSummary[] }>("/api/watching"),
  rules: () => call<Rules>("/api/rules"),
  status: () => call<Status>("/api/status"),
  search: (q: string) => call<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  token: (address: string) => call<TokenDetail>(`/api/token/${address}`),
  candles: (address: string, tf: string) => call<CandlesAnswer>(`/api/token/${address}/candles?tf=${tf}`),
  detail: (q: DetailQuery) => call<DetailAnswer>(`/api/sim/detail?${new URLSearchParams(q).toString()}`),
  save: (address: string, list = "general") =>
    call<{ ok: true; lists: string[] }>(`/api/token/${address}/save`, { method: "POST", body: JSON.stringify({ list }) }),
  unsave: (address: string, list = "general") =>
    call<{ ok: true; lists: string[] }>(`/api/token/${address}/save?${query({ list })}`, { method: "DELETE" }),
  editSaved: (address: string, list: string, change: { note?: string | null; moveTo?: string }) =>
    call<{ ok: true; lists: string[] }>(`/api/token/${address}/save`, { method: "PATCH", body: JSON.stringify({ list, ...change }) }),
  buys: (q: BuysQuery) => call<BuysAnswer>(`/api/buys?${query(q)}`),
  blocks: (q: BlocksQuery) => call<BlocksAnswer>(`/api/blocks?${query(q)}`),
  saved: () => call<{ lists: SavedList[]; items: SavedItem[] }>("/api/saved"),
  lists: () => call<{ lists: SavedList[] }>("/api/lists"),
  createList: (name: string) => call<{ ok: true }>("/api/lists", { method: "POST", body: JSON.stringify({ name }) }),
  renameList: (from: string, to: string) => call<{ ok: true }>(listPath(from), { method: "PATCH", body: JSON.stringify({ name: to }) }),
  deleteList: (name: string) => call<{ ok: true; removed: number }>(listPath(name), { method: "DELETE" }),
  statusFull: () => call<FullStatus>("/api/status/full"),
  funnelHours: (period: "24h" | "48h" | "7d") => call<FunnelHours>(`/api/funnel/hours?${query({ period })}`),
  comparisons: () => call<{ horizonHours: number; comparisons: Comparisons }>("/api/comparisons"),
  whatIf: (period: Period) => call<{ horizonHours: number; blocks: WhatIfBlock[] }>(`/api/whatif?${query({ period })}`),
  settings: () => call<{ values: ConfigValues; fields: SettingField[] }>("/api/settings"),
  saveSettings: (changes: { path: string; value: number | string | string[] }[], restart: boolean) =>
    call<SaveResult>("/api/settings", { method: "PUT", body: JSON.stringify({ changes, restart }) }),
  trades: () => call<{ trades: Trade[]; totals: TradeTotals }>("/api/trades"),
  tokenTrades: (address: string) => call<TokenTrades>(`/api/token/${address}/trades`),
  buy: (address: string, req: BuyRequest) => call<{ ok: true }>(`/api/token/${address}/trades`, { method: "POST", body: JSON.stringify(req) }),
  sell: (id: number, part: "half" | "all") => call<{ ok: true }>(`/api/trades/${id}/sell`, { method: "POST", body: JSON.stringify({ part }) }),
  cancelOrder: (id: number) => call<{ ok: true }>(`/api/trades/${id}/cancel`, { method: "POST", body: "{}" }),
  parallel: (q: ParallelQuery) => call<ParallelAnswer>(`/api/parallel?${query(q)}`),
  exec: () => call<ExecAnswer>("/api/exec"),
  searchExternal: (q: string) => call<{ results: FoundToken[] }>(`/api/search/external?${query({ q })}`),
  preview: (address: string) => call<TokenPreview>(`/api/token/${address}/preview`),
  analyze: (address: string) => call<{ ok: true; request: AnalysisRequest }>(`/api/token/${address}/analyze`, { method: "POST", body: "{}" }),
  analysisRequest: (address: string) => call<{ request: AnalysisRequest | null }>(`/api/token/${address}/analyze`),
  star: (address: string) => call<{ ok: true; starredAt: string | null }>(`/api/token/${address}/star`, { method: "POST", body: "{}" }),
  unstar: (address: string) => call<{ ok: true; starredAt: null }>(`/api/token/${address}/star`, { method: "DELETE" }),
  learning: () => call<LearningAnswer>("/api/learning"),
  learningRun: () => call<{ ok: true; report: LearningReport }>("/api/learning/run", { method: "POST", body: "{}" }),
};
