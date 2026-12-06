import { Star } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type LearningReport } from "../api.ts";
import { dateTime, int } from "../format.ts";
import { TEXT } from "../settingsText.ts";

// Ajustes → Puntuación: the weights my stars suggest (option A, 2026-12-06: never applied on their
// own). "Cargar" only fills the form: "¿Y si…?" shows what would change, and nothing is saved
// until I review and save as with any other change.

export function SuggestedWeights({ onLoad }: { onLoad: (weights: Record<string, number>) => void }) {
  const [report, setReport] = useState<LearningReport | null>(null);
  const [solid, setSolid] = useState(20);

  useEffect(() => {
    api.learning().then(
      (r) => {
        setReport(r.report);
        setSolid(r.solidStars);
      },
      (err: unknown) => console.error("[panel] learning failed:", err),
    );
  }, []);

  if (report === null) return null;
  const s = report.suggested;
  if (s === null) {
    return (
      <p className="m-0 flex items-center gap-2 text-sm text-mute">
        <Star size={14} aria-hidden="true" />
        {report.stars < solid
          ? `Con ${int(solid)} estrellas aparecerán aquí pesos sugeridos por ellas (llevas ${int(report.stars)}).`
          : "Sin pesos sugeridos: el modelo aún no distingue tus estrellas del resto mejor que el azar."}
      </p>
    );
  }
  const changes = s.filter((w) => w.suggested !== w.current);
  return (
    <div className="flex flex-col gap-2 rounded-(--radius) bg-bg p-3">
      <span className="flex items-center gap-2 text-sm font-medium">
        <Star size={14} aria-hidden="true" className="text-accent" />
        Sugeridos por tus {int(report.stars)} estrellas · {dateTime(report.ranAt)}
      </span>
      {changes.length === 0 ? (
        <span className="text-sm text-mute">Coinciden con los actuales.</span>
      ) : (
        <>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm">
            {changes.map((w) => (
              <li key={w.name}>
                <span className="text-mute">{TEXT[`score.${w.name}`]?.label ?? w.name}:</span> <span className="num">{int(w.current)}</span> →{" "}
                <span className="num text-accent">{int(w.suggested)}</span>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => onLoad(Object.fromEntries(changes.map((w) => [w.name, w.suggested])))}
            className="min-h-11 cursor-pointer self-start rounded-(--radius) bg-ink px-3.5 text-sm text-bg"
          >
            Cargar en el formulario
          </button>
          <span className="text-xs text-mute">Solo rellena los campos: mira «¿Y si…?» y guarda tú si te convence.</span>
        </>
      )}
    </div>
  );
}
