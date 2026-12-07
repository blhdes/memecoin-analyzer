// Spanish names and help for every setting of config.yaml (the file's own comments are in English).
// Sections in the order the Ajustes page shows them. A setting missing here still shows, by its key.

export type SectionText = { id: string; title: string; intro?: string };

export const SECTIONS: SectionText[] = [
  { id: "proposals", title: "Propuestas", intro: "Cada bloque gana el candidato con más puntos, si llega al mínimo." },
  { id: "score", title: "Puntuación", intro: "Puntuación final de 0 a 100 = base + estos puntos. Positivo suma, negativo resta." },
  { id: "security", title: "Seguridad", intro: "Descarte directo: por encima de estos límites el token se rechaza y deja de vigilarse." },
  { id: "entry", title: "Regla de entrada", intro: "Comprar antes del pump: todas las condiciones a la vez." },
  {
    id: "strategies",
    title: "Formas de comprar en paralelo",
    intro: "Experimental, no oficial: la única compra oficial es la de la regla de entrada. Se compara con comprar al proponer, sobre los mismos tokens, con el mismo importe y comisión, y con la misma salida. Se recalculan con los precios guardados: cambiar un valor cambia también los resultados pasados.",
  },
  { id: "simulation", title: "Compras simuladas" },
  { id: "filters", title: "Filtros de candidato" },
  { id: "detection", title: "Detección" },
  { id: "watchlist", title: "Vigilancia" },
  { id: "tracking", title: "Seguimiento de precios" },
  { id: "briefing", title: "Briefing diario" },
  { id: "alerts", title: "Avisos por Telegram" },
  { id: "llm", title: "IA local" },
  { id: "language", title: "Sistema", intro: "Solo se cambian en la torre: un error aquí puede dejar el bot sin arrancar." },
];

/** Settings shown in the "Sistema" section (top-level keys and locked paths). */
export const SYSTEM = new Set(["language", "timezone", "database.path"]);

