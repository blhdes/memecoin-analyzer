import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type FeedFilter, type FeedItem, type FeedPage, type Funnel, type Rules, type TokenSummary } from "../api.ts";
import { groupFeed, SystemCard, TokenCard } from "../components/FeedCards.tsx";
import { FunnelBars } from "../components/FunnelBars.tsx";
import { Watching } from "../components/Watching.tsx";

const FILTERS: { id: FeedFilter; label: string }[] = [
  { id: "all", label: "Todo" },
  { id: "proposals", label: "Propuestas" },
  { id: "rejections", label: "Rechazos" },
  { id: "buys", label: "Compras" },
  { id: "sources", label: "Fuentes" },
];
const PAGE = 50;

/** Today's funnel and the watched tokens, refreshed every minute. */
function useMinuteData() {
  const [today, setToday] = useState<{ funnel: Funnel; minScore: number } | null>(null);
  const [watching, setWatching] = useState<TokenSummary[] | null>(null);
  useEffect(() => {
    const load = (): void => {
      api.today().then(setToday, (err: unknown) => console.error("[panel] today failed:", err));
      api.watching().then((r) => setWatching(r.items), (err: unknown) => console.error("[panel] watching failed:", err));
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, []);
  return { today, watching };
}

export function Feed() {
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [items, setItems] = useState<FeedItem[]>([]);
  const [tokens, setTokens] = useState<Record<string, TokenSummary>>({});
  const [rules, setRules] = useState<Rules | null>(null);
  const [live, setLive] = useState(false);
  const [more, setMore] = useState(true);
  const { today, watching } = useMinuteData();

  useEffect(() => {
    api.rules().then(setRules, (err: unknown) => console.error("[panel] rules failed:", err));
  }, []);

  useEffect(() => {
    setItems([]);
    setMore(true);
    api.feed(filter).then(
      (r) => {
        setItems(r.items);
        setTokens((old) => ({ ...old, ...r.tokens }));
        setMore(r.items.length === PAGE);
      },
      (err: unknown) => console.error("[panel] feed failed:", err),
    );
    // New events arrive by themselves (Server-Sent Events); the browser reconnects if it drops.
    const source = new EventSource(`/api/feed/live?filter=${filter}`);
    source.addEventListener("ready", () => setLive(true));
    source.addEventListener("items", (e) => {
      const fresh = JSON.parse(e.data as string) as FeedPage;
      setItems((old) => [...fresh.items.filter((n) => !old.some((o) => o.id === n.id)), ...old]);
      setTokens((old) => ({ ...old, ...fresh.tokens }));
    });
    source.onerror = () => setLive(false);
    return () => source.close();
  }, [filter]);

  const loadMore = useCallback(() => {
    const last = items.at(-1);
    if (last === undefined) return;
    api.feed(filter, last.id).then(
      (r) => {
        setItems((old) => [...old, ...r.items]);
        setTokens((old) => ({ ...old, ...r.tokens }));
        setMore(r.items.length === PAGE);
      },
      (err: unknown) => console.error("[panel] older feed failed:", err),
    );
  }, [filter, items]);

  const groups = useMemo(() => groupFeed(items), [items]);
  // The watching list is refreshed every minute: its prices are fresher than the feed's.
  const summaries = useMemo(() => ({ ...tokens, ...Object.fromEntries((watching ?? []).map((s) => [s.address, s])) }), [tokens, watching]);

  return (
    <div className="flex flex-col gap-(--sec)">
      <h1 className="sr-only">Feed</h1>
      {today !== null && <FunnelBars funnel={today.funnel} minScore={today.minScore} />}
      <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-label="Feed" className="flex min-w-0 flex-col gap-(--gap)">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="tablist" aria-label="Filtrar el feed" className="flex flex-wrap gap-4 text-sm">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === f.id}
                  onClick={() => setFilter(f.id)}
                  className={`min-h-11 cursor-pointer ${filter === f.id ? "underline underline-offset-4" : "text-mute"}`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <span className={`text-sm ${live ? "text-up" : "text-mute"}`}>{live ? "En directo" : "Reconectando…"}</span>
          </div>
          {items.length === 0 && <p className="text-mute">Nada todavía. Lo nuevo aparecerá aquí solo.</p>}
          {groups.map((g) =>
            g.kind === "token" ? (
              <TokenCard key={`t-${g.address}`} group={g} summary={summaries[g.address]} limits={rules?.security ?? null} />
            ) : (
              <SystemCard key={`s-${g.items[0]?.id ?? 0}`} items={g.items} minScore={today?.minScore ?? null} />
            ),
          )}
          {more && items.length > 0 && (
            <button type="button" onClick={loadMore} className="min-h-11 cursor-pointer self-start text-mute underline underline-offset-4">
              Cargar anteriores
            </button>
          )}
        </section>
        <Watching items={watching} rules={rules?.entry ?? null} className="order-first lg:order-none" />
      </div>
    </div>
  );
}
