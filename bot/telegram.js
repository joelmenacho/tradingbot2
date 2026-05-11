const TelegramBot = require("node-telegram-bot-api");
const { telegram, app } = require("../config/env");
const { parseSignal } = require("../utils/parseSignal");
const { formatMoney, formatError } = require("../utils/format");
const {
  getAccountBalance,
  executeSignal,
  getOrderStatus,
  placeOcoForLongPosition,
  getOpenOrders,
  cancelOpenOrders
} = require("../services/binance.service");

const sessionManager = require("../session/session.manager");
const registerFuturesCommands = require("./futures.commands");
const BinanceFuturesService = require("../services/binance.futures.service");
const { readStore } = require("../session/session.store");

function isFuturesGuardianMode() {
  return String(process.env.BOT_MODE || "").toUpperCase() === "FUTURES_GUARDIAN";
}

function getDefaultFuturesSymbol() {
  return String(process.env.FUTURES_SYMBOLS || "BTCUSDT")
    .split(",")[0]
    .trim()
    .toUpperCase();
}

const futuresService = new BinanceFuturesService();

const bot = new TelegramBot(telegram.token, {
  polling: true
});

function isAdmin(msg) {
  return String(msg.chat.id) === telegram.adminChatId;
}

async function rejectUnauthorized(msg) {
  await bot.sendMessage(
    msg.chat.id,
    "⛔ Acceso denegado. Este bot es privado y solo acepta comandos del administrador."
  );
}

function requireAdmin(handler) {
  return async function wrappedHandler(msg, ...args) {
    try {
      if (!isAdmin(msg)) {
        return await rejectUnauthorized(msg);
      }

      return await handler(msg, ...args);
    } catch (error) {
      console.error("Handled Telegram error:", error);

      await bot.sendMessage(
        msg.chat.id,
        `❌ Error:\n${formatError(error)}`
      );
    }
  };
}

async function sendLongMessage(chatId, text) {
  const maxLength = 3900;

  if (text.length <= maxLength) {
    return bot.sendMessage(chatId, text);
  }

  const chunks = text.match(new RegExp(`.{1,${maxLength}}`, "gs"));

  for (const chunk of chunks) {
    await bot.sendMessage(chatId, chunk);
  }
}

async function notifyAdmin(message) {
  return bot.sendMessage(telegram.adminChatId, message);
}

function formatSessionStatus(status) {
  const session = status.currentSession;

  if (!session) {
    return [
      "📊 Estado de sesión",
      "",
      "Estado: SIN SESIÓN ACTIVA",
      `Capital consolidado: ${formatMoney(status.consolidatedCapital, 2)} USDT`,
      status.blocked
        ? `Bloqueo activo hasta: ${status.blockedUntil} (${status.remaining})`
        : "Bloqueo: No",
      status.lastSessionClosedAt ? `Último cierre: ${status.lastSessionClosedAt}` : null,
      status.lastCloseType ? `Tipo último cierre: ${status.lastCloseType}` : null,
      "",
      "Para iniciar una sesión:",
      "/session start"
    ].filter(Boolean).join("\n");
  }

  return [
    "📊 Estado de sesión",
    "",
    `ID: ${session.id}`,
    `Estado: ${session.status}`,
    `Capital base: ${formatMoney(session.baseCapital, 2)} USDT`,
    `Equity inicial estimado: ${formatMoney(session.initialEquity, 2)} USDT`,
    `Equity actual estimado: ${formatMoney(session.currentEquity, 2)} USDT`,
    `Resultado sesión: ${formatMoney(session.currentProfit, 2)} USDT`,
    `Ganancia máxima: ${formatMoney(session.maxProfit, 2)} USDT`,
    `Pérdida máxima permitida: -${formatMoney(session.maxLossLimit, 2)} USDT`,
    `Activación protección: +${formatMoney(session.protectionTrigger, 2)} USDT`,
    `Modo protección: ${session.protectionMode ? "Sí" : "No"}`,
    session.trailingFloor !== null && session.trailingFloor !== undefined
      ? `Piso trailing: +${formatMoney(session.trailingFloor, 2)} USDT`
      : null,
    `Operaciones registradas: ${Array.isArray(session.trades) ? session.trades.length : 0}`,
    `Inicio: ${session.startedAt}`,
    "",
    "Comandos:",
    "/session close - cerrar manualmente",
    "/balance - ver saldo",
    "/orders - ver órdenes abiertas"
  ].filter(Boolean).join("\n");
}

