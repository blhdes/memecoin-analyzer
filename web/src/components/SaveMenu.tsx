import { Bookmark, Check, ChevronDown, Plus } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type SavedList } from "../api.ts";

// The ticker page's save button: one click saves to "general"; the arrow opens every list, to tick
// the ones the token belongs to or create a new one on the spot.

const GENERAL = "general";

export function SaveMenu({ address, lists, onChange }: { address: string; lists: string[]; onChange: (lists: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<SavedList[] | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const saved = lists.length > 0;

  useEffect(() => {
    if (!open) return;
    api.lists().then((r) => setAll(r.lists), (err: unknown) => console.error("[panel] lists failed:", err));
    // Closes when clicking anywhere else or pressing Escape.
    const away = (e: MouseEvent): void => {
      if (box.current !== null && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const toggle = (list: string): void => {
    (lists.includes(list) ? api.unsave(address, list) : api.save(address, list))
      .then((r) => {
        onChange(r.lists);
        return api.lists().then((l) => setAll(l.lists)); // the counts changed
      })
      .catch((err: unknown) => console.error("[panel] save failed:", err));
  };

  const create = (e: FormEvent): void => {
    e.preventDefault();
    const n = name.trim();
    if (n === "") return;
    setError(null);
    api
      .createList(n)
      .then(() => api.save(address, n))
      .then(
        (r) => {
          onChange(r.lists);
          setName("");
          return api.lists().then((l) => setAll(l.lists));
        },
        (err: unknown) => {
          console.error("[panel] new list failed:", err);
          setError(err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : "No se pudo crear la lista.");
        },
      );
  };

  const label = !saved ? "Guardar" : lists.length === 1 && lists[0] === GENERAL ? "Guardado" : `Guardado en ${lists.length === 1 ? `«${lists[0]}»` : `${lists.length} listas`}`;

  return (
    <div ref={box} className="relative flex">
      <button
        type="button"
        onClick={() => (saved ? setOpen(!open) : toggle(GENERAL))}
        aria-pressed={saved}
        className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-l-(--radius) pr-3 pl-4 ${saved ? "bg-surface" : "bg-ink text-bg"}`}
      >
        <Bookmark size={16} aria-hidden="true" fill={saved ? "currentColor" : "none"} />
        {label}
      </button>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label="Elegir listas"
        className={`flex min-h-11 cursor-pointer items-center rounded-r-(--radius) px-2.5 ${saved ? "bg-surface" : "bg-ink text-bg"} border-l border-bg`}
      >
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute top-full left-0 z-20 mt-2 flex w-72 flex-col gap-1 rounded-(--radius) bg-surface p-2 shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
          <span className="label px-2 py-1">Listas</span>
          {all === null && <span className="px-2 py-1 text-sm text-mute">Cargando…</span>}
          {all?.map((l) => {
            const on = lists.includes(l.name);
            return (
              <button
                key={l.name}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => toggle(l.name)}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-(--radius) px-2 text-left hover:bg-grid"
              >
                <span className={`flex size-5 items-center justify-center rounded-[4px] ${on ? "bg-accent text-bg" : "bg-grid"}`} aria-hidden="true">
                  {on && <Check size={14} />}
                </span>
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="num text-sm text-mute">{l.count}</span>
              </button>
            );
          })}
          <form onSubmit={create} className="mt-1 flex items-center gap-1.5">
            <input
              aria-label="Nueva lista"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={40}
              placeholder="Nueva lista…"
              className="min-h-11 min-w-0 flex-1 rounded-(--radius) bg-bg px-3 text-ink placeholder:text-mute"
            />
            <button type="submit" aria-label="Crear la lista y guardar aquí" className="flex size-11 cursor-pointer items-center justify-center rounded-(--radius) bg-ink text-bg">
              <Plus size={18} aria-hidden="true" />
            </button>
          </form>
          {error !== null && <span className="px-2 text-sm text-down">{error}</span>}
        </div>
      )}
    </div>
  );
}
