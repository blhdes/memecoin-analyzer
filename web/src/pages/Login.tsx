import { useState, type FormEvent } from "react";
import { api } from "../api.ts";

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    }).catch((err: unknown) => {
      console.error("[panel] login request failed:", err);
      return null;
    });
    setBusy(false);
    if (res === null) return setError("No hay conexión con la torre.");
    if (res.ok) return onDone();
    const body = (await res.json().catch(() => ({}))) as { error?: string; retryInMin?: number };
    setError(body.error === "locked" ? `Demasiados intentos. Prueba en ${body.retryInMin ?? 15} min.` : "Contraseña incorrecta.");
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-(--sec) px-6">
      <h1 className="text-xl font-semibold">Memecoin Analyzer</h1>
      <form onSubmit={submit} className="flex flex-col gap-(--gap)">
        <label htmlFor="password" className="label">
          Contraseña
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="min-h-11 rounded-(--radius) bg-surface px-3 outline-none"
        />
        {error !== null && <p className="text-down">{error}</p>}
        <button type="submit" disabled={busy || password.length === 0} className="min-h-11 cursor-pointer rounded-(--radius) bg-ink text-bg disabled:opacity-50">
          {busy ? "Entrando…" : "Entrar"}
        </button>
      </form>
      <p className="text-sm text-mute">Solo simulación: este panel nunca mueve dinero real.</p>
    </main>
  );
}