function getLocalSessionStatusFallback() {
  const store = readStore();
  return {
    consolidatedCapital: Number(store.consolidatedCapital || process.env.SESSION_DEFAULT_BASE_CAPITAL || 1000),
    currentSession: store.currentSession || null,
    lastSessionClosedAt: store.lastSessionClosedAt || null,
    lastCloseType: store.lastCloseType || null,
    blockedUntil: store.blockedUntil || null,
    blocked: Boolean(store.blockedUntil && new Date(store.blockedUntil).getTime() > Date.now()),
    remaining: store.blockedUntil ? `${Math.max(0, Math.ceil((new Date(store.blockedUntil).getTime() - Date.now()) / 60000))} min` : null,
  };
}

async function getSafeSessionStatus() {
  // En FUTURES_GUARDIAN, /session status debe ser LOCAL.
  // No debe llamar a Spot ni a Binance API, porque tú operas manualmente en Futures Demo.
  if (isFuturesGuardianMode()) {
    return getLocalSessionStatusFallback();
  }

  try {
    return await sessionManager.getSessionStatus();
  } catch (error) {
    const msg = String(error.message || "");
    if (
      msg.includes("Invalid API-key") ||
      msg.includes("permissions") ||
      msg.includes("api.binance.com") ||
      msg.includes("Binance")
    ) {
      return getLocalSessionStatusFallback();
    }
    throw error;
  }
}

async function handleSessionCommand(msg, text) {
  const parts = text.split(/\s+/);
  const action = parts[1]?.toLowerCase();

  if (!action) {
    return bot.sendMessage(
      msg.chat.id,
      [
        "📌 Comandos de sesión:",
        "",
        "/session start - Iniciar nueva sesión",
        "/session status - Ver estado actual",
        "/session close - Cerrar sesión manualmente"
      ].join("\n")
    );
  }

  if (action === "start") {
    const session = await sessionManager.startSession({
      device: "telegram",
      startedBy: String(msg.chat.id)
    });

    return bot.sendMessage(
      msg.chat.id,
      [
        "✅ Sesión iniciada correctamente",
        "",
        `ID: ${session.id}`,
        `Estado: ${session.status}`,
        `Capital base: ${formatMoney(session.baseCapital, 2)} USDT`,
        `Capital consolidado: ${formatMoney(session.consolidatedCapital || session.baseCapital, 2)} USDT`,
        `Equity inicial estimado: ${formatMoney(session.initialEquity, 2)} USDT`,
        "",
        `Pérdida máxima permitida: -${formatMoney(session.maxLossLimit, 2)} USDT`,
        `Activación modo protección: +${formatMoney(session.protectionTrigger, 2)} USDT`,
        "Trailing protección: 50% de la ganancia máxima alcanzada",
        "",
        "Ahora ya puedes enviar señales manuales o recibir señales por webhook.",
        "Ejemplo:",
        "LONG BTCUSDT 80000 1%"
      ].join("\n")
    );
  }

  if (action === "status") {
    const status = await getSafeSessionStatus();
    return sendLongMessage(msg.chat.id, formatSessionStatus(status));
  }

 if (action === "close") {
  await bot.sendMessage(
    msg.chat.id,
    "⏳ Cerrando sesión manualmente. Calculando equity final..."
  );

  let result;

  try {
    result = await sessionManager.closeSessionManually({
      device: "telegram",
      closedBy: String(msg.chat.id)
    });
  } catch (error) {
    console.error("Error cerrando sesión:", error);

    return bot.sendMessage(
      msg.chat.id,
      [
        "❌ Error al cerrar la sesión.",
        "",
        `Detalle: ${formatError(error)}`,
        "",
        "Prueba revisar:",
        "/session status",
        "/balance",
        "/orders"
      ].join("\n")
    );
  }

  return bot.sendMessage(
    msg.chat.id,
    [
      "🔒 Sesión cerrada manualmente",
      "",
      `Equity final estimado: ${formatMoney(result.finalEquity || 0, 2)} USDT`,
      `Resultado sesión: ${formatMoney(result.finalProfit || 0, 2)} USDT`,
      `Capital consolidado actualizado: ${result.consolidated ? "Sí" : "No"}`,
      `Capital consolidado actual: ${formatMoney(result.consolidatedCapital || 0, 2)} USDT`,
      `Nueva sesión disponible después de: ${result.blockedUntil || "según regla de espera"}`,
      "",
      result.consolidated
        ? "✅ Cierre manual positivo: el capital se consolidó para la próxima sesión."
        : "⚠️ No se consolidó capital porque el cierre no fue positivo o hubo intervención automática."
    ].join("\n")
  );
}

  return bot.sendMessage(
    msg.chat.id,
    [
      "❌ Comando de sesión no reconocido.",
      "",
      "Usa:",
      "/session start",
      "/session status",
      "/session close"
    ].join("\n")
  );
}

