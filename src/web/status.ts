import { execFile } from "node:child_process";
import { statSync, statfsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { freemem, loadavg, totalmem, uptime } from "node:os";
import { dirname } from "node:path";
import { z } from "zod";
import type { Config } from "../config.ts";

// The "Estado" page: is everything working? The bot's service, each data source (judged from what
// the bot logged and from its latest data), the local AI in Ollama and the GPU. Cached 10 s.

const CACHE_MS = 10_000;
const HOUR = 3_600_000;
const BLIP_MS = 120_000; // a PumpPortal drop shorter than this is a routine reconnect, not an incident

type SourceId = "pumpportal" | "market" | "rugcheck" | "ollama";

export type SourceStatus = {
  id: SourceId;
  down: boolean; // the bot's last alert for it was "down"
  downSince: string | null;
  lastWorkAt: string | null; // latest data it gave us
  lastHour: number; // how much it gave in the last hour
  errors24h: number; // logged source_error events
  reconnects24h: number; // PumpPortal only: short drops it recovered from by itself
};

export type FullStatus = {
  at: string;
  bot: { state: string; since: string | null; memoryMb: number | null; restarts: number | null; paused: boolean; lastBriefing: string | null };
  sources: SourceStatus[];
  ollama: {
    reachable: boolean;
    version: string | null;
    model: string;
    keepAliveMinutes: number;
    loaded: { name: string; sizeMb: number; vramMb: number; expiresAt: string | null }[];
  };
  gpu: { name: string; memUsedMb: number; memTotalMb: number; utilPct: number; tempC: number; powerW: number | null } | null;
  system: {
    uptimeH: number;
    load1: number;
    ramUsedMb: number;
    ramTotalMb: number;
    dbMb: number;
    diskFreeGb: number;
    diskTotalGb: number;
  };
  recent: { at: string; type: string; source: string | null; detail: string | null; minutes: number | null }[];
};

type SourceEvent = FullStatus["recent"][number];

/** Drops PumpPortal down/up pairs shorter than BLIP_MS (counted apart) and notes how long each outage lasted. */
function incidents(newestFirst: SourceEvent[], dayAgo: string): { recent: SourceEvent[]; reconnects24h: number } {
  const events = [...newestFirst].reverse();
  const hidden = new Set<SourceEvent>();
  let reconnects24h = 0;
  events.forEach((e, i) => {
    if (e.type !== "source_down") return;
    const up = events.slice(i + 1).find((x) => x.source === e.source && x.type === "source_up");
    if (up === undefined) return;
    const ms = Date.parse(up.at) - Date.parse(e.at);
    if (e.source === "pumpportal" && ms < BLIP_MS) {
      hidden.add(e).add(up);
      if (e.at >= dayAgo) reconnects24h++;
      return;
    }
    up.minutes = Math.max(1, Math.round(ms / 60_000));
  });
  return { recent: newestFirst.filter((e) => !hidden.has(e)).slice(0, 20), reconnects24h };
}

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 3000 }, (err, stdout) => {
      if (err !== null) {
        console.error(`[web] status: ${cmd} failed:`, err.message);
        resolve(null);
        return;
      }
      resolve(stdout);
    });
  });
}

