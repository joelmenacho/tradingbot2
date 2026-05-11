const { session: sessionConfig } = require("../config/env");
const { getAccountBalance } = require("../services/binance.service");

const { readStore, writeStore, appendAudit } = require("./session.store");
const {
  calculateMaxLoss,
  calculateProtectionTrigger,
  calculateTrailingFloor,
  validateTradeRisk
} = require("../risk/sessionRisk.service");

const WAIT_MINUTES_BETWEEN_SESSIONS = Number(sessionConfig?.minWaitMinutes || 30);
const DEFAULT_BASE_CAPITAL = Number(sessionConfig?.defaultBaseCapital || 1000);

function nowIso() {
  return new Date().toISOString();
}

function addMinutes(date, minutes) {
  return new Date(new Date(date).getTime() + Number(minutes) * 60 * 1000);
}

function isFutureDate(dateValue) {
  if (!dateValue) return false;
  return new Date(dateValue).getTime() > Date.now();
}

function formatRemainingMs(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
}

function getActiveSession(store = readStore()) {
  const session = store.currentSession;

  if (!session) return null;

  if (!["ACTIVE", "PROFIT_PROTECTION"].includes(session.status)) {
    return null;
  }

  return session;
}

/**
 * Equity simplificado y estable para Testnet.
 *
 * IMPORTANTE:
 * Binance Testnet trae muchos activos raros:
 * 这是测试币, 456, STEEM, ONT, QTUM, etc.
 *
 * Si intentamos valorar todos esos tokens contra USDT, el bot puede tardar demasiado
 * o quedarse esperando porque algunos pares no existen o no tienen precio válido.
 *
 * Para esta fase usamos:
 * USDT libre + USDT bloqueado
 *
 * Esto permite que /session status y /session close respondan rápido.
 */
async function getCurrentEquityUSDT() {
  const balance = await getAccountBalance();

  const usdtFree = Number(balance?.usdt?.free || 0);
  const usdtLocked = Number(balance?.usdt?.locked || 0);

  return usdtFree + usdtLocked;
}

function ensureStoreShape(store) {
  return {
    consolidatedCapital: Number(store.consolidatedCapital || DEFAULT_BASE_CAPITAL),
    currentSession: store.currentSession || null,
    lastSessionClosedAt: store.lastSessionClosedAt || null,
    lastCloseType: store.lastCloseType || null,
    blockedUntil: store.blockedUntil || null,
    audit: Array.isArray(store.audit) ? store.audit : []
  };
}

async function startSession({ device = "telegram", startedBy = "admin" } = {}) {
  const store = ensureStoreShape(readStore());

  if (getActiveSession(store)) {
    throw new Error("Ya existe una sesión activa. Usa /session status o /session close.");
  }

  if (isFutureDate(store.blockedUntil)) {
    const remaining = new Date(store.blockedUntil).getTime() - Date.now();

    throw new Error(
      `Nueva sesión bloqueada. Debes esperar ${formatRemainingMs(remaining)} antes de iniciar otra sesión.`
    );
  }

  const baseCapital = Number(store.consolidatedCapital || DEFAULT_BASE_CAPITAL);
  const initialEquity = await getCurrentEquityUSDT();

  const session = {
    id: `session_${Date.now()}`,
    status: "ACTIVE",

    baseCapital,
    consolidatedCapital: Number(store.consolidatedCapital || DEFAULT_BASE_CAPITAL),

    initialEquity,
    currentEquity: initialEquity,
    currentProfit: 0,
    maxProfit: 0,

    protectionMode: false,
    botIntervened: false,
    automaticIntervention: false,

    maxLossLimit: calculateMaxLoss(baseCapital),
    protectionTrigger: calculateProtectionTrigger(baseCapital),
    trailingFloor: null,

    trades: [],

    startedAt: nowIso(),
    startedBy,
    closedAt: null,
    closedBy: null,
    closeType: null,
    closeReason: null,

    device
  };

  store.currentSession = session;
  store.blockedUntil = null;

  writeStore(store);

  appendAudit({
    type: "SESSION_STARTED",
    sessionId: session.id,
    baseCapital,
    initialEquity,
    device,
    startedBy,
    createdAt: nowIso()
  });

  return session;
}

