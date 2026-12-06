// Phase 8: source health and immediate Telegram alerts (improvement 14). One alert when a source
// goes down, one when it recovers: never one per failure. Modules just call health.ok / health.fail.

export type Source = "pumpportal" | "market" | "rugcheck" | "ollama";

type Settings = {
  afterFailures: number; // consecutive failures before alerting (counted sources)
  pumpportalDownMinutes: number; // PumpPortal: alert after this long disconnected
  notify: (html: string) => Promise<unknown>;
  /** Also records the alert in the database, so the web panel's status page can show it. */
  log?: (up: boolean, source: Source, detail: string) => void;
  texts: { down: (source: Source, detail: string) => string; up: (source: Source, minutes: number) => string };
};

function createHealth() {
  let settings: Settings | undefined;
  const failures = new Map<Source, number>();
  const downSince = new Map<Source, number>(); // only for sources that were alerted
  let pumpportalTimer: NodeJS.Timeout | undefined;
  let pumpportalLostAt: number | undefined;

  const send = (html: string): void => {
    settings?.notify(html).catch((err: unknown) => console.error("[health] could not send alert:", err));
  };

  const alertDown = (source: Source, detail: string): void => {
    if (settings === undefined || downSince.has(source)) return;
    downSince.set(source, Date.now());
    console.warn(`[health] ${source} DOWN: ${detail}`);
    settings.log?.(false, source, detail);
    send(settings.texts.down(source, detail));
  };

  const alertUp = (source: Source): void => {
    const since = downSince.get(source);
    if (settings === undefined || since === undefined) return;
    downSince.delete(source);
    const minutes = Math.round((Date.now() - since) / 60_000);
    console.log(`[health] ${source} back up after ${minutes} min`);
    settings.log?.(true, source, `${minutes} min`);
    send(settings.texts.up(source, minutes));
  };

  return {
    configure(s: Settings): void {
      settings = s;
    },
    ok(source: Source): void {
      failures.set(source, 0);
      alertUp(source);
    },
    fail(source: Source, err: unknown): void {
      const n = (failures.get(source) ?? 0) + 1;
      failures.set(source, n);
      if (settings !== undefined && n >= settings.afterFailures) {
        alertDown(source, `${n} fallos seguidos: ${String(err).slice(0, 200)}`);
      }
    },
    /** PumpPortal reconnects by itself within seconds: only a long disconnection is worth an alert. */
    connection(up: boolean): void {
      if (up) {
        clearTimeout(pumpportalTimer);
        pumpportalTimer = undefined;
        pumpportalLostAt = undefined;
        alertUp("pumpportal");
        return;
      }
      if (settings === undefined || pumpportalTimer !== undefined) return;
      pumpportalLostAt = Date.now();
      const minutes = settings.pumpportalDownMinutes;
      pumpportalTimer = setTimeout(() => {
        const lost = pumpportalLostAt === undefined ? minutes : Math.round((Date.now() - pumpportalLostAt) / 60_000);
        alertDown("pumpportal", `desconectado desde hace ${lost} min`);
      }, minutes * 60_000);
    },
  };
}

export const health = createHealth();
