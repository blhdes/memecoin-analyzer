import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { api, type FeedFilter, type FeedItem, type Funnel } from "../api.ts";
import { describe, toneClass } from "../events.ts";
import { dateTime, int } from "../format.ts";
import { tag } from "../theme.ts";

const FILTERS: { id: FeedFilter; label: string }[] = [
  { id: "all", label: "Todo" },
  { id: "proposals", label: "Propuestas" },
  { id: "rejections", label: "Rechazos" },
  { id: "buys", label: "Compras" },
  { id: "sources", label: "Fuentes" },
];

function Item({ item }: { item: FeedItem }) {
  const d = describe(item);
  return (
    <article className="flex gap-3.5 rounded-(--radius) py-(--pad)">
      <time dateTime={item.at} className="num shrink-0 pt-0.5 text-sm text-mute">
        {dateTime(item.at)}
      </time>
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <span className={`label font-medium ${toneClass[d.tone]}`}>{tag(d.label)}</span>
          {item.address !== null && (
            <Link href={`/t/${item.address}`} className="font-semibold text-accent no-underline">
              ${item.symbol ?? `${item.address.slice(0, 6)}…`}
            </Link>
          )}
        </div>
        {d.text !== "" && <p className="m-0 break-words">{d.text}</p>}
        {d.meta !== null && <p className="num m-0 text-sm break-words text-mute">{d.meta}</p>}
      </div>
    </article>
  );
}

function Today() {
  const [f, setF] = useState<Funnel | null>(null);
  useEffect(() => {
    const load = (): void => {
      api.today().then((r) => setF(r.funnel), (err: unknown) => console.error("[panel] today failed:", err));
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, []);
  if (f === null) return null;
  return (
    <p className="num m-0 text-sm text-mute">
      Hoy: {int(f.migrations)} migraciones · {int(f.drained)} vaciadas · {int(f.candidates)} candidatos · {int(f.rejected)} rechazados ·{" "}
      {int(f.proposals)} {f.proposals === 1 ? "propuesta" : "propuestas"}
    </p>
  );
}

export function Feed() {
  const [filter, setFilter] = useState<FeedFilter>("all");
  const [items, setItems] = useState<FeedItem[]>([]);
  const [live, setLive] = useState(false);
  const [more, setMore] = useState(true);

  useEffect(() => {
    setItems([]);
    setMore(true);
    api.feed(filter).then(
      (r) => {
        setItems(r.items);
        setMore(r.items.length === 50);
      },
      (err: unknown) => console.error("[panel] feed failed:", err),
    );
    // New events arrive by themselves (Server-Sent Events); the browser reconnects if it drops.
    const source = new EventSource(`/api/feed/live?filter=${filter}`);
    source.addEventListener("ready", () => setLive(true));
    source.addEventListener("items", (e) => {
      const fresh = JSON.parse(e.data as string) as FeedItem[];
      setItems((old) => [...fresh.filter((n) => !old.some((o) => o.id === n.id)), ...old]);
    });
    source.onerror = () => setLive(false);
    return () => source.close();
  }, [filter]);

  const loadMore = useCallback(() => {
    const last = items[items.length - 1];
    if (last === undefined) return;
    api.feed(filter, last.id).then(
      (r) => {
        setItems((old) => [...old, ...r.items]);
        setMore(r.items.length === 50);
      },
      (err: unknown) => console.error("[panel] older feed failed:", err),
    );
  }, [filter, items]);

  return (
    <section className="mx-auto flex max-w-[720px] flex-col gap-(--gap)">
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 text-2xl font-semibold">Feed</h1>
        <Today />
      </div>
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
        <span className="text-sm text-mute">{live ? "En directo" : "Reconectando…"}</span>
      </div>
      {items.length === 0 && <p className="text-mute">Nada todavía. Lo nuevo aparecerá aquí solo.</p>}
      <div className="flex flex-col">
        {items.map((item) => (
          <Item key={item.id} item={item} />
        ))}
      </div>
      {more && items.length > 0 && (
        <button type="button" onClick={loadMore} className="min-h-11 cursor-pointer self-start text-mute underline underline-offset-4">
          Cargar anteriores
        </button>
      )}
    </section>
  );
}
