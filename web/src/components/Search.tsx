import { Search as SearchIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { api, type SearchResult } from "../api.ts";
import { dateTime } from "../format.ts";
import { TokenAvatar } from "./TokenAvatar.tsx";

const STATUS: Record<string, string> = { watching: "vigilando", rejected: "rechazado", dead: "muerto", expired: "caducado" };

/** Search by ticker, name or address. Pasting a full address jumps straight to its page. "/" focuses it. */
export function Search() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [, navigate] = useLocation();
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null;
      const typing = target !== null && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (e.key !== "/" || typing || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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
        <SearchIcon size={16} aria-hidden="true" className="shrink-0 text-mute" />
        <span className="sr-only">Buscar</span>
        <input
          ref={input}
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
        {q === "" && (
          <kbd aria-hidden="true" className="num rounded bg-bg px-1.5 text-xs text-mute">
            /
          </kbd>
        )}
      </label>
      {results.length > 0 && (
        <ul id={listId} className="absolute right-0 z-10 mt-2 flex w-[360px] flex-col rounded-(--radius) bg-bg py-2 shadow-lg ring-1 ring-grid">
          {results.map((r) => (
            <li key={r.address}>
              <Link href={`/t/${r.address}`} onClick={() => go(r.address)} className="flex items-center justify-between gap-4 px-3 py-2 no-underline hover:bg-surface">
                <span className="flex min-w-0 items-center gap-2.5">
                  <TokenAvatar address={r.address} symbol={r.symbol} image={r.image} size={24} />
                  <span className="truncate">
                    <span className="font-semibold">${r.symbol ?? "?"}</span> <span className="text-mute">{r.name}</span>
                  </span>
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
