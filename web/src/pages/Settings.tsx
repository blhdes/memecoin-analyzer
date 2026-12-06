import { Lock, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ScoreWeights } from "../../../src/analysis/scoreFormula.ts";
import { api, ApiError, type SettingField } from "../api.ts";
import { SuggestedWeights } from "../components/SuggestedWeights.tsx";
import { WhatIf } from "../components/WhatIf.tsx";
import { SECTION_OPTIONS, SECTIONS, SYSTEM, TEXT } from "../settingsText.ts";

// Ajustes: config.yaml as a form. Limits come from the bot's own schema; nothing is written until
// "Guardar", which shows every change first, keeps a copy of the old file and restarts the bot.

type Value = number | string | string[];
type Draft = Record<string, Value>;

const getIn = (obj: unknown, path: string): unknown =>
  path.split(".").reduce<unknown>((o, k) => (o !== null && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);

const same = (a: Value | undefined, b: Value | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);

function show(v: Value | undefined): string {
  if (v === undefined) return "·";
  if (Array.isArray(v)) return v.map((x) => SECTION_OPTIONS[x] ?? x).join(", ");
  if (typeof v === "number") return v.toLocaleString("es-ES", { maximumFractionDigits: 4 });
  return v;
}

/** Slider range for a field: the schema's limits, or a sensible span around a weight's sign. */
function rangeOf(f: SettingField, original: Value | undefined): { min: number; max: number; step: number } | null {
  const o = typeof original === "number" ? original : 0;
  const unit = TEXT[f.path]?.unit;
  if (f.path === "score.base") return { min: 0, max: 100, step: 1 };
  if (f.path.startsWith("score.") && unit === "pts") return o >= 0 ? { min: 0, max: Math.max(30, o * 2), step: 1 } : { min: Math.min(-40, o * 2), max: 0, step: 1 };
  if (f.min === null || f.max === null || f.max - f.min > 1000) return null;
  const step = f.type === "integer" ? 1 : f.max <= 10 ? 0.05 : 1;
  return { min: f.min, max: f.max, step };
}

function problem(f: SettingField, v: Value | undefined): string | null {
  if (f.type === "enum-list") return Array.isArray(v) && v.length > 0 ? null : "Elige al menos una.";
  if (f.type === "time") return typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? null : "Formato HH:MM.";
  if (f.type !== "number" && f.type !== "integer") return null;
  if (typeof v !== "number" || !Number.isFinite(v)) return "Escribe un número.";
  if (f.type === "integer" && !Number.isInteger(v)) return "Tiene que ser un número entero.";
  if (f.min !== null && v < f.min) return `Mínimo ${show(f.min)}.`;
  if (f.max !== null && v > f.max) return `Máximo ${show(f.max)}.`;
  return null;
}

/** The score weights in a draft, for the "¿Y si…?" (a blank field counts as 0 while typing). */
function weightsOf(d: Draft): ScoreWeights {
  const n = (key: string): number => {
    const v = d[`score.${key}`];
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
  };
  return {
    base: n("base"),
    dex_paid: n("dex_paid"),
    liquidity: n("liquidity"),
    liquidity_full_usd: n("liquidity_full_usd") || 1,
    buy_pressure: n("buy_pressure"),
    holders: n("holders"),
    holders_full: n("holders_full") || 1,
    coherent_story: n("coherent_story"),
    insiders: n("insiders"),
    creator_holds: n("creator_holds"),
    wash_trading: n("wash_trading"),
    wash_avg_trade_usd: n("wash_avg_trade_usd"),
    copy: n("copy"),
    other_chain: n("other_chain"),
    impersonation: n("impersonation"),
    claims_utility: n("claims_utility"),
  };
}

function FieldControl({ f, value, original, onChange }: { f: SettingField; value: Value | undefined; original: Value | undefined; onChange: (v: Value) => void }) {
  const text = TEXT[f.path];
  const label = text?.label ?? f.path;
  const changed = !same(value, original);
  const error = f.locked ? null : problem(f, value);
  const id = `cfg-${f.path.replace(/\./g, "-")}`;
  const range = rangeOf(f, original);
  const input = "min-h-11 rounded-(--radius) bg-bg px-3 text-ink";

  let control;
  if (f.locked) {
    control = (
      <span className="num flex min-h-11 items-center gap-2 text-mute">
        <Lock size={14} aria-hidden="true" />
        {show(value)}
      </span>
    );
  } else if (f.type === "enum-list") {
    const list = Array.isArray(value) ? value : [];
    control = (
      <div className="flex flex-wrap gap-x-4">
        {(f.options ?? []).map((o) => (
          <label key={o} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={list.includes(o)}
              onChange={(e) => onChange(e.target.checked ? (f.options ?? []).filter((x) => x === o || list.includes(x)) : list.filter((x) => x !== o))}
              className="size-4 accent-accent"
            />
            {SECTION_OPTIONS[o] ?? o}
          </label>
        ))}
      </div>
    );
  } else if (f.type === "time") {
    control = <input id={id} type="time" value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} className={`${input} w-32`} />;
  } else {
    const num = typeof value === "number" ? value : 0;
    control = (
      <div className="flex items-center gap-3">
        {range !== null && (
          <input
            type="range"
            aria-label={label}
            min={range.min}
            max={range.max}
            step={range.step}
            value={num}
            onChange={(e) => onChange(Number(e.target.value))}
            className={`min-w-0 flex-1 ${changed ? "accent-accent" : "accent-mute"}`}
          />
        )}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          value={Number.isFinite(num) ? num : ""}
          step={range?.step ?? "any"}
          onChange={(e) => onChange(e.target.value === "" ? Number.NaN : Number(e.target.value))}
          className={`${input} num ${range !== null ? "w-24" : "w-36"} text-right`}
        />
        {text?.unit !== undefined && <span className="w-6 shrink-0 text-sm text-mute">{text.unit}</span>}
      </div>
    );
  }

  return (
    <div className={`flex flex-col gap-1 border-l-2 pl-3 ${changed ? "border-accent" : "border-transparent"}`}>
      <label htmlFor={id} className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-sm font-medium">{label}</span>
        {changed && (
          <button type="button" onClick={() => original !== undefined && onChange(original)} className="flex cursor-pointer items-center gap-1 text-xs text-mute">
            <RotateCcw size={12} aria-hidden="true" />
            antes {show(original)}
          </button>
        )}
      </label>
      {control}
      {error !== null ? <span className="text-xs text-down">{error}</span> : text?.help !== undefined && <span className="text-xs text-mute">{text.help}</span>}
    </div>
  );
}

