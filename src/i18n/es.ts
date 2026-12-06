// User-facing texts (Telegram, later the web panel). Code stays in English.
// To add a language: copy this file, translate, and select it in src/index.ts.

export const es = {
  commands: {
    estado: "Estado del bot",
    pausa: "Pausar las propuestas",
    reanudar: "Reanudar las propuestas",
    config: "Ver la configuración",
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
    analyses: number;
    simBuys: number;
    llm: string;
  }) =>
    [
      `<b>Estado</b>: ${s.running ? "▶️ en marcha" : "⏸ en pausa"}`,
      `Encendido desde hace ${s.uptime}`,
      `LLM: ${s.llm}`,
      ``,
      `Tokens vistos: ${s.tokens}`,
      `Análisis: ${s.analyses}`,
      `Compras simuladas: ${s.simBuys}`,
    ].join("\n"),
  llmOk: (model: string) => `✅ ${model}`,
  llmMissing: (model: string) => `⚠️ Ollama responde pero falta ${model}`,
  llmDown: "❌ Ollama no responde",
  configTitle: "<b>Configuración</b> (config.yaml)",
  error: "Algo ha fallado. Mira los logs de la torre.",
};

export type Texts = typeof es;
