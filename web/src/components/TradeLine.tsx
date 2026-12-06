import { useEffect, useState } from "react";
import { Link } from "wouter";
import { api, ApiError, type Trade } from "../api.ts";
import { dateTime, money, pct, price, time } from "../format.ts";
import { tag } from "../theme.ts";
import { signTone } from "./Tabs.tsx";
import { TokenAvatar } from "./TokenAvatar.tsx";

// One manual-simulator trade: an open position (sell half / sell all), a pending "buy if it drops
// to…" order (cancel), or a finished one. Used by Compras → Manuales and by the ticker page.

export const button = "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-(--radius) px-3 text-sm";


const problem = (err: unknown, fallback: string): string => (err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : fallback);

type Action = "half" | "all" | "cancel";
const ACTION_TEXT: Record<Action, { ask: string; confirm: string }> = {
  half: { ask: "Vender la mitad", confirm: "Sí, vender la mitad" },
  all: { ask: "Vender todo", confirm: "Sí, vender todo" },
  cancel: { ask: "Cancelar la orden", confirm: "Sí, cancelar" },
};

function Actions({ t, onChanged }: { t: Trade; onChanged: () => void }) {
  const [armed, setArmed] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A confirmation that isn't used goes away by itself.
  useEffect(() => {
    if (armed === null) return;
    const timer = setTimeout(() => setArmed(null), 4000);
    return () => clearTimeout(timer);
  }, [armed]);

  const run = (a: Action): void => {
    setBusy(true);
    setError(null);
    const call = a === "cancel" ? api.cancelOrder(t.id) : api.sell(t.id, a);
    call
      .then(onChanged, (err: unknown) => {
        console.error(`[panel] manual ${a} of trade ${t.id} failed:`, err);
        setError(problem(err, "No se pudo hacer. Mira la consola."));
      })
      .finally(() => {
        setBusy(false);
        setArmed(null);
      });
  };

  const actions: Action[] = t.status === "open" ? ["half", "all"] : t.status === "pending" ? ["cancel"] : [];
  if (actions.length === 0) return null;
  return (
    <div className="flex flex-col items-start gap-1 lg:items-end">
      <div className="flex flex-wrap gap-2">
        {actions.map((a) =>
          armed === a ? (
            <button key={a} type="button" disabled={busy} onClick={() => run(a)} className={`${button} ${a === "cancel" ? "bg-down" : "bg-ink"} text-bg`}>
              {busy ? "Un momento…" : ACTION_TEXT[a].confirm}
            </button>
          ) : (
            <button key={a} type="button" disabled={busy} onClick={() => setArmed(a)} className={`${button} bg-bg`}>
              {ACTION_TEXT[a].ask}
            </button>
          ),
        )}
      </div>
      {error !== null && <span className="text-sm text-down">{error}</span>}
    </div>
  );
}

function statusText(t: Trade): string {
  const how = t.kind === "limit" ? `orden «si baja a ${price(t.limitPrice)}»` : "compra al momento";
  switch (t.status) {
    case "pending":
      return `orden: compra ${money(t.sizeUsd, false)} si baja a ${price(t.limitPrice)} · caduca ${dateTime(t.expiresAt)}`;
    case "open":
      return `${how} · ${dateTime(t.boughtAt)}${t.sells.length > 0 ? " · ya vendiste una parte" : ""}`;
    case "closed":
      return `${how} · ${dateTime(t.boughtAt)} → vendida ${dateTime(t.closedAt)}`;
    case "cancelled":
      return `orden cancelada · si bajaba a ${price(t.limitPrice)}`;
    case "expired":
      return `orden caducada sin ejecutarse · si bajaba a ${price(t.limitPrice)}`;
  }
}

const COLS = "lg:grid lg:grid-cols-[minmax(200px,1.6fr)_repeat(3,minmax(0,1fr))_auto] lg:items-center lg:gap-4";

function Cell({ label, value, note, tone = "" }: { label: string; value: string; note?: string; tone?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="label">{tag(label)}</span>
      <span className={`num ${tone}`}>{value}</span>
      {note !== undefined && <span className="text-xs text-mute">{note}</span>}
    </div>
  );
}

export function TradeLine({ t, showToken, onChanged }: { t: Trade; showToken: boolean; onChanged: () => void }) {
  const live = t.now === null ? "" : t.now.live ? `DexScreener ${time(t.now.at)}` : `última foto ${time(t.now.at)}`;
  const finished = t.status === "cancelled" || t.status === "expired";
  return (
    <article className={`panel flex flex-wrap items-start gap-x-6 gap-y-3 ${COLS} ${finished ? "opacity-70" : ""}`}>
      <div className="flex min-w-0 basis-full items-center gap-3 lg:basis-auto">
        {showToken && (
          <Link href={`/t/${t.address}`} className="shrink-0 no-underline">
            <TokenAvatar address={t.address} symbol={t.symbol} image={t.image} size={36} />
          </Link>
        )}
        <div className="flex min-w-0 flex-col">
          {showToken && (
            <Link href={`/t/${t.address}`} className="truncate font-semibold no-underline">
              ${t.symbol ?? "?"}
            </Link>
          )}
          <span className="text-sm text-mute">{statusText(t)}</span>
        </div>
      </div>
      {t.status === "pending" ? (
        <>
          <Cell label="ahora" value={price(t.now?.price)} note={live} />
          <Cell label="le falta caer" value={pct(t.toLimitPct)} />
          <span />
        </>
      ) : finished ? (
        <>
          <span />
          <span />
          <span />
        </>
      ) : (
        <>
          <Cell label="entrada" value={price(t.entryPrice)} note={`${money(t.sizeUsd, false)} · mercado ${price(t.marketPrice)}`} />
          <Cell
            label={t.status === "open" ? "ahora" : "última venta"}
            value={t.status === "open" ? price(t.now?.price) : price(t.sells.at(-1)?.marketPrice)}
            note={t.status === "open" ? live : undefined}
          />
          <Cell
            label={t.status === "open" ? "si vendieras ahora" : "resultado"}
            value={money(t.pnlUsd)}
            note={pct(t.pnlPct)}
            tone={signTone(t.pnlUsd)}
          />
        </>
      )}
      <div className="basis-full lg:basis-auto">
        <Actions t={t} onChanged={onChanged} />
      </div>
    </article>
  );
}
