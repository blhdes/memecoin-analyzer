import { ArrowDown, ArrowUp, RefreshCw, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { featureInfo, featureValue, qualityWords } from "../../../src/learning/labels.ts";
import { api, ApiError, type LearningAnswer, type LearningCard } from "../api.ts";
import { dateTime, int } from "../format.ts";
import { CompareBars, type Metric } from "./CompareBars.tsx";
import { TokenAvatar } from "./TokenAvatar.tsx";

// Análisis → "Lo que buscas": what the daily learner made of my stars. Not official: the official
// score only changes if I load the suggested weights in Ajustes and save them myself.

const NOTE: Record<string, (a: LearningAnswer) => string> = {
  no_stars: () => "Aún no hay estrellas. Márcalas en la ficha de un token con «Es lo que busco».",
  few_stars: (a) =>
    (a.report?.stars ?? 0) < a.minStars
      ? `Llevas ${int(a.report?.stars ?? 0)} estrellas: con menos de ${int(a.minStars)} no aprende nada.`
      : `Llevas ${int(a.report?.stars ?? 0)} estrellas: ya aprende, pero con menos de ${int(a.solidStars)} son pocos datos y no sugiere pesos.`,
  few_others: () => "Faltan candidatos con los que comparar: hacen falta unos 20 leídos por la IA en los últimos 30 días.",
};

function TokenRow({ t, extra }: { t: LearningCard; extra?: string }) {
  return (
    <li>
      <Link href={`/t/${t.address}`} className="flex items-center justify-between gap-3 py-1.5 no-underline">
        <span className="flex min-w-0 items-center gap-2.5">
          <TokenAvatar address={t.address} symbol={t.symbol} image={t.image} size={24} />
          <span className="truncate">
            <span className="font-semibold">${t.symbol ?? "?"}</span> <span className="text-mute">{t.name}</span>
          </span>
        </span>
        <span className="num shrink-0 text-sm text-mute">
          {extra !== undefined && `${extra} · `}
          {t.affinity === null ? "·" : `${int(t.affinity)}/100`}
        </span>
      </Link>
    </li>
  );
}

export function StarsSection({ metric }: { metric: Metric }) {
  const [data, setData] = useState<LearningAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = (): void => {
    api.learning().then(setData, (err: unknown) => console.error("[panel] learning failed:", err));
  };
  useEffect(load, []);

  const retrain = (): void => {
    setBusy(true);
    setError(null);
    api
      .learningRun()
      .then(load, (err: unknown) => {
        console.error("[panel] retraining failed:", err);
        setError(err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : "No se pudo reentrenar.");
      })
      .finally(() => setBusy(false));
  };

  const r = data?.report ?? null;
  const changed = r?.suggested?.filter((s) => s.suggested !== s.current).length ?? 0;

  return (
    <section id="lo-que-buscas" aria-labelledby="lo-que-buscas-h" className="flex scroll-mt-14 flex-col gap-(--gap)">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="lo-que-buscas-h" className="m-0 flex items-center gap-2 text-base font-semibold">
          <Star size={16} aria-hidden="true" className="text-accent" /> Lo que buscas
        </h2>
        <button type="button" onClick={retrain} disabled={busy} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-(--radius) bg-surface px-3.5 text-sm disabled:opacity-60">
          <RefreshCw size={14} aria-hidden="true" className={busy ? "animate-spin" : ""} />
          {busy ? "Entrenando…" : "Reentrenar ahora"}
        </button>
      </div>
      <p className="m-0 max-w-[75ch] text-sm text-mute">
        Cada mañana, antes del briefing, un modelo pequeño compara tus estrellas con los demás candidatos de los últimos 30 días, tal como el bot los vio al principio. No oficial: la
        puntuación solo cambia si cargas los pesos sugeridos en Ajustes y los guardas tú.
        {r !== null && ` Último entreno: ${dateTime(r.ranAt)}.`}
      </p>
      {error !== null && <p className="m-0 text-sm text-down">{error}</p>}
      {data === null && <p className="text-mute">Cargando…</p>}
      {data !== null && r === null && <p className="m-0 text-mute">Aún no se ha entrenado nunca. Marca estrellas y pulsa «Reentrenar ahora», o espera al briefing.</p>}
      {data !== null && r !== null && r.note !== null && <p className="m-0">{NOTE[r.note]?.(data)}</p>}

      {data !== null && r !== null && r.quality !== null && (
        <div className="grid items-start gap-(--gap) lg:grid-cols-2">
          <article className="panel flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h3 className="m-0 text-base font-semibold">En qué se parecen tus estrellas</h3>
              <p className="m-0 text-sm text-mute">
                {int(r.stars)} estrellas{r.lateStars > 0 ? ` (${int(r.lateStars)} de tokens antiguos: solo cuenta su narrativa)` : ""} frente a {int(r.others)} candidatos. El modelo{" "}
                {qualityWords(r.quality)} (medido con tokens que no vio al aprender: {r.quality.toLocaleString("es-ES", { maximumFractionDigits: 2 })}; 0,5 = azar, 1 = perfecto).
              </p>
            </div>
            {r.quality < data.minQuality && <p className="m-0 text-sm text-down">Con esta calidad, las diferencias de abajo pueden ser casualidad.</p>}
            <div className="grid grid-cols-[16px_minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-1.5 text-sm">
              <span />
              <span className="label">señal</span>
              <span className="label text-right">tus ⭐</span>
              <span className="label text-right">el resto</span>
              {r.traits.map((t) => {
                const info = featureInfo(t.feature);
                const Icon = t.coef >= 0 ? ArrowUp : ArrowDown;
                return (
                  <div key={t.feature} className="contents">
                    <Icon size={14} aria-label={t.coef >= 0 ? "más en tus estrellas" : "menos en tus estrellas"} className={t.coef >= 0 ? "text-up" : "text-down"} />
                    <span>{info.label}</span>
                    <span className="num text-right">{featureValue(info.unit, t.stars)}</span>
                    <span className="num text-right text-mute">{featureValue(info.unit, t.others)}</span>
                  </div>
                );
              })}
            </div>
          </article>

          <article className="panel flex flex-col gap-3">
            <div className="flex flex-col gap-0.5">
              <h3 className="m-0 text-base font-semibold">¿Rinden más los que se parecen?</h3>
              <p className="m-0 text-sm text-mute">Sin contar tus estrellas: candidatos con afinidad alta (≥ 50) frente a baja, comprando al proponer.</p>
            </div>
            {r.reality !== null && (
              <CompareBars
                rows={[
                  { label: "Afinidad alta", stats: r.reality.high, focus: true },
                  { label: "Afinidad baja", stats: r.reality.low },
                ]}
                metric={metric}
              />
            )}
            {r.suggested !== null ? (
              <p className="m-0 text-sm">
                {changed === 0 ? "Los pesos sugeridos coinciden con los actuales." : `${int(changed)} pesos de la puntuación cambiarían.`}{" "}
                <Link href="/ajustes#score">Verlos en Ajustes</Link>
              </p>
            ) : (
              <p className="m-0 text-sm text-mute">
                {r.stars < data.solidStars
                  ? `Con ${int(data.solidStars)} estrellas aparecerán pesos sugeridos para la puntuación oficial.`
                  : "Sin pesos sugeridos: mientras el modelo no distinga mejor que el azar, no propone cambios."}
              </p>
            )}
          </article>
        </div>
      )}

      {data !== null && (
        <div className="grid items-start gap-(--gap) lg:grid-cols-2">
          <article className="panel flex flex-col gap-2">
            <h3 className="m-0 text-base font-semibold">Tus estrellas</h3>
            {data.starred.length === 0 ? (
              <p className="m-0 text-sm text-mute">Ninguna todavía.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0">
                {data.starred.map((t) => (
                  <TokenRow key={t.address} t={t} extra={dateTime(t.starredAt)} />
                ))}
              </ul>
            )}
          </article>
          <article className="panel flex flex-col gap-2">
            <h3 className="m-0 text-base font-semibold">Los que más se parecen hoy</h3>
            {data.top.length === 0 ? (
              <p className="m-0 text-sm text-mute">{r?.quality == null ? "Hace falta un modelo entrenado." : "Ningún candidato en las últimas 24 h."}</p>
            ) : (
              <ul className="m-0 flex list-none flex-col p-0">
                {data.top.map((t) => (
                  <TokenRow key={t.address} t={t} />
                ))}
              </ul>
            )}
          </article>
        </div>
      )}
    </section>
  );
}
