// User-facing texts (Telegram, later the web panel). Code stays in English.
// To add a language: copy this file, translate, and select it in src/index.ts.

export const es = {
  commands: {
    estado: "Estado del bot",
    pausa: "Pausar las propuestas",
    reanudar: "Reanudar las propuestas",
    config: "Ver la configuración",
    ultimos: "Últimos tokens detectados",
  },
  started: "🟢 Bot arrancado.",
  stopping: "🔴 Bot detenido.",
  setupChatId: (id: number) =>
    `Tu chat id es <code>${id}</code>.\nPonlo en <code>.env</code> como TELEGRAM_CHAT_ID y reinicia el bot.`,
  paused: "⏸ Propuestas en pausa. /reanudar para continuar.",
  alreadyPaused: "Ya estaba en pausa.",
  resumed: "▶️ Propuestas reanudadas.",
  alreadyRunning: "Ya estaba en marcha.",
  status: (s: {
    running: boolean;
    uptime: string;
    tokens: number;
    watching: number;
    last24h: number;
    analyses: number;
    simBuys: number;
    llm: string;
  }) =>
    [
      `<b>Estado</b>: ${s.running ? "▶️ en marcha" : "⏸ en pausa"}`,
      `Encendido desde hace ${s.uptime}`,
      `LLM: ${s.llm}`,
      ``,
      `Tokens vistos: ${s.tokens} (${s.last24h} en 24 h)`,
      `Vigilando: ${s.watching}`,
      `Análisis: ${s.analyses}`,
      `Compras simuladas: ${s.simBuys}`,
    ].join("\n"),
  llmOk: (model: string) => `✅ ${model}`,
  llmMissing: (model: string) => `⚠️ Ollama responde pero falta ${model}`,
  llmDown: "❌ Ollama no responde",
  configTitle: "<b>Configuración</b> (config.yaml)",
  error: "Algo ha fallado. Mira los logs de la torre.",
  recentTitle: (watching: number, last24h: number) =>
    `<b>Últimos tokens</b> · vigilando ${watching} · ${last24h} migraciones en 24 h`,
  recentEmpty: "Aún no se ha detectado ningún token.",
  recentLegend:
    "🛡 pasó seguridad (con su puntuación) · 💰 DEX pagado · ⭐ candidato · 👀 vigilando · ⏳ sin datos aún · ⛔ rechazado · 💀 vaciado · ⌛ caducado",
  points: (n: number) => `<b>${n} pts</b>`,
  rejectReasons: {
    rugged: "marcado como rug",
    mint_authority: "puede crear más tokens",
    freeze_authority: "puede congelar carteras",
    lp_unlocked: "liquidez sin bloquear",
    creator_rug_history: "creador con rugs previos",
    top_holder: "una cartera concentra demasiado",
    top10: "top 10 concentra demasiado",
  } as Record<string, string>,
  minutesAgo: (min: number) => (min < 60 ? `hace ${min} min` : `hace ${Math.floor(min / 60)} h`),
  liq: "liq",
  vol1h: "vol 1h",
  mcap: "mcap",
};

export type Texts = typeof es;
