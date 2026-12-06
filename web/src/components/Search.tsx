import { Search as SearchIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { api, type FoundToken, type SearchResult } from "../api.ts";
import { ago, dateTime, usd } from "../format.ts";
import { TokenAvatar } from "./TokenAvatar.tsx";

const STATUS: Record<string, string> = { watching: "vigilando", rejected: "rechazado", dead: "muerto", expired: "caducado", manual: "a mano" };
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Search by ticker, name or address: first the tokens the bot knows, then DexScreener for the rest
 * (any Solana token, to analyse by hand). A ticker is not unique, so DexScreener's matches come one
 * per token with their liquidity and age. Pasting an address jumps to its page. "/" focuses it.
 */
export function Search() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [external, setExternal] = useState<FoundToken[]>([]);
  const [externalState, setExternalState] = useState<"idle" | "loading" | "error">("idle");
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
    setExternal([]);
    setExternalState("idle");
    if (term.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const local = setTimeout(() => {
      api.search(term).then(
        (r) => {
          if (!cancelled) setResults(r.results);
        },
        (err: unknown) => console.error("[panel] search failed:", err),
      );
    }, 250); // wait until typing pauses
    // DexScreener is slower and rate-limited: ask only after a longer pause.
    const remote = setTimeout(() => {
      setExternalState("loading");
      api.searchExternal(term).then(
        (r) => {
          if (cancelled) return;
          setExternal(r.results);
          setExternalState("idle");
        },
        (err: unknown) => {
          console.error("[panel] DexScreener search failed:", err);
          if (!cancelled) setExternalState("error");
        },
      );
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(local);
      clearTimeout(remote);
    };
  }, [q]);

  const go = (address: string): void => {
    setQ("");
    setResults([]);
    setExternal([]);
    navigate(`/t/${address}`);
  };

  const known = new Set(results.map((r) => r.address));
  const outside = external.filter((f) => !known.has(f.address));
  const open = results.length > 0 || outside.length > 0 || externalState !== "idle";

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
            if (e.key === "Escape") setQ("");
            if (e.key !== "Enter") return;
            const term = q.trim();
            const first = results[0]?.address ?? outside[0]?.address ?? (ADDRESS.test(term) ? term : undefined);
            if (first !== undefined) go(first);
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
      {open && q.trim().length >= 2 && (
        <div id={listId} className="absolute right-0 z-10 mt-2 flex max-h-[70vh] w-[400px] flex-col overflow-y-auto rounded-(--radius) bg-bg py-2 shadow-lg ring-1 ring-grid">
          {results.length > 0 && (
            <ul className="m-0 flex list-none flex-col p-0">
              {results.map((r) => (
                <li key={r.address}>
                  <Link href={`/t/${r.address}`} onClick={() => go(r.address)} className="flex items-center justify-between gap-4 px-3 py-2 no-underline hover:bg-surface">
                    <span className="flex min-w-0 items-center gap-2.5">
                      <TokenAvatar address={r.address} symbol={r.symbol} image={r.image} size={24} />
                      <span className="truncate">
                        <span className="font-semibold">${r.symbol ?? "?"}</span> <span className="text-mute">{r.name}</span>
                      </span>
                    </span>
                    <span className="num shrink-0 text-sm text-mute">
                      {STATUS[r.status] ?? r.status} · {dateTime(r.migrated_at)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <span className="label px-3 pt-2 pb-1">En DexScreener · sin analizar</span>
          {externalState === "loading" && <span className="px-3 py-2 text-sm text-mute">Buscando…</span>}
          {externalState === "error" && <span className="px-3 py-2 text-sm text-down">DexScreener no responde ahora mismo.</span>}
          {externalState === "idle" && outside.length === 0 && <span className="px-3 py-2 text-sm text-mute">Nada más con ese nombre en Solana.</span>}
          <ul className="m-0 flex list-none flex-col p-0">
            {outside.map((f) => (
              <li key={f.address}>
                <Link href={`/t/${f.address}`} onClick={() => go(f.address)} className="flex items-center justify-between gap-4 px-3 py-2 no-underline hover:bg-surface">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <TokenAvatar address={f.address} symbol={f.symbol} image={false} size={24} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">
                        <span className="font-semibold">${f.symbol}</span> <span className="text-mute">{f.name}</span>
                      </span>
                      <span className="num truncate text-xs text-mute">
                        {f.address.slice(0, 4)}…{f.address.slice(-4)} · {f.createdAt !== null ? ago(f.createdAt) : "edad ?"}
                      </span>
                    </span>
                  </span>
                  <span className="num shrink-0 text-right text-sm text-mute">
                    liq. {usd(f.liquidityUsd)}
                    <br />
                    mc {usd(f.marketCapUsd)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
