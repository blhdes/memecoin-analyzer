import { LoaderCircle, RefreshCw, ScanSearch } from "lucide-react";
import { useEffect, useState } from "react";
import { api, ApiError, LoginRequired, type AnalysisRequest, type AnalysisStep, type TokenDetail, type TokenPreview } from "../api.ts";
import { ago, dateTime, price, usd } from "../format.ts";
import { TokenAvatar } from "./TokenAvatar.tsx";

// Analyses by hand: any Solana token, searched in the panel. The bot runs them with the same code as
// the pipeline (security, AI, score) but they are never official: no blocks, proposals or buys.

const RUNNING: ReadonlySet<AnalysisStep> = new Set(["queued", "security", "narrative"]);
const STEP_TEXT: Record<AnalysisStep, string> = {
  queued: "En cola: el bot lo coge en unos segundos…",
  security: "Revisando la seguridad (RugCheck) y el mercado…",
  narrative: "La IA local lo está leyendo (si estaba descargada, tarda unos 30 s)…",
  done: "Análisis listo.",
  failed: "El análisis falló.",
};

const messageOf = (err: unknown, fallback: string): string =>
  err instanceof ApiError && err.serverMessage !== null ? err.serverMessage : fallback;

/** Follows a request until it's done or failed, then calls `onFinished` once. */
function useRequest(address: string, initial: AnalysisRequest | null, onFinished: () => void) {
  const [request, setRequest] = useState<AnalysisRequest | null>(initial);
  const running = request !== null && RUNNING.has(request.step);

  useEffect(() => setRequest(initial), [initial]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      api.analysisRequest(address).then(
        (r) => {
          setRequest(r.request);
          if (r.request !== null && !RUNNING.has(r.request.step)) onFinished();
        },
        (err: unknown) => console.error("[panel] analysis status failed:", err),
      );
    }, 2000);
    return () => clearInterval(timer);
  }, [address, running, onFinished]);

  return { request, setRequest, running };
}

function Progress({ request }: { request: AnalysisRequest }) {
  const running = RUNNING.has(request.step);
  return (
    <p className={`m-0 flex items-center gap-2 text-sm ${request.step === "failed" ? "text-down" : "text-mute"}`} role="status">
      {running && <LoaderCircle size={16} aria-hidden="true" className="animate-spin" />}
      {STEP_TEXT[request.step]}
      {request.step === "failed" && request.error !== null && <span className="text-mute">{request.error}</span>}
    </p>
  );
}

function AnalyzeButton({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="flex min-h-11 cursor-pointer items-center gap-2 self-start rounded-(--radius) bg-ink px-4 text-bg disabled:cursor-default disabled:opacity-60"
    >
      {label === "Analizar" ? <ScanSearch size={16} aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
      {label}
    </button>
  );
}

/** A token the bot never saw: DexScreener's numbers and an "Analizar" button. */
export function UnknownToken({ address, onCreated }: { address: string; onCreated: () => void }) {
  const [preview, setPreview] = useState<TokenPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPreview(null);
    setError(null);
    api.preview(address).then(setPreview, (err: unknown) => {
      if (err instanceof LoginRequired) return;
      console.error("[panel] preview failed:", err);
      setError(messageOf(err, "No pude consultar este token."));
    });
  }, [address]);

  const analyze = (): void => {
    setBusy(true);
    setError(null);
    api.analyze(address).then(onCreated, (err: unknown) => {
      console.error("[panel] analyze failed:", err);
      setError(messageOf(err, "No se pudo pedir el análisis."));
      setBusy(false);
    });
  };

  if (preview === null && error === null) return <p className="text-mute">Buscando el token en DexScreener…</p>;

  return (
    <article className="flex max-w-[70ch] flex-col gap-(--sec)">
      {preview !== null && (
        <header className="flex items-center gap-4">
          <TokenAvatar address={address} symbol={preview.symbol} image={false} size={64} />
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="m-0 text-2xl font-semibold">
              ${preview.symbol} <span className="font-normal text-mute">{preview.name}</span>
            </h1>
            <span className="text-sm text-mute">
              {preview.createdAt !== null ? `primer pool ${dateTime(preview.createdAt)} · ${ago(preview.createdAt)}` : "fecha de creación desconocida"} · {preview.dexId}
            </span>
          </div>
        </header>
      )}
      {preview !== null && (
        <p className="m-0 flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <span>
            <span className="text-mute">precio</span> <span className="num">{price(preview.priceUsd)}</span>
          </span>
          <span>
            <span className="text-mute">liquidez</span> <span className="num">{usd(preview.liquidityUsd)}</span>
          </span>
          <span>
            <span className="text-mute">market cap</span> <span className="num">{usd(preview.marketCapUsd)}</span>
          </span>
          <span>
            <span className="text-mute">volumen 24 h</span> <span className="num">{usd(preview.volumeH24)}</span>
          </span>
        </p>
      )}
      <div className="panel flex flex-col gap-3">
        <p className="m-0">
          El bot no ha visto este token. Puedes analizarlo igual: seguridad, IA y puntuación, con el mismo código que usa con los demás.
        </p>
        <p className="m-0 text-sm text-mute">
          No cuenta en lo oficial: no entra en bloques, propuestas, compras simuladas ni en el briefing. Después podrás guardarlo y usar el simulador manual.
        </p>
        {preview !== null && <AnalyzeButton label="Analizar" busy={busy} onClick={analyze} />}
        {error !== null && <p className="m-0 text-sm text-down">{error}</p>}
      </div>
    </article>
  );
}

/** The ficha of a token analysed by hand: when, a reminder that it isn't official, and "Volver a analizar". */
export function ManualBanner({ d, onFinished }: { d: TokenDetail; onFinished: () => void }) {
  const { request, setRequest, running } = useRequest(d.token.address, d.request, onFinished);
  const [error, setError] = useState<string | null>(null);

  const again = (): void => {
    setError(null);
    api.analyze(d.token.address).then(
      (r) => setRequest(r.request),
      (err: unknown) => {
        console.error("[panel] analyze again failed:", err);
        setError(messageOf(err, "No se pudo pedir el análisis."));
      },
    );
  };

  return (
    <div className="panel flex flex-col gap-2.5">
      <p className="m-0">
        {d.analysis !== null ? `Analizado a mano el ${dateTime(d.analysis.analyzedAt)}.` : "Análisis a mano pedido."}{" "}
        <span className="text-mute">No cuenta en lo oficial: no entra en bloques, propuestas, compras simuladas ni en el briefing.</span>
      </p>
      {d.analysis?.narrative?.impersonation === true && (
        <p className="m-0 text-sm text-mute">
          Ojo con «suplanta a alguien»: la IA solo lee nombre y descripción y no sabe qué dirección es la oficial. En un token antiguo con muchos holders suele ser un
          falso positivo (resta {Math.abs(d.rules.score.impersonation ?? 0)} pts).
        </p>
      )}
      {request !== null && (running || request.step === "failed") && <Progress request={request} />}
      {!running && <AnalyzeButton label="Volver a analizar" busy={false} onClick={again} />}
      {error !== null && <p className="m-0 text-sm text-down">{error}</p>}
    </div>
  );
}
