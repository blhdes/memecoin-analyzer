import { useEffect, useId, useState } from "react";
import { Link, useLocation } from "wouter";
import { api, type SearchResult } from "../api.ts";
import { dateTime } from "../format.ts";

const STATUS: Record<string, string> = { watching: "vigilando", rejected: "rechazado", dead: "muerto", expired: "caducado" };

/** Search by ticker, name or address. Pasting a full address jumps straight to its page. */
export function Search() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [, navigate] = useLocation();
  const listId = useId();

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(() => {
      api.search(term).then(
        (r) => setResults(r.results),
        (err: unknown) => console.error("[panel] search failed:", err),
      );
    }, 250); // wait until typing pauses
    return () => clearTimeout(timer);
  }, [q]);

  const go = (address: string): void => {
    setQ("");
    setResults([]);
    navigate(`/t/${address}`);
  };

  return (
    <div className="relative min-w-[260px]">
      <label className="flex items-center gap-2 rounded-(--radius) bg-surface px-3 py-2">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="text-mute">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4-4" />
        </svg>
        <span className="sr-only">Buscar</span>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            const first = results[0];
            if (e.key === "Enter" && first !== undefined) go(first.address);
            if (e.key === "Escape") setQ("");
          }}
          placeholder="Ticker o dirección"
          aria-controls={listId}
          className="w-full bg-transparent outline-none placeholder:text-mute"
        />
      </label>
      {results.length > 0 && (
        <ul id={listId} className="absolute right-0 z-10 mt-2 flex w-[360px] flex-col rounded-(--radius) bg-bg py-2 shadow-lg ring-1 ring-grid">
          {results.map((r) => (
            <li key={r.address}>
              <Link href={`/t/${r.address}`} onClick={() => go(r.address)} className="flex justify-between gap-4 px-3 py-2 no-underline hover:bg-surface">
                <span>
                  <span className="font-semibold">${r.symbol ?? "?"}</span> <span className="text-mute">{r.name}</span>
                </span>
                <span className="num text-sm text-mute">
                  {STATUS[r.status] ?? r.status} · {dateTime(r.migrated_at)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