function startOrderMonitor({ chatId, signal, entryOrder }) {
  if (app.testMode) {
    return;
  }

  const orderId = entryOrder?.order?.orderId;

  if (!orderId) {
    return;
  }

  const interval = setInterval(async () => {
    try {
      const status = await getOrderStatus(signal.symbol, orderId);

      if (status.status === "FILLED") {
        clearInterval(interval);

        await bot.sendMessage(
          chatId,
          `✅ Entrada ejecutada para ${signal.symbol}.\nColocando OCO TP/SL...`
        );

        const ocoResult = await placeOcoForLongPosition({
          symbol: signal.symbol,
          quantity: status.executedQty,
          takeProfit: signal.takeProfit,
          stopLoss: signal.stopLoss
        });

        await bot.sendMessage(
          chatId,
          [
            "🛡️ OCO colocada correctamente.",
            `Par: ${signal.symbol}`,
            `Cantidad: ${status.executedQty}`,
            `TP: ${signal.takeProfit}`,
            `SL: ${signal.stopLoss}`,
            ocoResult.currentPrice ? `Precio actual validado: ${ocoResult.currentPrice}` : null,
            "",
            "Payload OCO:",
            JSON.stringify(ocoResult.payload, null, 2)
          ].filter(Boolean).join("\n")
        );
      }

      if (["CANCELED", "REJECTED", "EXPIRED"].includes(status.status)) {
        clearInterval(interval);

        await bot.sendMessage(
          chatId,
          `⚠️ La orden de entrada terminó con estado: ${status.status}. No se colocó OCO.`
        );
      }
    } catch (error) {
      clearInterval(interval);

      await bot.sendMessage(
        chatId,
        `❌ Error monitoreando orden:\n${formatError(error)}`
      );
    }
  }, app.orderCheckIntervalMs);
}


function isManualGuardianMode() {
  return app.manualGuardian || !app.autoExecuteOrders;
}

function formatTradeLine(trade, index) {
  const direction = trade.direction || (trade.side === "SELL" ? "SHORT" : "LONG");
  return [
    `#${index + 1} ${trade.id}`,
    `Estado: ${trade.status}`,
    `Dirección: ${direction} (${trade.side})`,
    `Par: ${trade.symbol}`,
    `Entrada: ${trade.entryPrice}`,
    trade.stopLoss ? `SL: ${trade.stopLoss}` : null,
    trade.takeProfit ? `TP: ${trade.takeProfit}` : null,
    trade.estimatedQuantity ? `Cantidad sugerida: ${Number(trade.estimatedQuantity).toFixed(8)}` : null,
    trade.estimatedExposure ? `Exposición: ${formatMoney(trade.estimatedExposure, 2)} USDT` : null,
    trade.riskAmount ? `Riesgo: ${formatMoney(trade.riskAmount, 2)} USDT` : null,
    Number.isFinite(Number(trade.realizedPnl)) ? `PNL realizado: ${formatMoney(trade.realizedPnl, 2)} USDT` : null,
    `Creado: ${trade.createdAt}`
  ].filter(Boolean).join("\n");
}

function extractTradePnl(text) {
  const match = String(text || "").match(/PNL\s*:\s*(-?[\d.]+)/i);
  return match ? Number(match[1]) : 0;
}

