import { Cpu, HardDrive, Radio, type LucideIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type FullStatus, type SourceId } from "../api.ts";
import { ago, dateTime, int, time } from "../format.ts";
import { tag } from "../theme.ts";

// Is everything working? The bot's service, each data source, the local AI and the tower itself.
// Refreshed every 15 s. Official logos only where we have the real file (web/public/logos).

type SourceInfo = { name: string; logo?: string; Icon?: LucideIcon; gives: string; staleMin: number | null };
const SOURCES: Record<SourceId, SourceInfo> = {
  // staleMin: no data for this long means something is off (null: depends on how many candidates come)
  pumpportal: { name: "PumpPortal", Icon: Radio, gives: "migraciones", staleMin: 30 },
  market: { name: "DexScreener", logo: "/logos/dexscreener.png", gives: "fotos de precio", staleMin: 15 },
  rugcheck: { name: "RugCheck", logo: "/logos/rugcheck.png", gives: "informes de seguridad", staleMin: null },
  ollama: { name: "IA local (Ollama)", Icon: Cpu, gives: "tokens descritos", staleMin: null },
};

function Dot({ tone }: { tone: "up" | "down" | "mute" }) {
  return <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${tone === "up" ? "bg-up" : tone === "down" ? "bg-down" : "bg-mute"}`} />;
}

function Meter({ used, total, unit, label }: { used: number; total: number; unit: string; label: string }) {
  const share = total > 0 ? used / total : 0;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="label">{tag(label)}</span>
        <span className="num text-sm">
          {int(used)} / {int(total)} {unit}
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-grid" role="img" aria-label={`${label}: ${Math.round(share * 100)} %`}>
        <div className={`h-1.5 rounded-full ${share > 0.9 ? "bg-down" : "bg-ink"}`} style={{ width: `${Math.max(2, share * 100)}%` }} />
      </div>
    </div>
  );
}

function SourceCard({ s, now }: { s: FullStatus["sources"][number]; now: number }) {
  const info = SOURCES[s.id];
  const silentMin = s.lastWorkAt === null ? null : (now - Date.parse(s.lastWorkAt)) / 60_000;
  const stale = info.staleMin !== null && (silentMin === null || silentMin > info.staleMin);
  const tone = s.down ? "down" : stale ? "mute" : "up";
  const state = s.down ? `Caída desde las ${time(s.downSince)}` : stale ? "Sin datos recientes" : "Funciona";
  return (
    <div className="panel flex flex-col gap-2">
      <div className="flex items-center gap-2.5">
        {info.logo !== undefined ? <img src={info.logo} alt="" width={20} height={20} className="rounded-[4px]" /> : info.Icon !== undefined && <info.Icon size={20} aria-hidden="true" />}
        <span className="font-semibold">{info.name}</span>
      </div>
      <span className="flex items-center gap-2">
        <Dot tone={tone} />
        <span className={s.down ? "text-down" : ""}>{state}</span>
      </span>
      <span className="text-sm text-mute">
        <span className="num text-ink">{int(s.lastHour)}</span> {info.gives} en la última hora · último {ago(s.lastWorkAt, now)}
      </span>
      {(s.errors24h > 0 || s.reconnects24h > 0) && (
        <span className="text-sm text-mute">
          {[s.errors24h > 0 && `${int(s.errors24h)} errores en 24 h`, s.reconnects24h > 0 && `${int(s.reconnects24h)} reconexiones cortas en 24 h`].filter(Boolean).join(" · ")}
        </span>
      )}
    </div>
  );
}

const SOURCE_NAMES: Record<string, string> = { pumpportal: "PumpPortal", market: "DexScreener", rugcheck: "RugCheck", ollama: "IA local" };

function incidentText(e: FullStatus["recent"][number]): { text: string; tone: string } {
  const name = SOURCE_NAMES[e.source ?? ""] ?? e.source ?? "una fuente";
  if (e.type === "source_down") return { text: `Se cae ${name}`, tone: "text-down" };
  if (e.type === "source_up") return { text: `Vuelve ${name}${e.minutes !== null ? ` tras ${int(e.minutes)} min` : ""}`, tone: "text-up" };
  return { text: `Error en ${name}`, tone: "text-down" };
}

export function Status() {
  const [s, setS] = useState<FullStatus | null>(null);
  useEffect(() => {
    const load = (): void => {
      api.statusFull().then(setS, (err: unknown) => console.error("[panel] status failed:", err));
    };
    load();
    const timer = setInterval(load, 15_000);
    return () => clearInterval(timer);
  }, []);
  if (s === null) return <p className="text-mute">Cargando…</p>;

  const now = Date.parse(s.at);
  const running = s.bot.state === "active";
  const model = s.ollama.loaded.find((m) => m.name === s.ollama.model) ?? s.ollama.loaded[0];
  const botLine = !running ? "Bot detenido" : s.bot.paused ? "En marcha, en pausa (sin propuestas)" : "En marcha";

  return (
    <div className="flex flex-col gap-(--sec)">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-semibold">Estado</h1>
        <p className="m-0 text-mute">Se actualiza solo cada 15 s · {time(s.at)}</p>
      </header>

      <section aria-label="Bot" className="panel flex flex-wrap items-center gap-x-10 gap-y-3">
        <span className="flex items-center gap-2.5 text-lg font-semibold">
          <Dot tone={running ? (s.bot.paused ? "mute" : "up") : "down"} />
          {botLine}
        </span>
        <span className="text-sm text-mute">
          {running && s.bot.since !== null && <>desde {dateTime(s.bot.since)} ({ago(s.bot.since, now).replace("hace ", "")}) · </>}
          {s.bot.memoryMb !== null && <>{int(s.bot.memoryMb)} MB de RAM · </>}
          {s.bot.restarts !== null && <>{int(s.bot.restarts)} reinicios automáticos · </>}
          último briefing: {s.bot.lastBriefing ?? "ninguno"}
        </span>
      </section>

      <section aria-label="Fuentes" className="flex flex-col gap-(--gap)">
        <h2 className="label m-0 font-normal">Fuentes de datos</h2>
        <div className="grid gap-(--gap) sm:grid-cols-2 lg:grid-cols-4">
          {s.sources.map((src) => (
            <SourceCard key={src.id} s={src} now={now} />
          ))}
        </div>
      </section>

      <div className="grid items-start gap-(--gap) md:grid-cols-2">
        <section aria-label="IA local y GPU" className="panel flex flex-col gap-3">
          <h2 className="m-0 flex items-center gap-2 text-base font-semibold">
            <Cpu size={18} aria-hidden="true" />
            IA local y GPU
          </h2>
          {!s.ollama.reachable ? (
            <span className="flex items-center gap-2 text-down">
              <Dot tone="down" />
              Ollama no responde
            </span>
          ) : model !== undefined ? (
            <span className="flex flex-wrap items-center gap-2">
              <Dot tone="up" />
              <span className="num">{model.name}</span>
              <span className="text-sm text-mute">
                cargado, {int(model.vramMb)} MB en la GPU · se descarga a las {time(model.expiresAt)} si no hay trabajo
              </span>
            </span>
          ) : (
            <span className="flex flex-wrap items-center gap-2">
              <Dot tone="mute" />
              <span className="num">{s.ollama.model}</span>
              <span className="text-sm text-mute">sin cargar: se carga al describir el próximo token (tras {int(s.ollama.keepAliveMinutes)} min sin uso se descarga)</span>
            </span>
          )}
          {s.gpu !== null ? (
            <>
              <Meter label="VRAM" used={s.gpu.memUsedMb} total={s.gpu.memTotalMb} unit="MB" />
              <span className="text-sm text-mute">
                {s.gpu.name} · uso {int(s.gpu.utilPct)} % · {int(s.gpu.tempC)} °C{s.gpu.powerW !== null ? ` · ${int(s.gpu.powerW)} W` : ""}
              </span>
            </>
          ) : (
            <span className="text-sm text-mute">nvidia-smi no responde</span>
          )}
          {s.ollama.version !== null && <span className="text-xs text-mute">Ollama {s.ollama.version}</span>}
        </section>

        <section aria-label="La torre" className="panel flex flex-col gap-3">
          <h2 className="m-0 flex items-center gap-2 text-base font-semibold">
            <HardDrive size={18} aria-hidden="true" />
            La torre
          </h2>
          <Meter label="RAM" used={s.system.ramUsedMb} total={s.system.ramTotalMb} unit="MB" />
          <Meter label="disco" used={s.system.diskTotalGb - s.system.diskFreeGb} total={s.system.diskTotalGb} unit="GB" />
          <span className="text-sm text-mute">
            encendida hace {int(s.system.uptimeH)} h · carga {s.system.load1.toLocaleString("es-ES")} · base de datos {int(s.system.dbMb)} MB
          </span>
        </section>
      </div>

      <section aria-label="Incidencias" className="flex flex-col gap-(--gap)">
        <h2 className="label m-0 font-normal">Incidencias recientes</h2>
        {s.recent.length === 0 ? (
          <p className="m-0 text-sm text-mute">Ninguna. Las reconexiones cortas de PumpPortal (segundos) se cuentan arriba, no aquí.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {s.recent.map((e) => {
              const it = incidentText(e);
              return (
                <li key={`${e.at}-${e.type}-${e.source ?? ""}`} className="flex flex-wrap items-baseline gap-x-3">
                  <span className="num w-[11ch] shrink-0 text-sm text-mute">{dateTime(e.at)}</span>
                  <span className={it.tone}>{it.text}</span>
                  {e.detail !== null && <span className="min-w-0 truncate text-sm text-mute">{e.detail}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
