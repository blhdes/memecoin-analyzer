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
    compras: "Compras simuladas (/compras todas: también el resto)",
    briefing: "El briefing diario, ahora",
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
  briefingTitle: (date: string) => `📋 <b>Briefing</b> · ${date}`,
  briefingFunnel: (f: { migrations: number; drained: number; candidates: number; passed: number; rejected: number; proposals: number; skippedBlocks: number }) =>
    `<b>Embudo 24 h</b>\n${f.migrations} migraciones (${f.drained} vaciadas) → ${f.candidates} candidatos → ` +
    `${f.passed} pasan seguridad (${f.rejected} rechazados) → ${f.proposals} propuestas (${f.skippedBlocks} bloques sin envío)`,
  briefingBuys: (f: { buysChosen: number; buysOthers: number; noEntry: number; waiting: number }, total: number,
    invested: number, value: number, pnl: string, best: string, worst: string) =>
    `<b>Compras simuladas 24 h</b>\nElegidos ${f.buysChosen} · resto ${f.buysOthers} · sin entrada ${f.noEntry} · esperando ${f.waiting}\n` +
    (total === 0
      ? "Aún no hay compras de elegidos."
      : `Elegidos desde el inicio (${total}): ${invested.toFixed(0)} $ → ${value.toFixed(2)} $ (${pnl}) · mejor ${best} · peor ${worst}`),
  compTitle: (h: number) => `<b>Comparaciones</b> (cada compra juzgada en sus primeras ${h} h, solo las que ya las cumplieron)`,
  compAlgorithm: "¿Acierta el algoritmo?",
  compRule: "¿Ayuda la regla de entrada?",
  compMinScore: (min: number) => `¿Acierta el mínimo de ${min} pts?`,
  compWhales: "¿Mejor si las ballenas ya salieron?",
  groupChosen: "Elegido",
  groupSecondThird: "2º y 3º",
  groupRandomPeer: "Sorteado del bloque",
  groupRest: "4º en adelante",
  groupAtProposal: "Comprar al proponer",
  groupWithRule: "Con la regla",
  groupNotBought: "Los que la regla no compró (al proponer)",
  groupChosenAtProposal: "Elegidos (al proponer)",
  groupBestSkipped: "Mejores de bloques sin propuesta (al proponer)",
  groupWhalesExited: "Ballenas salieron",
  groupWhalesStayed: "Ballenas se quedaron",
  statsLine: (label: string, n: number, peak: string, r50: string, r100: string, horizon: string) =>
    `${label} (n=${n}): máx mediano ${peak} · llegó a +50 %: ${r50} · a +100 %: ${r100} · al final ${horizon}`,
  statsEmpty: (label: string) => `${label}: sin datos aún`,
  fewData: "pocos datos",
  stratTitle: (size: number, tp: number, sl: number, hours: number) =>
    `<b>Formas de comprar en paralelo</b> · experimental, no oficial (mismos tokens, ${size} $ cada compra; salida: +${tp} %, −${sl} % o a las ${hours} h; media tras comisiones)`,
  strategyName: (id: "at_proposal" | "limit" | "rebound" | "lateral", limitPct: number): string =>
    ({ at_proposal: "Al proponer", limit: `Límite −${limitPct} %`, rebound: "Rebote", lateral: "Lateral (la regla oficial, con la misma salida)" })[id],
  stratLine: (label: string, bought: number, decided: number, closed: number, tp: number, sl: number, time: number,
    mean: string, win: string, pnl: string) =>
    `${label}: compró ${bought} de ${decided} · ${closed} cerradas (${tp} ganando, ${sl} cortadas, ${time} por tiempo): ` +
    `media ${mean}, ganan ${win}, ${pnl}`,
  stratOpen: (open: number, pnl: string) => `${open} abiertas (${pnl} si vendiera ahora)`,
  stratNoBuys: (label: string, decided: number) =>
    decided === 0 ? `${label}: sin datos aún` : `${label}: no compró ninguno de ${decided}`,
  stratNoneClosed: (label: string, bought: number, decided: number) => `${label}: compró ${bought} de ${decided}, ninguna cerrada aún`,
  boughtOf: (bought: number, closed: number) => `compró ${bought} de ${closed} esperas cerradas`,
  starsTitle: "<b>⭐ Lo que buscas</b> · no oficial (aprende de tus estrellas cada mañana)",
  starsNone: "Aún no hay estrellas: márcalas en la ficha de un token (⭐ Es lo que busco).",
  starsFew: (n: number, min: number) => `${n} ${n === 1 ? "estrella" : "estrellas"}: con menos de ${min} el modelo aún no aprende nada.`,
  starsFewOthers: "Faltan candidatos con los que comparar (se necesitan unos 20 leídos por la IA).",
  starsModel: (n: number, others: number, quality: string, solid: boolean) =>
    `${n} estrellas frente a ${others} candidatos · el modelo ${quality}${solid ? "" : " · pocos datos"}`,
  starsTraits: (list: string) => `Se parecen en: ${list}`,
  starsNoPattern: "Aún no encuentra un patrón claro en tus estrellas.",
  starsReality: (high: string, low: string) => `¿Rinden más? (sin contar tus estrellas, al proponer) afinidad alta: ${high} · baja: ${low}`,
  starsSuggested: "Hay pesos sugeridos para la puntuación: míralos en el portal, Ajustes.",
  briefingMarket: (sol: string, change: string, migrations: number) =>
    `<b>Mercado</b>\nSOL ${sol} $ (${change} en 24 h) · ${migrations} migraciones en 24 h`,
  briefingHealth: (uptimeH: number, cuts: number, errors: number) =>
    `<b>Latido</b>\n🟢 Encendido desde hace ${uptimeH} h · cortes de PumpPortal: ${cuts} · errores de mercado: ${errors}`,
  buysTitle: (all: boolean) => (all ? "<b>Compras simuladas</b> (todas)" : "<b>Compras simuladas</b> (elegidos)"),
  buysEmpty: "Aún no hay compras simuladas.",
  buyLine: (name: string, rank: string, entry: string, now: string, peak: string, ago: string) =>
    `🛒 ${name}${rank} · entrada ${entry} · ahora ${now} · máx ${peak} · ${ago}`,
  sourceNames: {
    pumpportal: "PumpPortal (migraciones en directo)",
    market: "DexScreener (datos de mercado)",
    rugcheck: "RugCheck (seguridad y holders)",
    ollama: "IA local (Ollama)",
  } as Record<string, string>,
  alertDown: (name: string, detail: string) => `🔴 <b>Fuente caída</b>: ${name}\n${detail}`,
  alertUp: (name: string, minutes: number) => `🟢 <b>Fuente recuperada</b>: ${name} (caída ${minutes} min)`,
  restartedAfterCrash: "⚠️ El bot se ha reiniciado tras un cierre inesperado (fallo o corte de luz). Ya está en marcha otra vez.",
  simBuyTitle: "Compra simulada",
  manualFillTitle: "Tu orden se ha ejecutado",
  manualFill: (size: number, price: string, level: string) => `${size} $ comprados a ${price} (con comisión e impacto), tu orden era «si baja a ${level}».`,
  manualNotOfficial: "Simulador manual: no cuenta en los resultados oficiales.",
  simBuyFill: (size: number, price: string, market: string, fee: number, impact: number) =>
    `${size} $ a ${price} (mercado ${market} + comisión ${fee} % + impacto ${impact} %)`,
  simBuyWhy: (waited: number, drop: number, range: number, buys: number) =>
    `Esperó ${waited} min desde la propuesta · ${drop} % bajo su máximo · rango reciente ${range} % · ${buys} % compras`,
};

export type Texts = typeof es;
