import { Star } from "lucide-react";
import { useState } from "react";
import { api } from "../api.ts";

// ⭐ "Es lo que busco": an example for the daily learner. Not the same as saving (that's following
// it). The learner reads the token as the bot first saw it, so starring after a pump is fine.

export function StarButton({ address, starredAt, onChange }: { address: string; starredAt: string | null; onChange: (starredAt: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const on = starredAt !== null;

  const toggle = (): void => {
    setBusy(true);
    (on ? api.unstar(address) : api.star(address))
      .then((r) => onChange(r.starredAt))
      .catch((err: unknown) => console.error("[panel] star failed:", err))
      .finally(() => setBusy(false));
  };

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={busy}
      aria-pressed={on}
      title={on ? "Quitar la estrella" : "Marcar como el tipo de memecoin que buscamos: el bot aprende de estas cada mañana"}
      className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-(--radius) px-4 disabled:opacity-60 ${on ? "bg-surface text-accent" : "bg-surface"}`}
    >
      <Star size={16} aria-hidden="true" fill={on ? "currentColor" : "none"} />
      {on ? "Lo que busco" : "Es lo que busco"}
    </button>
  );
}