async function updateSessionMetrics() {
  const store = ensureStoreShape(readStore());
  const session = getActiveSession(store);

  if (!session) {
    return null;
  }

  const currentEquity = await getCurrentEquityUSDT();
  const currentProfit = currentEquity - Number(session.initialEquity || currentEquity);
  const maxProfit = Math.max(Number(session.maxProfit || 0), currentProfit);

  session.currentEquity = currentEquity;
  session.currentProfit = currentProfit;
  session.maxProfit = maxProfit;

  if (!session.protectionMode && currentProfit >= Number(session.protectionTrigger)) {
    session.protectionMode = true;
    session.status = "PROFIT_PROTECTION";
    session.trailingFloor = calculateTrailingFloor(maxProfit);

    appendAudit({
      type: "PROFIT_PROTECTION_ACTIVATED",
      sessionId: session.id,
      currentProfit,
      maxProfit,
      trailingFloor: session.trailingFloor,
      createdAt: nowIso()
    });
  }

  if (session.protectionMode) {
    session.trailingFloor = calculateTrailingFloor(maxProfit);
  }

  store.currentSession = session;
  writeStore(store);

  return session;
}

async function getSessionStatus() {
  const store = ensureStoreShape(readStore());
  const session = await updateSessionMetrics();

  const blocked = isFutureDate(store.blockedUntil);
  const remaining = blocked
    ? formatRemainingMs(new Date(store.blockedUntil).getTime() - Date.now())
    : null;

  return {
    consolidatedCapital: Number(store.consolidatedCapital || DEFAULT_BASE_CAPITAL),
    lastSessionClosedAt: store.lastSessionClosedAt,
    lastCloseType: store.lastCloseType,
    blockedUntil: store.blockedUntil,
    blocked,
    remaining,
    currentSession: session
  };
}

async function canOpenTrade(signal) {
  const store = ensureStoreShape(readStore());
  const session = await updateSessionMetrics();

  if (isFutureDate(store.blockedUntil)) {
    const remaining = new Date(store.blockedUntil).getTime() - Date.now();

    throw new Error(
      `Operación bloqueada. Debes esperar ${formatRemainingMs(remaining)} para iniciar una nueva sesión.`
    );
  }

  if (!session) {
    throw new Error("No hay sesión activa. Inicia una sesión con /session start antes de operar.");
  }

  if (session.status === "PROFIT_PROTECTION" || session.protectionMode) {
    throw new Error(
      [
        "Operación bloqueada por Modo Protección de Ganancias.",
        "No se permiten nuevas entradas ni aumento de exposición.",
        "Solo se permite gestionar o cerrar posiciones abiertas."
      ].join("\n")
    );
  }

  if (Number(session.currentProfit) <= -Number(session.maxLossLimit)) {
    throw new Error(
      [
        "Operación bloqueada: la sesión alcanzó o superó la pérdida máxima permitida.",
        `Pérdida actual: ${Number(session.currentProfit).toFixed(2)} USDT`,
        `Límite: -${Number(session.maxLossLimit).toFixed(2)} USDT`
      ].join("\n")
    );
  }

  const balance = await getAccountBalance();
  const availableUSDT = Number(balance?.usdt?.free || 0);

  const risk = validateTradeRisk({
    signal,
    availableUSDT,
    baseCapital: session.baseCapital,
    activeTrades: session.trades || []
  });

  return {
    allowed: true,
    session,
    risk
  };
}

async function registerTrade(signal, result, source = "manual", risk = null) {
  const store = ensureStoreShape(readStore());
  const session = getActiveSession(store);

  if (!session) {
    return null;
  }

  const trade = {
    id: `trade_${Date.now()}`,
    source,

    symbol: signal.symbol,
    side: signal.side,
    type: signal.type,

    entryPrice: signal.entryPrice,
    capitalPercent: signal.capitalPercent,
    stopLoss: signal.stopLoss || null,
    takeProfit: signal.takeProfit || null,

    riskMode: risk?.mode || null,
    riskAmount: risk?.tradeRisk || null,
    activeRiskBefore: risk?.activeRiskBefore || null,
    activeRiskAfter: risk?.activeRiskAfter || null,
    estimatedQuantity: risk?.estimatedQuantity || null,
    status: "OPEN",

    orderId: result?.entryResult?.order?.orderId || null,
    quantity: result?.entryResult?.payload?.quantity || null,
    quoteAmount: result?.entryResult?.quoteAmount || null,

    createdAt: nowIso()
  };

  session.trades = Array.isArray(session.trades) ? session.trades : [];
  session.trades.push(trade);

  store.currentSession = session;
  writeStore(store);

  appendAudit({
    type: "TRADE_REGISTERED",
    sessionId: session.id,
    trade,
    createdAt: nowIso()
  });

  return trade;
}