/** systemd's `show` output (key=value lines) for the bot's service. */
async function botService(): Promise<{ state: string; since: string | null; memoryMb: number | null; restarts: number | null }> {
  const out = await run("systemctl", ["--user", "show", "memecoin", "-p", "ActiveState,ActiveEnterTimestamp,MemoryCurrent,NRestarts"]);
  if (out === null) return { state: "unknown", since: null, memoryMb: null, restarts: null };
  const kv = Object.fromEntries(out.trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const since = kv.ActiveEnterTimestamp !== undefined && kv.ActiveEnterTimestamp !== "" ? new Date(kv.ActiveEnterTimestamp) : null;
  const mem = Number(kv.MemoryCurrent);
  const restarts = Number(kv.NRestarts);
  return {
    state: kv.ActiveState ?? "unknown",
    since: since !== null && !Number.isNaN(since.getTime()) ? since.toISOString() : null,
    memoryMb: Number.isFinite(mem) ? Math.round(mem / 1_048_576) : null,
    restarts: Number.isFinite(restarts) ? restarts : null,
  };
}

async function gpu(): Promise<FullStatus["gpu"]> {
  const out = await run("nvidia-smi", [
    "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw",
    "--format=csv,noheader,nounits",
  ]);
  const cols = out?.trim().split("\n")[0]?.split(",").map((c) => c.trim());
  if (cols === undefined || cols.length < 5) return null;
  const power = Number(cols[5]);
  return {
    name: cols[0] ?? "GPU",
    memUsedMb: Number(cols[1]),
    memTotalMb: Number(cols[2]),
    utilPct: Number(cols[3]),
    tempC: Number(cols[4]),
    powerW: Number.isFinite(power) ? power : null,
  };
}

const PsSchema = z.object({
  models: z.array(z.object({ name: z.string(), size: z.number(), size_vram: z.number(), expires_at: z.string().optional() })),
});

async function ollama(host: string): Promise<{ reachable: boolean; version: string | null; loaded: FullStatus["ollama"]["loaded"] }> {
  try {
    const [v, ps] = await Promise.all([
      fetch(new URL("/api/version", host), { signal: AbortSignal.timeout(2000) }).then((r) => r.json() as Promise<{ version?: string }>),
      fetch(new URL("/api/ps", host), { signal: AbortSignal.timeout(2000) }).then((r) => r.json()),
    ]);
    const parsed = PsSchema.safeParse(ps);
    if (!parsed.success) console.error("[web] status: Ollama /api/ps has an unexpected shape:", z.prettifyError(parsed.error));
    return {
      reachable: true,
      version: v.version ?? null,
      loaded: (parsed.success ? parsed.data.models : []).map((m) => ({
        name: m.name,
        sizeMb: Math.round(m.size / 1_048_576),
        vramMb: Math.round(m.size_vram / 1_048_576),
        expiresAt: m.expires_at ?? null,
      })),
    };
  } catch (err) {
    console.error("[web] status: Ollama did not answer:", err);
    return { reachable: false, version: null, loaded: [] };
  }
}

export function createStatus(db: DatabaseSync, opts: { dbPath: string; getConfig: () => Config }) {
  let cached: { at: number; value: FullStatus } | undefined;

  const one = (sql: string, ...args: string[]): string | null => {
    const v = db.prepare(sql).get(...args)?.v;
    return v === null || v === undefined ? null : String(v);
  };
  const count = (sql: string, ...args: string[]): number => Number(db.prepare(sql).get(...args)?.n ?? 0);

  function sources(now: number): SourceStatus[] {
    const hourAgo = new Date(now - HOUR).toISOString();
    const dayAgo = new Date(now - 24 * HOUR).toISOString();
    // What each source gave us: PumpPortal → migrations, DexScreener → snapshots,
    // RugCheck → security reports, Ollama → token descriptions.
    const work: Record<SourceId, { last: string; hour: string }> = {
      pumpportal: {
        last: "SELECT MAX(first_seen_at) AS v FROM tokens WHERE status != 'manual'",
        hour: "SELECT COUNT(*) AS n FROM tokens WHERE first_seen_at >= ? AND status != 'manual'",
      },
      market: { last: "SELECT MAX(taken_at) AS v FROM price_snapshots", hour: "SELECT COUNT(*) AS n FROM price_snapshots WHERE taken_at >= ?" },
      rugcheck: {
        last: "SELECT MAX(analyzed_at) AS v FROM analyses WHERE security_json IS NOT NULL AND block_id != 'manual'",
        hour: "SELECT COUNT(*) AS n FROM analyses WHERE security_json IS NOT NULL AND analyzed_at >= ? AND block_id != 'manual'",
      },
      ollama: { last: "SELECT MAX(at) AS v FROM events WHERE type = 'described'", hour: "SELECT COUNT(*) AS n FROM events WHERE type = 'described' AND at >= ?" },
    };
    return (Object.keys(work) as SourceId[]).map((id) => {
      const alert = db
        .prepare(
          `SELECT type, at FROM events WHERE type IN ('source_down','source_up')
           AND json_extract(data_json, '$.source') = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(id);
      const down = alert?.type === "source_down";
      return {
        id,
        down,
        downSince: down ? String(alert?.at) : null,
        lastWorkAt: one(work[id].last),
        lastHour: count(work[id].hour, hourAgo),
        errors24h: count(
          "SELECT COUNT(*) AS n FROM events WHERE type = 'source_error' AND at >= ? AND json_extract(data_json, '$.source') = ?",
          dayAgo,
          id,
        ),
        reconnects24h: 0,
      };
    });
  }

  function dbSize(): number {
    let bytes = 0;
    for (const f of [opts.dbPath, `${opts.dbPath}-wal`]) {
      try {
        bytes += statSync(f).size;
      } catch {
        // no WAL file right now: nothing to add
      }
    }
    return Math.round(bytes / 1_048_576);
  }

  return {
    async get(): Promise<FullStatus> {
      const now = Date.now();
      if (cached !== undefined && now - cached.at < CACHE_MS) return cached.value;
      const llm = opts.getConfig().llm;
      const [bot, g, o] = await Promise.all([botService(), gpu(), ollama(llm.host)]);
      const disk = statfsSync(dirname(opts.dbPath));
      const { recent, reconnects24h } = incidents(
        db
          .prepare(
            `SELECT at, type, json_extract(data_json, '$.source') AS source,
                    COALESCE(json_extract(data_json, '$.detail'), json_extract(data_json, '$.error'), json_extract(data_json, '$.step')) AS detail
             FROM events WHERE type IN ('source_down','source_up','source_error') ORDER BY id DESC LIMIT 400`,
          )
          .all()
          .map((r) => ({
            at: String(r.at),
            type: String(r.type),
            source: r.source === null ? null : String(r.source),
            detail: r.detail === null ? null : String(r.detail).slice(0, 240),
            minutes: null,
          })),
        new Date(now - 24 * HOUR).toISOString(),
      );
      const srcs = sources(now).map((x) => (x.id === "pumpportal" ? { ...x, reconnects24h } : x));
      const value: FullStatus = {
        at: new Date(now).toISOString(),
        bot: {
          ...bot,
          paused: one("SELECT value AS v FROM bot_state WHERE key = 'paused'") === "1",
          lastBriefing: one("SELECT value AS v FROM bot_state WHERE key = 'briefing_last_day'"),
        },
        sources: srcs,
        ollama: { ...o, model: llm.model, keepAliveMinutes: llm.keep_alive_minutes },
        gpu: g,
        system: {
          uptimeH: Math.round(uptime() / 3600),
          load1: Math.round((loadavg()[0] ?? 0) * 100) / 100,
          ramUsedMb: Math.round((totalmem() - freemem()) / 1_048_576),
          ramTotalMb: Math.round(totalmem() / 1_048_576),
          dbMb: dbSize(),
          diskFreeGb: Math.round((disk.bavail * disk.bsize) / 1e9),
          diskTotalGb: Math.round((disk.blocks * disk.bsize) / 1e9),
        },
        recent,
      };
      cached = { at: now, value };
      return value;
    },
  };
}