export const TEXT: Record<string, { label: string; help?: string; unit?: string }> = {
  "proposals.interval_minutes": { label: "Duración de cada bloque", unit: "min", help: "Cada cuánto se cierra un bloque y se envía el mejor (10, 30, 60…)." },
  "proposals.min_score": { label: "Puntuación mínima para enviar", unit: "pts", help: "Por debajo no se envía nada ese bloque. 50 = neutro." },

  "score.base": { label: "Base", unit: "pts", help: "Punto de partida de todos." },
  "score.dex_paid": { label: "DEX pagado", unit: "pts", help: "El creador pagó el perfil de DexScreener." },
  "score.liquidity": { label: "Liquidez", unit: "pts", help: "Proporcional: puntos completos al llegar a la liquidez de abajo." },
  "score.liquidity_full_usd": { label: "Liquidez para los puntos completos", unit: "$" },
  "score.buy_pressure": { label: "Presión compradora", unit: "pts", help: "Última hora: 70 % compras = todos los puntos, 50 % = 0, 30 % = en contra." },
  "score.holders": { label: "Holders", unit: "pts", help: "Proporcional: puntos completos al llegar a los holders de abajo." },
  "score.holders_full": { label: "Holders para los puntos completos" },
  "score.coherent_story": { label: "Historia coherente", unit: "pts", help: "IA: nombre, descripción y web cuadran (a medias = la mitad)." },
  "score.insiders": { label: "Insiders", unit: "pts", help: "RugCheck encontró carteras conectadas." },
  "score.creator_holds": { label: "El creador aún tiene tokens", unit: "pts" },
  "score.wash_trading": { label: "Volumen falso", unit: "pts", help: "Muchas operaciones diminutas: la media por debajo del umbral de abajo." },
  "score.wash_avg_trade_usd": { label: "Operación media que delata volumen falso", unit: "$" },
  "score.copy": { label: "Copia de otro ticker", unit: "pts", help: "Mismo ticker o nombre visto esta semana." },
  "score.other_chain": { label: "Dice ser de otra cadena", unit: "pts", help: "IA." },
  "score.impersonation": { label: "Suplantación", unit: "pts", help: "IA: se hace pasar por el token oficial de alguien real." },
  "score.claims_utility": { label: "Promete utilidad", unit: "pts", help: "IA: promete un producto (los devs anónimos casi nunca lo entregan)." },

  "security.max_top_holder_pct": { label: "Máximo de una sola cartera", unit: "%", help: "Sin contar el pool." },
  "security.max_top10_pct": { label: "Máximo del top 10 junto", unit: "%", help: "Sin contar el pool ni los lockers." },
  "security.min_lp_locked_pct": { label: "Liquidez bloqueada mínima", unit: "%" },

  "entry.max_wait_hours": { label: "Espera máxima", unit: "h", help: "Después, «sin entrada»." },
  "entry.window_minutes": { label: "Ventana que mira la regla", unit: "min" },
  "entry.min_drop_from_peak_pct": { label: "Caída mínima desde el máximo", unit: "%", help: "Desde su máximo tras migrar." },
  "entry.max_range_pct": { label: "Rango lateral máximo", unit: "%", help: "Máximo contra mínimo dentro de la ventana." },
  "entry.min_buy_share": { label: "Proporción mínima de compras", help: "Compras / todas las operaciones de la ventana (0,5 = la mitad)." },
  "entry.max_liquidity_drop_pct": { label: "Caída máxima de liquidez", unit: "%", help: "Dentro de la ventana." },
  "entry.max_holder_sell_pct": { label: "Venta máxima de una ballena", unit: "%", help: "Un holder del top 10 que venda más que esto bloquea la compra." },
  "entry.fee_pct": { label: "Comisión simulada", unit: "%", help: "Jupiter + pool. El impacto de precio se suma aparte." },
  "entry.priority_fee_usd": { label: "Tarifa de prioridad simulada", unit: "$", help: "Fija, en cada compra y en cada venta (≈ 0,003 SOL). Con compras pequeñas pesa mucho: se cuenta como % de la compra." },

  "strategies.take_profit_pct": { label: "Salida simple: vender al ganar", unit: "%", help: "Orden fija: se vende todo justo a ese nivel." },
  "strategies.stop_loss_pct": { label: "Salida: cortar al perder", unit: "%", help: "Para las tres salidas. Se mira cada 5 min: si cae de golpe, se vende más abajo." },
  "strategies.max_hold_hours": { label: "Salida: vender pasadas", unit: "h", help: "Simple y escalonada: lo que quede se vende pasado este tiempo. La ventana usa el suyo." },
  "strategies.ladder_1_pct": { label: "Escalonada: 1.ª venta al ganar", unit: "%", help: "Orden fija: se vende una parte justo a ese nivel." },
  "strategies.ladder_1_sell_pct": { label: "Escalonada: parte de la 1.ª venta", unit: "%", help: "Porcentaje de la compra entera. 0 = sin esta venta." },
  "strategies.ladder_2_pct": { label: "Escalonada: 2.ª venta al ganar", unit: "%", help: "Orden fija para otra parte." },
  "strategies.ladder_2_sell_pct": { label: "Escalonada: parte de la 2.ª venta", unit: "%", help: "Porcentaje de la compra entera. 0 = sin esta venta." },
  "strategies.ladder_3_pct": { label: "Escalonada: vender el resto al ganar", unit: "%", help: "Orden fija para lo que quede. Hasta entonces sigue el corte al perder." },
  "strategies.window_hours": { label: "Ventana: todo vendido a las", unit: "h", help: "Desde la compra. Lo que quede se vende aquí sí o sí, para dejar sitio a otras propuestas." },
  "strategies.window_target_hours": { label: "Ventana: solo objetivos hasta las", unit: "h", help: "Desde la compra. Después empieza a vigilar el máximo." },
  "strategies.window_1_pct": { label: "Ventana: 1.er objetivo", unit: "%", help: "Orden fija durante toda la ventana." },
  "strategies.window_1_sell_pct": { label: "Ventana: parte del 1.er objetivo", unit: "%", help: "Porcentaje de la compra entera." },
  "strategies.window_2_pct": { label: "Ventana: vender el resto al ganar", unit: "%", help: "Orden fija durante toda la ventana." },
  "strategies.window_trail_pct": { label: "Ventana: última fase, vender al caer", unit: "%", help: "Desde el máximo visto tras las horas de objetivos. El máximo solo se sabe a toro pasado: esto es venderlo cerca." },

  "simulation.buy_usd": { label: "Tamaño de cada compra", unit: "$" },
  "simulation.max_buys_per_block": { label: "Compras simuladas por bloque", help: "Cada candidato del bloque, con su puesto, hasta este número." },
  "simulation.trial_since": { label: "Inicio de la prueba", help: "Fecha y hora (UTC, formato 2026-12-07T16:00:00Z). El periodo «Prueba» del panel cuenta desde aquí." },

  "filters.min_liquidity_usd": { label: "Liquidez mínima de un candidato", unit: "$" },
  "filters.max_age_hours": { label: "Edad máxima de un candidato", unit: "h" },

  "detection.first_check_minutes": { label: "Primera comprobación tras migrar", unit: "min" },
  "detection.check_minutes": { label: "Revisión de cada token", unit: "min" },
  "detection.dead_liquidity_usd": { label: "Liquidez de un pool vaciado", unit: "$", help: "Por debajo se da por vaciado y deja de vigilarse." },

  "watchlist.window_hours": { label: "Horas de vigilancia por token", unit: "h" },
  "watchlist.traction_growth": { label: "Crecimiento para «tracción»", help: "Volumen de 1 h que sube esto (0,5 = +50 %) y más compras que en la revisión anterior." },

  "tracking.snapshot_minutes": { label: "Foto de precio cada", unit: "min", help: "Para tokens comprados o en espera que ya salieron de la vigilancia." },
  "tracking.intensive_hours": { label: "Horas de fotos frecuentes", unit: "h" },

  "briefing.time": { label: "Hora del briefing", help: "Hora de Madrid." },
  "briefing.horizon_hours": { label: "Horizonte de las comparaciones", unit: "h", help: "Cada compra se juzga en sus primeras N horas, igual para todas." },
  "briefing.sections": { label: "Secciones del briefing" },

  "alerts.after_failures": { label: "Fallos seguidos antes de avisar", help: "DexScreener, RugCheck y la IA local." },
  "alerts.pumpportal_down_minutes": { label: "Minutos sin PumpPortal antes de avisar", unit: "min" },

  "llm.keep_alive_minutes": { label: "Minutos cargada sin uso", unit: "min", help: "Luego se descarga de la GPU (libera ~6 GB). 0 = al momento." },
  "llm.host": { label: "Dirección de Ollama" },
  "llm.model": { label: "Modelo" },

  language: { label: "Idioma" },
  timezone: { label: "Zona horaria" },
  "database.path": { label: "Base de datos" },
};

export const SECTION_OPTIONS: Record<string, string> = {
  funnel: "Embudo",
  buys: "Compras",
  strategies: "Formas de comprar en paralelo (no oficial)",
  comparisons: "Comparaciones",
  stars: "Lo que buscas: estrellas y afinidad (no oficial)",
  market: "Mercado",
  health: "Latido",
};
