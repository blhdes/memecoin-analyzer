import { useEffect, useState } from "react";
import { api, type Comparisons, type FunnelHours } from "../api.ts";
import { CompareBars, METRIC_TEXT, METRICS, type CompareRow, type Metric } from "../components/CompareBars.tsx";
import { HourlyFunnel } from "../components/HourlyFunnel.tsx";
import { StarsSection } from "../components/StarsSection.tsx";
import { Tabs } from "../components/Tabs.tsx";
import { int } from "../format.ts";

// Análisis: the funnel hour by hour (to tune thresholds) and the daily briefing's comparisons as
// charts (to judge the algorithm, the entry rule, the minimum score and the whales signal).

type FunnelPeriod = "24h" | "48h" | "7d";

function cards(c: Comparisons, horizon: number): { title: string; question: string; rows: CompareRow[] }[] {
  return [
    {
      title: "¿Elige bien el algoritmo?",
      question: `Compras con la regla de entrada, cada una juzgada en sus primeras ${horizon} h.`,
      rows: [
        { label: "Elegido (1º)", stats: c.algorithm.chosen, focus: true },
        { label: "2º y 3º del bloque", stats: c.algorithm.secondThird },
        { label: "Uno al azar del bloque", stats: c.algorithm.randomPeer },
        { label: "4º en adelante", stats: c.algorithm.rest },
      ],
    },
    {
      title: "¿Ayuda la regla de entrada?",
      question: `Comprar con la regla frente a comprar al proponer. Esperas cerradas: ${int(c.rule.closed)}; compradas por la regla: ${int(c.rule.bought)}.`,
      rows: [
        { label: "Con la regla", stats: c.rule.withRule, focus: true },
        { label: "Comprando al proponer", stats: c.rule.atProposal },
        { label: "Las que la regla no compró", stats: c.rule.notBoughtByRule },
      ],
    },
    {
      title: "¿Deja fuera buenos la puntuación mínima?",
      question: "Elegidos frente al mejor de cada bloque que no llegó al mínimo, medidos desde la propuesta.",
      rows: [
        { label: "Elegidos", stats: c.minScore.chosen, focus: true },
        { label: "Mejores de bloques sin envío", stats: c.minScore.bestOfSkippedBlocks },
      ],
    },
    {
      title: "¿Importa que vendan las ballenas?",
      question: "Compras según si el top 10 había soltado parte desde el informe de seguridad.",
      rows: [
        { label: "Las ballenas habían vendido", stats: c.whales.exited, focus: true },
        { label: "Las ballenas seguían", stats: c.whales.stayed },
      ],
    },
  ];
}

export function Analysis() {
  const [period, setPeriod] = useState<FunnelPeriod>("24h");
  const [funnel, setFunnel] = useState<FunnelHours | null>(null);
  const [comp, setComp] = useState<{ horizonHours: number; comparisons: Comparisons } | null>(null);
  const [metric, setMetric] = useState<Metric>("medianPeakPct");

  useEffect(() => {
    let current = true;
    const load = (): void => {
      api.funnelHours(period).then(
        (r) => current && setFunnel(r),
        (err: unknown) => console.error("[panel] hourly funnel failed:", err),
      );
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [period]);

  useEffect(() => {
    api.comparisons().then(setComp, (err: unknown) => console.error("[panel] comparisons failed:", err));
  }, []);

  return (
    <div className="flex flex-col gap-(--sec)">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold">Análisis</h1>
        <p className="m-0 max-w-[70ch] text-mute">Para ajustar umbrales y pesos: por dónde se pierden los tokens a lo largo del día, y si las decisiones del bot aciertan más que el azar.</p>
      </header>

      <section aria-labelledby="embudo" className="panel flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="embudo" className="m-0 text-base font-semibold">
            Embudo por horas
          </h2>
          <Tabs
            label="Periodo del embudo"
            value={period}
            onChange={setPeriod}
            options={[
              { id: "24h", label: "24 h" },
              { id: "48h", label: "48 h" },
              { id: "7d", label: "7 días (cada 6 h)" },
            ]}
          />
        </div>
        <p className="m-0 text-sm text-mute">Cada fila tiene su propia escala: la altura compara horas entre sí, no etapas.</p>
        {funnel === null ? <p className="text-mute">Cargando…</p> : <HourlyFunnel data={funnel} />}
      </section>

      <section aria-labelledby="comparaciones" className="flex flex-col gap-(--gap)">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 id="comparaciones" className="m-0 text-base font-semibold">
            Comparaciones
          </h2>
          <Tabs label="Qué medir" value={metric} onChange={setMetric} options={METRICS.map((m) => ({ id: m, label: METRIC_TEXT[m].label }))} />
        </div>
        <p className="m-0 max-w-[75ch] text-sm text-mute">
          Las mismas del briefing diario. Solo cuentan las compras que ya cumplieron su horizonte de {comp === null ? "·" : int(comp.horizonHours)} h, para comparar a todas en el mismo tiempo. En rosa, el grupo por el que se pregunta.
        </p>
        {comp === null ? (
          <p className="text-mute">Cargando…</p>
        ) : (
          <div className="grid items-start gap-(--gap) lg:grid-cols-2">
            {cards(comp.comparisons, comp.horizonHours).map((card) => (
              <article key={card.title} className="panel flex flex-col gap-3">
                <div className="flex flex-col gap-0.5">
                  <h3 className="m-0 text-base font-semibold">{card.title}</h3>
                  <p className="m-0 text-sm text-mute">{card.question}</p>
                </div>
                <CompareBars rows={card.rows} metric={metric} />
              </article>
            ))}
          </div>
        )}
      </section>

      <StarsSection metric={metric} />
    </div>
  );
}
