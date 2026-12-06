import type { ReactNode } from "react";
import { Link } from "wouter";
import { featureInfo, qualityWords } from "../../../src/learning/labels.ts";
import type { Affinity } from "../api.ts";
import { ago, int } from "../format.ts";
import { Block } from "./TickerBlocks.tsx";

// The ticker page's affinity: how much this token looks like my stars, according to the model
// retrained every morning. Not official: it doesn't change the score unless I apply the suggested
// weights in Ajustes.

const Muted = ({ children }: { children: ReactNode }) => <p className="m-0 text-sm text-mute">{children}</p>;

export function AffinityBlock({ a }: { a: Affinity }) {
  if (a.value === null) {
    return (
      <Block id="afinidad" title="afinidad ⭐">
        {a.stars < a.minStars ? (
          <Muted>
            Aún no hay modelo: marca al menos {int(a.minStars)} tokens con ⭐ (llevas {int(a.stars)}). Se entrena cada mañana antes del briefing, o cuando quieras desde{" "}
            <Link href="/analisis#lo-que-buscas">Análisis</Link>.
          </Muted>
        ) : (
          <Muted>Sin datos para medirlo: la IA no llegó a leer este token.</Muted>
        )}
      </Block>
    );
  }

  const max = Math.max(...a.drivers.map((d) => Math.abs(d.points)), 0.01);
  const few = a.stars < a.solidStars;
  return (
    <Block id="afinidad" title="afinidad ⭐" verdict={`${int(a.value)} / 100`} verdictTone={a.value >= 50 ? "accent" : undefined}>
      <Muted>
        Cuánto se parece a tus {int(a.stars)} estrellas tal como el bot lo vio al principio. El modelo {qualityWords(a.quality)}
        {few ? ", con pocos datos" : ""}; entrenado {ago(a.trainedAt)}. No oficial.
      </Muted>
      {a.drivers.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)_140px] items-center gap-x-3 gap-y-1.5 text-sm">
          {a.drivers.map((d) => (
            <div key={d.feature} className="contents">
              <span>{featureInfo(d.feature).label}</span>
              <div className="flex h-1.5 items-center" aria-label={d.points >= 0 ? "acerca a tus estrellas" : "aleja de tus estrellas"}>
                <div className="flex h-1.5 w-1/2 justify-end">{d.points < 0 && <div className="h-1.5 rounded-full bg-down" style={{ width: `${(Math.abs(d.points) / max) * 100}%` }} />}</div>
                <div className="flex h-1.5 w-1/2">{d.points > 0 && <div className="h-1.5 rounded-full bg-up" style={{ width: `${(d.points / max) * 100}%` }} />}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {a.drivers.length > 0 && <Muted>Verde: lo acerca a tus estrellas. Rojo: lo aleja.</Muted>}
    </Block>
  );
}