async function registerManualTrade(signal, source = "telegram_manual_guardian", risk = null, meta = {}) {
  const store = ensureStoreShape(readStore());
  const session = getActiveSession(store);

  if (!session) {
    throw new Error("No hay sesión activa para registrar la operación manual.");
  }

  const trade = {
    id: `trade_${Date.now()}`,
    source,
    manualExecution: true,

    symbol: signal.symbol,
    side: signal.side,
    direction: signal.direction || (signal.side === "SELL" ? "SHORT" : "LONG"),
    type: signal.type,

    entryPrice: signal.entryPrice,
    capitalPercent: signal.capitalPercent,
    stopLoss: signal.stopLoss || null,
    takeProfit: signal.takeProfit || null,

    riskMode: risk?.mode || null,
    riskAmount: risk?.tradeRisk || null,
    activeRiskBefore: risk?.activeRiskBefore || null,
    activeRiskAfter: risk?.activeRiskAfter || null,
    maxActiveRisk: risk?.maxActiveRisk || null,
    estimatedQuantity: risk?.estimatedQuantity || null,
    estimatedExposure: risk?.estimatedExposure || null,

    status: "OPEN_MANUAL",
    orderId: null,
    quantity: risk?.estimatedQuantity || null,
    quoteAmount: risk?.estimatedExposure || null,

    note: meta.note || "Operación validada por bot para ejecución manual en Binance.",
    createdAt: nowIso(),
    openedAt: nowIso()
  };

  session.trades = Array.isArray(session.trades) ? session.trades : [];
  session.trades.push(trade);

  store.currentSession = session;
  writeStore(store);

  appendAudit({
    type: "MANUAL_TRADE_VALIDATED_AND_REGISTERED",
    sessionId: session.id,
    trade,
    createdAt: nowIso()
  });

  return trade;
}

async function cancelManualTrade(tradeId, { cancelledBy = "admin", reason = "No ejecutada manualmente" } = {}) {
  const store = ensureStoreShape(readStore());
  const session = getActiveSession(store);

  if (!session) {
    throw new Error("No hay sesión activa.");
  }

  const trades = Array.isArray(session.trades) ? session.trades : [];
  const trade = trades.find((item) => item.id === tradeId);

  if (!trade) {
    throw new Error(`No se encontró la operación ${tradeId}.`);
  }

  if (!["OPEN_MANUAL", "OPEN", "ACTIVE", "VALIDATED_MANUAL"].includes(String(trade.status || "").toUpperCase())) {
    throw new Error(`La operación ${tradeId} no está activa. Estado actual: ${trade.status}.`);
  }

  trade.status = "CANCELED_MANUAL";
  trade.cancelledAt = nowIso();
  trade.cancelledBy = cancelledBy;
  trade.cancelReason = reason;

  store.currentSession = session;
  writeStore(store);

  appendAudit({
    type: "MANUAL_TRADE_CANCELED",
    sessionId: session.id,
    tradeId,
    reason,
    cancelledBy,
    createdAt: nowIso()
  });

  return trade;
}

async function closeManualTrade(tradeId, { pnl = 0, closedBy = "admin", reason = "Cierre manual de operación" } = {}) {
  const store = ensureStoreShape(readStore());
  const session = getActiveSession(store);

  if (!session) {
    throw new Error("No hay sesión activa.");
  }

  const trades = Array.isArray(session.trades) ? session.trades : [];
  const trade = trades.find((item) => item.id === tradeId);

  if (!trade) {
    throw new Error(`No se encontró la operación ${tradeId}.`);
  }

  if (!["OPEN_MANUAL", "OPEN", "ACTIVE", "VALIDATED_MANUAL"].includes(String(trade.status || "").toUpperCase())) {
    throw new Error(`La operación ${tradeId} no está activa. Estado actual: ${trade.status}.`);
  }

  const realizedPnl = Number(pnl || 0);

  trade.status = "CLOSED_MANUAL";
  trade.realizedPnl = realizedPnl;
  trade.closedAt = nowIso();
  trade.closedBy = closedBy;
  trade.closeReason = reason;

  session.manualRealizedPnl = Number(session.manualRealizedPnl || 0) + realizedPnl;

  store.currentSession = session;
  writeStore(store);

  appendAudit({
    type: "MANUAL_TRADE_CLOSED",
    sessionId: session.id,
    tradeId,
    realizedPnl,
    closedBy,
    reason,
    createdAt: nowIso()
  });

  return trade;
}

async function getSessionTrades() {
  const session = await updateSessionMetrics();
  if (!session) return { session: null, trades: [] };
  return {
    session,
    trades: Array.isArray(session.trades) ? session.trades : []
  };
}