function setupTelegramBot() {
  if (!bot.__futuresCommandsRegistered) {
    registerFuturesCommands(bot);
    bot.__futuresCommandsRegistered = true;
    console.log("Comandos Futures Guardian registrados.");
  }

  bot.onText(/^\/start(?:@\w)?$/i, requireAdmin(async (msg) => {
    await bot.sendMessage(
      msg.chat.id,
      [
        "🤖 Bot Binance activo.",
        "",
        "Comandos disponibles:",
        "/session start - Iniciar sesión de trading",
        "/session status - Estado de sesión y riesgo",
        "/session close - Cierre manual de sesión",
        "/balance - Ver saldo",
        "/orders - Ver órdenes abiertas",
        "/orders BTCUSDT - Ver órdenes abiertas de un par",
        "/cancel BTCUSDT - Cancelar órdenes abiertas de un par",
        "/help - Ver formatos de señales",
        "",
        app.manualGuardian && !app.autoExecuteOrders
          ? "🛡️ Modo actual: MANUAL_GUARDIAN. El bot valida y registra riesgo, pero NO abre órdenes."
          : app.testMode
            ? "🧪 Modo actual: TEST_MODE. Las órdenes se validan, pero no se ejecutan."
            : "🚨 Modo actual: AUTO_EXECUTE activo según .env. Las órdenes sí se envían."
      ].join("\n")
    );
  }));

  bot.onText(/^\/help(?:@\w)?$/i, requireAdmin(async (msg) => {
    await bot.sendMessage(
      msg.chat.id,
      [
        "📌 Formatos soportados:",
        "",
        "1) Orden LIMIT simple:",
        "LONG BTCUSDT 65000 5%",
        "",
        "2) Entrada + SL + TP:",
        "LONG ETHUSDT ENTRADA:3000 SL:2900 TP:3200 5%",
        "",
        "Comandos de sesión:",
        "/session start - Iniciar sesión",
        "/session status - Ver capital base, pérdida máxima y protección",
        "/session close - Cerrar sesión manualmente",
        "",
        "Comandos Manual Guardian:",
        "/trades - Ver operaciones manuales registradas y riesgo activo",
        "/trade cancel trade_ID - liberar riesgo si no ejecutaste la entrada",
        "/trade close trade_ID PNL:15.50 - cerrar registro manual y liberar riesgo",
        "",
        "Comandos Binance:",
        "/balance - Ver saldo Binance",
        "/orders - Ver todas las órdenes abiertas",
        "/orders BTCUSDT - Ver órdenes abiertas de un par",
        "/cancel BTCUSDT - Cancelar órdenes abiertas de un par",
        "",
        "Reglas activas:",
        "- No se permite operar sin sesión activa.",
        "- Riesgo/exposición máxima por operación: 10% del capital base.",
        "- Protección se activa al +20% del capital base.",
        "- En protección no se permiten nuevas entradas.",
        "- Toda nueva sesión espera 30 minutos tras cerrar.",
        "- En MANUAL_GUARDIAN el bot no compra ni vende: solo valida, registra riesgo y te dice cantidad sugerida.",
        "- SHORT se acepta para cálculo manual de Futures, pero no se ejecuta desde Spot."
      ].join("\n")
    );
  }));

  bot.onText(/^\/balance(?:@\w)?$/i, requireAdmin(async (msg) => {
    if (isFuturesGuardianMode()) {
      await futuresService.syncTime();
      const b = await futuresService.usdtBalance();
      return sendLongMessage(
        msg.chat.id,
        [
          "💰 Balance Binance Futures Demo",
          "",
          `USDT total: ${formatMoney(b.balance, 2)}`,
          `USDT disponible: ${formatMoney(b.availableBalance, 2)}`,
          `Wallet/Cross: ${formatMoney(b.crossWalletBalance, 2)}`,
          `Base URL: ${futuresService.baseUrl}`,
          "",
          "También puedes usar:",
          "/futures balance"
        ].join("\n")
      );
    }

    const balance = await getAccountBalance();

    const topBalances = balance.balances
      .filter((item) => item.total > 0)
      .slice(0, 30)
      .map((item) => {
        return `${item.asset}: libre=${formatMoney(item.free, 8)} | bloqueado=${formatMoney(item.locked, 8)}`;
      })
      .join("\n");

    await sendLongMessage(
      msg.chat.id,
      [
        "💰 Balance Binance",
        "",
        `USDT disponible: ${formatMoney(balance.usdt.free, 2)}`,
        `USDT bloqueado: ${formatMoney(balance.usdt.locked, 2)}`,
        "",
        "Exposición actual:",
        topBalances || "Sin balances positivos."
      ].join("\n")
    );
  }));

  bot.onText(/^\/orders(?:@\w)?(?:\s+([A-Z0-9]+))?$/i, requireAdmin(async (msg, match) => {
    const symbol = match?.[1]?.toUpperCase() || null;

    if (isFuturesGuardianMode()) {
      const futuresSymbol = symbol || getDefaultFuturesSymbol();
      await futuresService.syncTime();
      const orders = await futuresService.openOrders(futuresSymbol);

      if (!orders || orders.length === 0) {
        return bot.sendMessage(msg.chat.id, `✅ No tienes órdenes Futures abiertas en ${futuresSymbol}.`);
      }

      const formattedOrders = orders.map((order, index) => {
        return [
          `#${index + 1}`,
          `Par: ${order.symbol}`,
          `Order ID: ${order.orderId}`,
          `Tipo: ${order.type}`,
          `Side: ${order.side}`,
          `Precio: ${order.price}`,
          `Stop: ${order.stopPrice}`,
          `Cantidad original: ${order.origQty}`,
          `Ejecutado: ${order.executedQty}`,
          `ReduceOnly: ${order.reduceOnly}`,
          `Estado: ${order.status}`
        ].join("\n");
      });

      return sendLongMessage(
        msg.chat.id,
        [
          "📋 Órdenes abiertas Binance Futures Demo",
          `Filtro: ${futuresSymbol}`,
          "",
          formattedOrders.join("\n\n"),
          "",
          "También puedes usar:",
          `/futures orders ${futuresSymbol}`
        ].join("\n")
      );
    }

    const orders = await getOpenOrders(symbol);

    if (!orders || orders.length === 0) {
      return bot.sendMessage(
        msg.chat.id,
        symbol
          ? `✅ No tienes órdenes abiertas en ${symbol}.`
          : "✅ No tienes órdenes abiertas."
      );
    }

    const formattedOrders = orders.map((order, index) => {
      return [
        `#${index + 1}`,
        `Par: ${order.symbol}`,
        `Order ID: ${order.orderId}`,
        `Tipo: ${order.type}`,
        `Side: ${order.side}`,
        `Precio: ${order.price}`,
        `Cantidad original: ${order.origQty}`,
        `Ejecutado: ${order.executedQty}`,
        `Estado: ${order.status}`,
        `Time in Force: ${order.timeInForce}`
      ].join("\n");
    });

    await sendLongMessage(
      msg.chat.id,
      [
        "📋 Órdenes abiertas",
        symbol ? `Filtro: ${symbol}` : "Filtro: todos los pares",
        "",
        formattedOrders.join("\n\n")
      ].join("\n")
    );
  }));

  bot.onText(/^\/cancel(?:@\w)?\s+([A-Z0-9]+)$/i, requireAdmin(async (msg, match) => {
    const symbol = match?.[1]?.toUpperCase();

    if (!symbol) {
      return bot.sendMessage(
        msg.chat.id,
        [
          "Formato inválido.",
          "",
          "Usa:",
          "/cancel BTCUSDT",
          "/cancel ETHUSDT"
        ].join("\n")
      );
    }

    if (isFuturesGuardianMode()) {
      await bot.sendMessage(msg.chat.id, `🔎 Buscando órdenes Futures abiertas en ${symbol}...`);
      await futuresService.syncTime();
      const openOrders = await futuresService.openOrders(symbol);

      if (!openOrders || openOrders.length === 0) {
        return bot.sendMessage(msg.chat.id, `✅ No hay órdenes Futures abiertas para cancelar en ${symbol}.`);
      }

      if (String(process.env.GUARDIAN_DRY_RUN || "true").toLowerCase() === "true") {
        return bot.sendMessage(
          msg.chat.id,
          [
            "⚠️ GUARDIAN_DRY_RUN=true. No cancelo órdenes reales todavía.",
            `Par: ${symbol}`,
            `Órdenes detectadas: ${openOrders.length}`,
            "",
            "Para cancelar de verdad cambia GUARDIAN_DRY_RUN=false o usa Binance manualmente."
          ].join("\n")
        );
      }

      const result = await futuresService.cancelAllOpenOrders(symbol);
      return bot.sendMessage(
        msg.chat.id,
        [
          "🧹 Cancelación Futures completada",
          `Par: ${symbol}`,
          "Resultado:",
          JSON.stringify(result, null, 2)
        ].join("\n")
      );
    }

    await bot.sendMessage(
      msg.chat.id,
      `🔎 Buscando órdenes abiertas en ${symbol}...`
    );

    const openOrders = await getOpenOrders(symbol);

    if (!openOrders || openOrders.length === 0) {
      return bot.sendMessage(
        msg.chat.id,
        [
          "✅ No hay órdenes abiertas para cancelar.",
          "",
          `Par: ${symbol}`,
          "",
          "Esto significa que:",
          "- La orden ya se ejecutó.",
          "- La orden ya fue cancelada.",
          "- O nunca hubo una orden abierta en ese par."
        ].join("\n")
      );
    }

    const ordersSummary = openOrders.map((order, index) => {
      return [
        `#${index + 1}`,
        `Order ID: ${order.orderId}`,
        `Tipo: ${order.type}`,
        `Side: ${order.side}`,
        `Precio: ${order.price}`,
        `Cantidad original: ${order.origQty}`,
        `Ejecutado: ${order.executedQty}`,
        `Estado: ${order.status}`
      ].join("\n");
    });

    await bot.sendMessage(
      msg.chat.id,
      [
        "📋 Órdenes encontradas para cancelar:",
        "",
        `Par: ${symbol}`,
        `Cantidad: ${openOrders.length}`,
        "",
        ordersSummary.join("\n\n"),
        "",
        "Cancelando..."
      ].join("\n")
    );

    let result;

    try {
      result = await cancelOpenOrders(symbol);
    } catch (error) {
      const message = formatError(error);

      if (
        message.includes("Unknown order sent") ||
        message.includes("Unknown order")
      ) {
        return bot.sendMessage(
          msg.chat.id,
          [
            "⚠️ Binance ya no encontró la orden.",
            "",
            `Par: ${symbol}`,
            "",
            "Probablemente ocurrió una de estas situaciones:",
            "- La orden se ejecutó justo antes de cancelarla.",
            "- La orden ya estaba cancelada.",
            "- Binance Testnet actualizó el estado antes que el bot.",
            "",
            "Ejecuta /orders para verificar."
          ].join("\n")
        );
      }

      throw error;
    }

    const cancelledCount = Array.isArray(result) ? result.length : 0;

    await bot.sendMessage(
      msg.chat.id,
      [
        "🧹 Cancelación completada",
        "",
        `Par: ${symbol}`,
        `Órdenes canceladas: ${cancelledCount}`,
        "",
        cancelledCount > 0
          ? "✅ Tus fondos bloqueados deberían liberarse en el balance."
          : "⚠️ Binance no devolvió órdenes canceladas.",
        "",
        "Ahora puedes verificar con:",
        "/balance",
        "/orders"
      ].join("\n")
    );
  }));

  bot.onText(/^\/cancel(?:@\w)?$/i, requireAdmin(async (msg) => {
    await bot.sendMessage(
      msg.chat.id,
      [
        "Formato inválido.",
        "",
        "Debes indicar el par que quieres cancelar.",
        "",
        "Ejemplos:",
        "/cancel BTCUSDT",
        "/cancel ETHUSDT",
        "/cancel BNBUSDT"
      ].join("\n")
    );
  }));


  bot.onText(/^\/trades(?:@\w)?$/i, requireAdmin(async (msg) => {
    const result = await sessionManager.getSessionTrades();

    if (!result.session) {
      return bot.sendMessage(msg.chat.id, "No hay sesión activa.");
    }

    const trades = result.trades || [];
    const activeRisk = trades
      .filter((trade) => ["OPEN", "ACTIVE", "OPEN_MANUAL", "MANUAL_OPEN", "VALIDATED_MANUAL"].includes(String(trade.status || "").toUpperCase()))
      .reduce((sum, trade) => sum + Number(trade.riskAmount || 0), 0);

    if (trades.length === 0) {
      return bot.sendMessage(
        msg.chat.id,
        [
          "📋 Operaciones de sesión",
          "",
          "No hay operaciones registradas.",
          `Riesgo activo: ${formatMoney(activeRisk, 2)} / ${formatMoney(result.session.maxLossLimit, 2)} USDT`
        ].join("\n")
      );
    }

    await sendLongMessage(
      msg.chat.id,
      [
        "📋 Operaciones de sesión",
        "",
        `Riesgo activo: ${formatMoney(activeRisk, 2)} / ${formatMoney(result.session.maxLossLimit, 2)} USDT`,
        "",
        trades.map(formatTradeLine).join("\n\n")
      ].join("\n")
    );
  }));

  bot.onText(/^\/trade(?:@\w)?\s+cancel\s+(trade_\d+)$/i, requireAdmin(async (msg, match) => {
    const tradeId = match?.[1];
    const trade = await sessionManager.cancelManualTrade(tradeId, {
      cancelledBy: String(msg.chat.id),
      reason: "El trader indicó que no ejecutó o canceló la entrada manual."
    });

    await bot.sendMessage(
      msg.chat.id,
      [
        "🧹 Riesgo liberado",
        "",
        `Trade ID: ${trade.id}`,
        `Par: ${trade.symbol}`,
        `Estado: ${trade.status}`,
        `Riesgo liberado: ${formatMoney(trade.riskAmount || 0, 2)} USDT`,
        "",
        "Verifica con /trades"
      ].join("\n")
    );
  }));

  bot.onText(/^\/trade(?:@\w)?\s+close\s+(trade_\d+)(?:\s+PNL\s*:\s*(-?[\d.]+))?$/i, requireAdmin(async (msg, match) => {
    const tradeId = match?.[1];
    const pnl = Number(match?.[2] || extractTradePnl(msg.text) || 0);
    const trade = await sessionManager.closeManualTrade(tradeId, {
      pnl,
      closedBy: String(msg.chat.id),
      reason: "Cierre manual informado por el trader."
    });

    await bot.sendMessage(
      msg.chat.id,
      [
        "✅ Operación manual cerrada en el registro",
        "",
        `Trade ID: ${trade.id}`,
        `Par: ${trade.symbol}`,
        `Estado: ${trade.status}`,
        `PNL informado: ${formatMoney(trade.realizedPnl || 0, 2)} USDT`,
        `Riesgo liberado: ${formatMoney(trade.riskAmount || 0, 2)} USDT`,
        "",
        "Verifica con /trades"
      ].join("\n")
    );
  }));

  bot.onText(/^\/trade(?:@\w)?$/i, requireAdmin(async (msg) => {
    await bot.sendMessage(
      msg.chat.id,
      [
        "📌 Comandos de operaciones manuales:",
        "",
        "/trades",
        "/trade cancel trade_ID",
        "/trade close trade_ID PNL:15.50",
        "",
        "Ejemplo:",
        "/trade close trade_1778089999999 PNL:2.35"
      ].join("\n")
    );
  }));

  bot.on("message", requireAdmin(async (msg) => {
    const text = msg.text?.trim();

    console.log("Mensaje recibido:", {
      chatId: msg.chat.id,
      text
    });

    if (!text) return;

    if (text.toLowerCase().startsWith("/session")) {
      return handleSessionCommand(msg, text);
    }

    if (text.startsWith("/")) return;

    let signal;

    try {
      signal = parseSignal(text);
    } catch (error) {
      return bot.sendMessage(
        msg.chat.id,
        [
          "⚠️ Mensaje recibido, pero no tiene formato de señal.",
          "",
          "Formatos válidos:",
          "",
          "1) Orden LIMIT simple:",
          "LONG BTCUSDT 65000 5%",
          "",
          "2) Entrada + SL + TP:",
          "LONG ETHUSDT ENTRADA:3000 SL:2900 TP:3200 5%",
          "",
          `Detalle: ${formatError(error)}`
        ].join("\n")
      );
    }

    const permission = await sessionManager.canOpenTrade(signal);

    if (isManualGuardianMode()) {
      const trade = await sessionManager.registerManualTrade(
        signal,
        "telegram_manual_guardian",
        permission.risk,
        { note: "Validada por Telegram. Entrada pendiente de ejecución manual en Binance." }
      );

      const direction = signal.direction || (signal.side === "SELL" ? "SHORT" : "LONG");
      const closeHint = `/trade close ${trade.id} PNL:0`;
      const cancelHint = `/trade cancel ${trade.id}`;

      return bot.sendMessage(
        msg.chat.id,
        [
          "✅ OPERACIÓN PERMITIDA PARA ENTRADA MANUAL",
          "",
          `Trade ID: ${trade.id}`,
          `Modo: MANUAL_GUARDIAN`,
          `Dirección: ${direction}`,
          `Operación Binance manual: ${signal.side}`,
          `Par: ${signal.symbol}`,
          `Entrada: ${signal.entryPrice}`,
          `Capital: ${signal.capitalPercent}%`,
          signal.stopLoss ? `SL: ${signal.stopLoss}` : null,
          signal.takeProfit ? `TP: ${signal.takeProfit}` : null,
          "",
          "🛡️ Validación de sesión aprobada:",
          `Capital base: ${formatMoney(permission.session.baseCapital, 2)} USDT`,
          `Modo riesgo: ${permission.risk.mode}`,
          `Exposición estimada: ${formatMoney(permission.risk.estimatedExposure, 2)} USDT`,
          permission.risk.estimatedQuantity ? `Cantidad sugerida: ${permission.risk.estimatedQuantity.toFixed(8)} ${signal.symbol.replace("USDT", "")}` : null,
          `Riesgo operación: ${formatMoney(permission.risk.tradeRisk || permission.risk.estimatedExposure, 2)} USDT`,
          `Riesgo activo total: ${formatMoney(permission.risk.activeRiskAfter || permission.risk.estimatedExposure, 2)} / ${formatMoney(permission.risk.maxActiveRisk, 2)} USDT`,
          "",
          "📌 Ahora colócala MANUALMENTE en Binance con esos datos.",
          "El bot NO abrió ninguna orden.",
          "",
          "Cuando cierres la operación manual en Binance, libera el riesgo con:",
          closeHint,
          "",
          "Si NO ejecutas esta entrada manual, cancela el registro con:",
          cancelHint,
          "",
          "Para ver el riesgo activo:",
          "/trades"
        ].filter(Boolean).join("\n")
      );
    }

    await bot.sendMessage(
      msg.chat.id,
      [
        "📥 Señal recibida y validada:",
        "",
        `Tipo: ${signal.type}`,
        `Operación: ${signal.side}`,
        `Par: ${signal.symbol}`,
        `Entrada: ${signal.entryPrice}`,
        `Capital: ${signal.capitalPercent}%`,
        signal.stopLoss ? `SL: ${signal.stopLoss}` : null,
        signal.takeProfit ? `TP: ${signal.takeProfit}` : null,
        "",
        "🛡️ Validación de sesión aprobada:",
        `Capital base: ${formatMoney(permission.session.baseCapital, 2)} USDT`,
        `Modo riesgo: ${permission.risk.mode}`,
        `Exposición estimada: ${formatMoney(permission.risk.estimatedExposure, 2)} USDT`,
        permission.risk.estimatedQuantity ? `Cantidad estimada: ${permission.risk.estimatedQuantity.toFixed(8)}` : null,
        `Riesgo operación: ${formatMoney(permission.risk.tradeRisk || permission.risk.estimatedExposure, 2)} USDT`,
        `Riesgo activo total: ${formatMoney(permission.risk.activeRiskAfter || permission.risk.estimatedExposure, 2)} / ${formatMoney(permission.risk.maxActiveRisk, 2)} USDT`,
        "",
        "Procesando orden..."
      ].filter(Boolean).join("\n")
    );

    const result = await executeSignal(signal);

    await sessionManager.registerTrade(signal, result, "telegram", permission.risk);

    const entry = result.entryResult;

    await bot.sendMessage(
      msg.chat.id,
      [
        entry.testMode ? "🧪 Orden validada en TEST_MODE." : "✅ Orden enviada a Binance.",
        "",
        `Par: ${signal.symbol}`,
        `Side: ${signal.side}`,
        `Precio: ${entry.payload.price}`,
        `Cantidad: ${entry.payload.quantity}`,
        `Capital usado aprox: ${formatMoney(entry.quoteAmount, 2)} USDT`,
        `USDT disponible antes: ${formatMoney(entry.availableUSDT, 2)}`,
        "",
        "Payload:",
        JSON.stringify(entry.payload, null, 2)
      ].join("\n")
    );

    if (result.needsOcoAfterFill) {
      await bot.sendMessage(
        msg.chat.id,
        app.testMode
          ? "🧪 En TEST_MODE no se inicia monitoreo real ni OCO real."
          : "⏳ Monitoreando orden de entrada. Cuando se ejecute, colocaré la OCO TP/SL."
      );

      startOrderMonitor({
        chatId: msg.chat.id,
        signal,
        entryOrder: entry
      });
    }
  }));

  bot.on("polling_error", async (error) => {
    console.error("Telegram polling error:", error.message);
  });

  console.log("Telegram Binance Bot iniciado.");
}

module.exports = {
  setupTelegramBot,
  notifyAdmin,
  bot
};