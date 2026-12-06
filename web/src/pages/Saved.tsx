import { Pencil, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { api, ApiError, type SavedItem, type SavedList } from "../api.ts";
import { signTone } from "../components/Tabs.tsx";
import { TokenAvatar } from "../components/TokenAvatar.tsx";
import { ago, dateTime, int, pct, price, usd } from "../format.ts";
import { tag } from "../theme.ts";

// My watchlist, in named lists. Saving never copies or deletes a token: it only marks it. Prices
// come live from DexScreener (the bot stops taking them 48 h after a buy).

const GENERAL = "general";
const STATUS: Record<string, string> = { watching: "en vigilancia", dead: "vaciado", expired: "fuera de vigilancia", rejected: "rechazado", manual: "analizado a mano" };

/** The server's words when it refuses (e.g. a repeated list name), else a generic line. */
const problem = (err: unknown): string => (err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : "No se pudo guardar. Mira la consola.");

const button = "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-(--radius) px-3 text-sm";
const input = "min-h-11 min-w-0 rounded-(--radius) bg-surface px-3 text-ink placeholder:text-mute";

function NameForm({ initial, submit, cancel, label }: { initial: string; submit: (name: string) => Promise<void>; cancel: () => void; label: string }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const onSubmit = (e: FormEvent): void => {
    e.preventDefault();
    if (name.trim() === "") return;
    submit(name.trim()).catch((err: unknown) => {
      console.error("[panel] list change failed:", err);
      setError(problem(err));
    });
  };
  return (
    <form onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
      <input aria-label={label} value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoFocus placeholder="Nombre de la lista" className={`${input} bg-bg`} />
      <button type="submit" className={`${button} bg-ink text-bg`}>
        {label}
      </button>
      <button type="button" onClick={cancel} className={`${button} text-mute`}>
        Cancelar
      </button>
      {error !== null && <span className="basis-full text-sm text-down">{error}</span>}
    </form>
  );
}

function NoteEditor({ item, onDone }: { item: SavedItem; onDone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(item.note ?? "");
  const save = (e: FormEvent): void => {
    e.preventDefault();
    api.editSaved(item.address, item.list, { note: text.trim() === "" ? null : text.trim() }).then(
      () => {
        setEditing(false);
        onDone();
      },
      (err: unknown) => console.error("[panel] saving the note failed:", err),
    );
  };
  if (!editing) {
    return (
      <button type="button" onClick={() => setEditing(true)} className="flex min-h-9 cursor-pointer items-start gap-1.5 text-left text-sm text-mute">
        <Pencil size={14} aria-hidden="true" className="mt-1 shrink-0" />
        {item.note !== null ? <span className="text-ink">{item.note}</span> : "Añadir nota"}
      </button>
    );
  }
  return (
    <form onSubmit={save} className="flex flex-col gap-2">
      <textarea aria-label={`Nota sobre $${item.symbol ?? "?"}`} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} rows={2} autoFocus className={`${input} bg-bg py-2`} />
      <div className="flex gap-2">
        <button type="submit" className={`${button} bg-ink text-bg`}>
          Guardar nota
        </button>
        <button type="button" onClick={() => setEditing(false)} className={`${button} text-mute`}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

function ItemRow({ item, lists, reload }: { item: SavedItem; lists: SavedList[]; reload: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const others = lists.filter((l) => l.name !== item.list);
  const move = (to: string): void => {
    api.editSaved(item.address, item.list, { moveTo: to }).then(reload, (err: unknown) => console.error("[panel] move failed:", err));
  };
  const remove = (): void => {
    api.unsave(item.address, item.list).then(reload, (err: unknown) => console.error("[panel] remove failed:", err));
  };
  return (
    <article className="panel flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-x-6 gap-y-3 md:grid-cols-[minmax(0,1fr)_170px_150px_120px] md:items-center">
        <Link href={`/t/${item.address}`} className="col-span-2 flex min-w-0 items-center gap-3 no-underline md:col-span-1">
          <TokenAvatar address={item.address} symbol={item.symbol} image={item.image} size={40} />
          <span className="flex min-w-0 flex-col">
            <span className="truncate font-semibold">
              ${item.symbol ?? "?"} <span className="font-normal text-mute">{item.name}</span>
            </span>
            <span className="text-sm text-mute">
              {STATUS[item.status] ?? item.status}
              {item.score !== null && ` · ${int(item.score)} pts`}
            </span>
          </span>
        </Link>
        <div className="flex flex-col">
          <span className="label">{tag("desde que lo guardaste")}</span>
          <span className={`num text-xl ${signTone(item.changePct)}`}>{pct(item.changePct)}</span>
          <span className="text-xs text-mute">
            {dateTime(item.savedAt)} a {price(item.savedPrice)}
          </span>
        </div>
        <div className="flex flex-col">
          <span className="label">{tag("precio")}</span>
          <span className="num">{price(item.price)}</span>
          <span className={`text-xs ${item.live ? "text-up" : "text-mute"}`}>{item.live ? "en directo" : `última foto ${ago(item.priceAt)}`}</span>
        </div>
        <div className="flex flex-col">
          <span className="label">{tag("liquidez")}</span>
          <span className="num">{usd(item.liquidity)}</span>
          <span className="text-xs text-mute">mcap {usd(item.marketCap)}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_260px]">
          <NoteEditor key={item.note ?? ""} item={item} onDone={reload} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {others.length > 0 && (
            <select
              aria-label={`Mover $${item.symbol ?? "?"} a otra lista`}
              value=""
              onChange={(e) => e.target.value !== "" && move(e.target.value)}
              className="min-h-11 cursor-pointer rounded-(--radius) bg-bg px-2.5 text-sm text-mute"
            >
              <option value="">Mover a…</option>
              {others.map((l) => (
                <option key={l.name} value={l.name}>
                  {l.name}
                </option>
              ))}
            </select>
          )}
          {confirm ? (
            <>
              <button type="button" onClick={remove} className={`${button} bg-down text-bg`}>
                Sí, quitar
              </button>
              <button type="button" onClick={() => setConfirm(false)} className={`${button} text-mute`}>
                No
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirm(true)} className={`${button} text-mute`}>
              Quitar
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

type Mode = { kind: "idle" } | { kind: "new" } | { kind: "rename" } | { kind: "delete" };

export function Saved() {
  const [data, setData] = useState<{ lists: SavedList[]; items: SavedItem[] } | null>(null);
  const [current, setCurrent] = useState(GENERAL);
  const [mode, setMode] = useState<Mode>({ kind: "idle" });

  const reload = useCallback((): void => {
    api.saved().then(setData, (err: unknown) => console.error("[panel] saved failed:", err));
  }, []);

  useEffect(() => {
    reload();
    const timer = setInterval(reload, 60_000);
    return () => clearInterval(timer);
  }, [reload]);

  if (data === null) return <p className="text-mute">Cargando…</p>;
  const list = data.lists.find((l) => l.name === current) ?? data.lists[0];
  const name = list?.name ?? GENERAL;
  const items = data.items.filter((i) => i.list === name);

  const create = async (n: string): Promise<void> => {
    await api.createList(n);
    setMode({ kind: "idle" });
    setCurrent(n);
    reload();
  };
  const rename = async (n: string): Promise<void> => {
    await api.renameList(name, n);
    setMode({ kind: "idle" });
    setCurrent(n);
    reload();
  };
  const remove = (): void => {
    api.deleteList(name).then(
      () => {
        setMode({ kind: "idle" });
        setCurrent(GENERAL);
        reload();
      },
      (err: unknown) => console.error("[panel] deleting the list failed:", err),
    );
  };

  return (
    <div className="flex flex-col gap-(--sec)">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold">Guardados</h1>
        <p className="m-0 max-w-[70ch] text-mute">Lo que decides conservar, sin caducidad. Guarda desde la ficha de un token o con ⭐ en Telegram (va a «general»).</p>
      </header>

      <div className="flex flex-col gap-3">
        <div role="tablist" aria-label="Listas" className="flex flex-wrap items-center gap-x-4 text-sm">
          {data.lists.map((l) => (
            <button
              key={l.name}
              type="button"
              role="tab"
              aria-selected={l.name === name}
              onClick={() => {
                setCurrent(l.name);
                setMode({ kind: "idle" });
              }}
              className={`min-h-11 cursor-pointer ${l.name === name ? "underline underline-offset-4" : "text-mute"}`}
            >
              {l.name}
              <span className="num ml-1.5 text-mute">{int(l.count)}</span>
            </button>
          ))}
          <button type="button" onClick={() => setMode({ kind: "new" })} className={`${button} text-mute`}>
            <Plus size={16} aria-hidden="true" />
            Nueva lista
          </button>
        </div>
        {mode.kind === "new" && <NameForm initial="" label="Crear" submit={create} cancel={() => setMode({ kind: "idle" })} />}
        {mode.kind === "rename" && <NameForm initial={name} label="Renombrar" submit={rename} cancel={() => setMode({ kind: "idle" })} />}
        {mode.kind === "delete" && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm">
              ¿Borrar «{name}»{list !== undefined && list.count > 0 ? ` y quitar sus ${int(list.count)} tokens` : ""}? Los tokens siguen en la base de datos.
            </span>
            <button type="button" onClick={remove} className={`${button} bg-down text-bg`}>
              Sí, borrar
            </button>
            <button type="button" onClick={() => setMode({ kind: "idle" })} className={`${button} text-mute`}>
              Cancelar
            </button>
          </div>
        )}
        {mode.kind === "idle" && name !== GENERAL && (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setMode({ kind: "rename" })} className={`${button} bg-surface`}>
              <Pencil size={14} aria-hidden="true" />
              Renombrar
            </button>
            <button type="button" onClick={() => setMode({ kind: "delete" })} className={`${button} bg-surface`}>
              <Trash2 size={14} aria-hidden="true" />
              Borrar lista
            </button>
          </div>
        )}
      </div>

      <section aria-label={`Lista ${name}`} className="flex flex-col gap-(--gap)">
        {items.length === 0 && <p className="text-mute">Esta lista está vacía.</p>}
        {items.map((i) => (
          <ItemRow key={`${i.address}-${i.list}`} item={i} lists={data.lists} reload={reload} />
        ))}
      </section>
    </div>
  );
}