export function Settings() {
  const [fields, setFields] = useState<SettingField[] | null>(null);
  const [original, setOriginal] = useState<Draft>({});
  const [draft, setDraft] = useState<Draft>({});
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "up" | "down"; text: string } | null>(null);

  const load = (): void => {
    api.settings().then(
      (r) => {
        const flat: Draft = {};
        for (const f of r.fields) {
          const v = getIn(r.values, f.path);
          if (typeof v === "number" || typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"))) flat[f.path] = v;
        }
        setFields(r.fields);
        setOriginal(flat);
        setDraft(flat);
      },
      (err: unknown) => console.error("[panel] settings failed:", err),
    );
  };
  useEffect(load, []);

  const changes = useMemo(() => (fields ?? []).filter((f) => !f.locked && !same(draft[f.path], original[f.path])), [fields, draft, original]);
  const invalid = changes.some((f) => problem(f, draft[f.path]) !== null);

  const weights = useMemo(() => weightsOf(draft), [draft]);
  const saved = useMemo(() => ({ weights: weightsOf(original), minScore: Number(original["proposals.min_score"] ?? 50) }), [original]);

  if (fields === null) return <p className="text-mute">Cargando…</p>;

  const set = (path: string) => (v: Value): void => setDraft((d) => ({ ...d, [path]: v }));
  // The stars' suggested weights only fill the form; saving stays a manual, reviewed step.
  const loadSuggested = (w: Record<string, number>): void =>
    setDraft((d) => ({ ...d, ...Object.fromEntries(Object.entries(w).map(([k, v]) => [`score.${k}`, v])) }));
  const sectionOf = (f: SettingField): string => (f.locked || SYSTEM.has(f.path) ? "language" : (f.path.split(".")[0] ?? ""));

  const save = (): void => {
    setSaving(true);
    setMessage(null);
    api
      .saveSettings(
        changes.map((f) => ({ path: f.path, value: draft[f.path] ?? "" })),
        true,
      )
      .then(
        (r) => {
          setConfirm(false);
          setMessage(
            r.restarted
              ? { tone: "up", text: `Guardado (${r.changed.length} ${r.changed.length === 1 ? "cambio" : "cambios"}) y bot reiniciado. La versión anterior queda en data/config-history/.` }
              : { tone: "down", text: "Guardado, pero el bot no se pudo reiniciar: reinícialo en la torre (systemctl --user restart memecoin)." },
          );
          load();
        },
        (err: unknown) => {
          console.error("[panel] saving settings failed:", err);
          setMessage({ tone: "down", text: err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : "No se pudo guardar. Mira la consola." });
        },
      )
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex flex-col gap-(--sec) pb-24">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold">Ajustes</h1>
        <p className="m-0 max-w-[70ch] text-mute">
          La configuración del bot (config.yaml). Los límites son los mismos que valida el bot. Nada se aplica hasta guardar: entonces se reinicia el bot, que solo lee los ajustes al arrancar.
        </p>
      </header>
      {message !== null && <p className={`m-0 text-sm ${message.tone === "up" ? "text-up" : "text-down"}`}>{message.text}</p>}

      {SECTIONS.map((s) => {
        const own = fields.filter((f) => sectionOf(f) === s.id);
        if (own.length === 0) return null;
        const grid = (
          <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
            {own.map((f) => (
              <FieldControl key={f.path} f={f} value={draft[f.path]} original={original[f.path]} onChange={set(f.path)} />
            ))}
          </div>
        );
        return (
          <section key={s.id} id={s.id} aria-labelledby={`sec-${s.id}`} className="panel flex scroll-mt-4 flex-col gap-4">
            <div className="flex flex-col gap-0.5">
              <h2 id={`sec-${s.id}`} className="m-0 text-base font-semibold">
                {s.title}
              </h2>
              {s.intro !== undefined && <p className="m-0 text-sm text-mute">{s.intro}</p>}
            </div>
            {s.id === "score" ? (
              <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_420px]">
                {grid}
                <div className="flex flex-col gap-4 xl:sticky xl:top-4">
                  <SuggestedWeights onLoad={loadSuggested} />
                  <WhatIf weights={weights} minScore={Number(draft["proposals.min_score"] ?? 50)} saved={saved} />
                </div>
              </div>
            ) : (
              grid
            )}
          </section>
        );
      })}

      {changes.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 px-5 pb-4 sm:px-10">
          <div className="mx-auto flex max-w-[1200px] flex-col gap-3 rounded-(--radius) bg-surface p-4 shadow-[0_-8px_32px_rgba(0,0,0,0.45)]">
            {confirm && (
              <ul className="m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto p-0 text-sm">
                {changes.map((f) => (
                  <li key={f.path}>
                    <span className="text-mute">{TEXT[f.path]?.label ?? f.path}:</span> <span className="num">{show(original[f.path])}</span> → <span className="num text-accent">{show(draft[f.path])}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm">
                <span className="num">{changes.length}</span> {changes.length === 1 ? "cambio sin guardar" : "cambios sin guardar"}
                {invalid && <span className="text-down"> · hay valores fuera de límite</span>}
              </span>
              <div className="ml-auto flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDraft(original);
                    setConfirm(false);
                  }}
                  className="min-h-11 cursor-pointer rounded-(--radius) px-3 text-sm text-mute"
                >
                  Descartar
                </button>
                {confirm ? (
                  <>
                    <button type="button" onClick={() => setConfirm(false)} className="min-h-11 cursor-pointer rounded-(--radius) px-3 text-sm text-mute">
                      Cancelar
                    </button>
                    <button type="button" disabled={saving || invalid} onClick={save} className="min-h-11 cursor-pointer rounded-(--radius) bg-accent px-4 text-sm font-medium text-bg disabled:opacity-50">
                      {saving ? "Guardando…" : "Sí, guardar y reiniciar el bot"}
                    </button>
                  </>
                ) : (
                  <button type="button" disabled={invalid} onClick={() => setConfirm(true)} className="min-h-11 cursor-pointer rounded-(--radius) bg-ink px-4 text-sm font-medium text-bg disabled:opacity-50">
                    Revisar y guardar
                  </button>
                )}
              </div>
            </div>
            {confirm && <span className="text-xs text-mute">El bot tarda unos segundos en volver. Las esperas y compras simuladas siguen en la base de datos.</span>}
          </div>
        </div>
      )}
    </div>
  );
}
