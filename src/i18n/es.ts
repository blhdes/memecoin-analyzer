// User-facing texts (Telegram, later the web panel). Code stays in English.
// To add a language: copy this file, translate, and select it in src/index.ts.

export const es = {
  commands: {
    estado: "Estado del bot",
    pausa: "Pausar las propuestas",
    reanudar: "Reanudar las propuestas",
    config: "Ver la configuración",
    ultimos: "Últimos tokens detectados",
    top: "Los 5 mejor puntuados ahora",
    guardados: "Mi watchlist personal",
    guardar: "Guardar un token: /guardar <dirección>",
    quitar: "Quitar un token: /quitar <dirección>",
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
  block: (from: string, to: string) => `bloque ${from}–${to}`,
  scoreGroups: { security: "Seguridad", market: "Mercado", narrative: "Narrativa" } as Record<string, string>,
  scoreParts: {
    dex_paid: "DEX pagado",
    insiders: "insiders",
    creator_holds: "creador con tokens",
    liquidity: "liquidez",
    buy_pressure: "presión compradora",
    holders: "holders",
    wash_trading: "volumen falso",
    coherent_story: "historia coherente",
    claims_utility: "promete utilidad",
    other_chain: "dice ser de otra cadena",
    impersonation: "suplantación",
    copy: "copia de otro token",
  } as Record<string, string>,
  rugRisks: {
    "Low Liquidity": "liquidez baja",
    "Mutable metadata": "metadatos modificables",
    "High holder concentration": "holders concentrados",
    "Single holder ownership": "una cartera con mucho",
    "Top 10 holders high ownership": "top 10 con mucho",
    "Creator history of rugged tokens": "creador con rugs previos",
    "Large Amount of LP Unlocked": "liquidez sin bloquear",
    "Mint Authority still enabled": "puede crear más tokens",
    "Freeze Authority still enabled": "puede congelar carteras",
  } as Record<string, string>,
  insiders: (n: number) => `${n} insiders`,
  buysSells: (buys: number, sells: number) => `${buys}/${sells} compras/ventas 1h`,
  holders: (n: number) => `${n} holders`,
  migratedAgo: (min: number) => (min < 60 ? `migró hace ${min} min` : `migró hace ${Math.floor(min / 60)} h ${min % 60} min`),
  dexPaid: (time: string) => `💰 DEX pagado (${time})`,
  dexUnpaid: "DEX sin pagar",
  topTitle: "<b>Mejor puntuados ahora</b> (vigilando)",
  topEmpty: "Aún no hay tokens puntuados.",
  topLegend: "💰 DEX pagado · ✉️ ya enviado como propuesta",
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
  saveButton: "⭐ Guardar",
  savedButton: "✅ Guardado · quitar",
  savedToast: "Guardado ⭐",
  unsavedToast: "Quitado de guardados",
  unknownToken: "No conozco ese token: solo se pueden guardar tokens que el bot haya visto.",
  notSaved: "Ese token no estaba guardado.",
  saveUsage: "Uso: <code>/guardar dirección_del_token</code>",
  unsaveUsage: "Uso: <code>/quitar dirección_del_token</code>",
  savedTitle: (n: number) => `<b>Guardados</b> (${n}, los más recientes primero)`,
  savedEmpty: "Aún no has guardado ningún token. Usa ⭐ Guardar en una propuesta o /guardar <dirección>.",
  savedAgo: (min: number) =>
    min < 60 ? `guardado hace ${min} min` : min < 1440 ? `guardado hace ${Math.floor(min / 60)} h` : `guardado hace ${Math.floor(min / 1440)} d`,
  simBuyTitle: "Compra simulada",
  simBuyFill: (size: number, price: string, market: string, fee: number, impact: number) =>
    `${size} $ a ${price} (mercado ${market} + comisión ${fee} % + impacto ${impact} %)`,
  simBuyWhy: (waited: number, drop: number, range: number, buys: number) =>
    `Esperó ${waited} min desde la propuesta · ${drop} % bajo su máximo · rango reciente ${range} % · ${buys} % compras`,
};

export type Texts = typeof es;