async function closeSessionManually({ device = "telegram", closedBy = "admin" } = {}) {
  const store = ensureStoreShape(readStore());

  if (!store.currentSession) {
    throw new Error("No hay una sesión activa para cerrar.");
  }

  const session = store.currentSession;

  const finalEquity = await getCurrentEquityUSDT();
  const finalProfit = finalEquity - Number(session.initialEquity || finalEquity);

  const wasAutomaticIntervention =
    Boolean(session.automaticIntervention) ||
    Boolean(session.botIntervened) ||
    session.closeType === "AUTOMATIC";

  const isPositive = finalProfit > 0;
  const consolidated = isPositive && !wasAutomaticIntervention;

  if (consolidated) {
    store.consolidatedCapital = finalEquity;
  }

  const closedAt = nowIso();
  const blockedUntil = addMinutes(closedAt, WAIT_MINUTES_BETWEEN_SESSIONS).toISOString();

  const closedSession = {
    ...session,
    status: "CLOSED_MANUAL",
    closedAt,
    closedBy,
    device,
    finalEquity,
    finalProfit,
    closeType: "MANUAL",
    closeReason: "Cierre manual del trader",
    consolidated
  };

  store.audit = Array.isArray(store.audit) ? store.audit : [];
  store.audit.push(closedSession);

  store.currentSession = null;
  store.lastSessionClosedAt = closedAt;
  store.lastCloseType = "MANUAL";
  store.blockedUntil = blockedUntil;

  writeStore(store);

  appendAudit({
    type: "SESSION_CLOSED_MANUAL",
    sessionId: session.id,
    finalEquity,
    finalProfit,
    consolidated,
    consolidatedCapital: store.consolidatedCapital,
    blockedUntil,
    device,
    closedBy,
    createdAt: nowIso()
  });

  return {
    finalEquity,
    finalProfit,
    previousBaseCapital: session.baseCapital,
    consolidated,
    consolidatedCapital: Number(store.consolidatedCapital || DEFAULT_BASE_CAPITAL),
    blockedUntil
  };
}

async function closeSessionAutomatically(reason = "Cierre automático") {
  const store = ensureStoreShape(readStore());
  const session = await updateSessionMetrics();

  if (!session) {
    throw new Error("No hay sesión activa para cerrar automáticamente.");
  }

  const finalEquity = await getCurrentEquityUSDT();
  const finalProfit = finalEquity - Number(session.initialEquity || finalEquity);

  session.status = "CLOSED_AUTO";
  session.closedAt = nowIso();
  session.closeType = "AUTOMATIC";
  session.closeReason = reason;
  session.finalEquity = finalEquity;
  session.finalProfit = finalProfit;
  session.botIntervened = true;
  session.automaticIntervention = true;
  session.consolidated = false;

  store.audit = Array.isArray(store.audit) ? store.audit : [];
  store.audit.push(session);

  store.currentSession = null;
  store.lastSessionClosedAt = session.closedAt;
  store.lastCloseType = "AUTOMATIC";
  store.blockedUntil = addMinutes(session.closedAt, WAIT_MINUTES_BETWEEN_SESSIONS).toISOString();

  // Regla: los cierres automáticos NO consolidan capital.
  writeStore(store);

  appendAudit({
    type: "SESSION_CLOSED_AUTO",
    sessionId: session.id,
    reason,
    finalEquity,
    finalProfit,
    consolidated: false,
    consolidatedCapital: store.consolidatedCapital,
    blockedUntil: store.blockedUntil,
    createdAt: nowIso()
  });

  return {
    session,
    finalEquity,
    finalProfit,
    consolidated: false,
    consolidatedCapital: Number(store.consolidatedCapital || DEFAULT_BASE_CAPITAL),
    blockedUntil: store.blockedUntil
  };
}

function resetSessionStore() {
  const store = {
    consolidatedCapital: DEFAULT_BASE_CAPITAL,
    currentSession: null,
    lastSessionClosedAt: null,
    lastCloseType: null,
    blockedUntil: null,
    audit: []
  };

  writeStore(store);

  appendAudit({
    type: "SESSION_STORE_RESET",
    createdAt: nowIso()
  });

  return store;
}

module.exports = {
  startSession,
  getSessionStatus,
  canOpenTrade,
  registerTrade,
  registerManualTrade,
  cancelManualTrade,
  closeManualTrade,
  getSessionTrades,
  closeSessionManually,
  closeSessionAutomatically,
  resetSessionStore,
  updateSessionMetrics
};