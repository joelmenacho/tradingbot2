/**
 * Sistema de Gestión de Trading v3 - Riesgo de Sesión
 *
 * Modo Manual Guardian:
 * - El bot valida la operación antes de que el trader entre manualmente.
 * - No abre órdenes por sí mismo cuando AUTO_EXECUTE_ORDERS=false.
 * - La operación validada se registra como riesgo activo manual.
 * - El riesgo activo se libera con /trade close o /trade cancel.
 *
 * Reglas:
 * - Pérdida máxima por sesión: 10% del Capital Base.
 * - Protección de ganancias: +20% del Capital Base.
 * - Trailing de sesión: 50% de la ganancia máxima.
 * - Riesgo activo máximo: 10% del Capital Base.
 * - Si hay Stop Loss, calcula riesgo real por distancia entrada-SL.
 * - Las ganancias intra-sesión NO aumentan el riesgo permitido.
 */

const MIN_RISK_USDT = Number(process.env.MIN_RISK_USDT || 1);

function toNumber(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`${name} debe ser numérico.`);
  }
  return number;
}

function calculateMaxLoss(baseCapital) {
  return toNumber(baseCapital, "baseCapital") * 0.10;
}

function calculateProtectionTrigger(baseCapital) {
  return toNumber(baseCapital, "baseCapital") * 0.20;
}

function calculateTrailingFloor(maxProfit) {
  return toNumber(maxProfit, "maxProfit") * 0.50;
}

function normalizeSide(side) {
  const value = String(side || "").toUpperCase();
  if (["LONG", "BUY"].includes(value)) return "LONG";
  if (["SHORT", "SELL"].includes(value)) return "SHORT";
  throw new Error("Side inválido. Usa LONG/BUY o SHORT/SELL.");
}

function calculateTradeRiskFromStop({ side, entryPrice, stopLoss, quantity }) {
  const normalizedSide = normalizeSide(side);
  const entry = toNumber(entryPrice, "entryPrice");
  const stop = toNumber(stopLoss, "stopLoss");
  const qty = toNumber(quantity, "quantity");

  if (entry <= 0) throw new Error("entryPrice debe ser mayor a 0.");
  if (stop <= 0) throw new Error("stopLoss debe ser mayor a 0.");
  if (qty <= 0) throw new Error("quantity debe ser mayor a 0.");

  if (normalizedSide === "LONG" && stop >= entry) {
    throw new Error("Para LONG, el Stop Loss debe estar debajo del precio de entrada.");
  }

  if (normalizedSide === "SHORT" && stop <= entry) {
    throw new Error("Para SHORT, el Stop Loss debe estar encima del precio de entrada.");
  }

  return Math.abs(entry - stop) * qty;
}

function estimateQuantityFromCapital({ availableUSDT, capitalPercent, entryPrice }) {
  const available = toNumber(availableUSDT, "availableUSDT");
  const percent = toNumber(capitalPercent, "capitalPercent");
  const entry = toNumber(entryPrice, "entryPrice");

  if (available <= 0) throw new Error("availableUSDT debe ser mayor a 0.");
  if (percent <= 0) throw new Error("capitalPercent debe ser mayor a 0.");
  if (entry <= 0) throw new Error("entryPrice debe ser mayor a 0.");

  const estimatedExposure = available * (percent / 100);
  return {
    estimatedExposure,
    estimatedQuantity: estimatedExposure / entry
  };
}

function isActiveRiskStatus(status) {
  const value = String(status || "").toUpperCase();
  return [
    "OPEN",
    "ACTIVE",
    "OPEN_MANUAL",
    "MANUAL_OPEN",
    "VALIDATED_MANUAL"
  ].includes(value);
}

function calculateActiveRisk(trades = []) {
  return trades
    .filter((trade) => isActiveRiskStatus(trade.status))
    .reduce((sum, trade) => sum + Number(trade.riskAmount || trade.risk_amount || 0), 0);
}

function validateTradeRisk({ signal, availableUSDT, baseCapital, activeTrades = [] }) {
  const maxActiveRisk = calculateMaxLoss(baseCapital);
  const activeRiskBefore = calculateActiveRisk(activeTrades);

  let estimatedExposure = 0;
  let estimatedQuantity = null;
  let tradeRisk = 0;
  let mode = "EXPOSURE_FALLBACK";

  if (!signal) {
    throw new Error("Señal inválida para validar riesgo.");
  }

  const hasStopRiskData = signal.entryPrice && signal.stopLoss;

  if (hasStopRiskData && signal.quantity) {
    tradeRisk = calculateTradeRiskFromStop({
      side: signal.side,
      entryPrice: signal.entryPrice,
      stopLoss: signal.stopLoss,
      quantity: signal.quantity
    });
    estimatedQuantity = Number(signal.quantity);
    estimatedExposure = Number(signal.entryPrice) * Number(signal.quantity);
    mode = "STOP_LOSS_RISK_REAL_QUANTITY";
  } else if (hasStopRiskData && signal.capitalPercent) {
    const estimated = estimateQuantityFromCapital({
      availableUSDT,
      capitalPercent: signal.capitalPercent,
      entryPrice: signal.entryPrice
    });

    estimatedExposure = estimated.estimatedExposure;
    estimatedQuantity = estimated.estimatedQuantity;
    tradeRisk = calculateTradeRiskFromStop({
      side: signal.side,
      entryPrice: signal.entryPrice,
      stopLoss: signal.stopLoss,
      quantity: estimatedQuantity
    });
    mode = "STOP_LOSS_RISK_ESTIMATED_QUANTITY";
  } else {
    const capitalPercent = Number(signal.capitalPercent);
    if (!Number.isFinite(capitalPercent) || capitalPercent <= 0) {
      throw new Error("Porcentaje de capital inválido para la operación.");
    }

    estimatedExposure = Number(availableUSDT) * (capitalPercent / 100);
    tradeRisk = estimatedExposure;
    mode = "EXPOSURE_FALLBACK_NO_STOP";
  }

  if (tradeRisk < MIN_RISK_USDT) {
    throw new Error(
      `La operación no cumple el riesgo mínimo. Riesgo estimado: ${tradeRisk.toFixed(2)} USDT. Mínimo: ${MIN_RISK_USDT} USDT.`
    );
  }

  const activeRiskAfter = activeRiskBefore + tradeRisk;

  if (activeRiskAfter > maxActiveRisk) {
    throw new Error([
      "Operación bloqueada por gestión de riesgo de sesión.",
      `Capital base de sesión: ${Number(baseCapital).toFixed(2)} USDT`,
      `Riesgo máximo activo permitido: ${maxActiveRisk.toFixed(2)} USDT`,
      `Riesgo activo actual: ${activeRiskBefore.toFixed(2)} USDT`,
      `Riesgo de esta operación: ${tradeRisk.toFixed(2)} USDT`,
      `Riesgo total si entra: ${activeRiskAfter.toFixed(2)} USDT`,
      "Recuerda: las ganancias intra-sesión NO aumentan el riesgo permitido."
    ].join("\n"));
  }

  return {
    mode,
    estimatedExposure,
    estimatedQuantity,
    tradeRisk,
    activeRiskBefore,
    activeRiskAfter,
    maxActiveRisk,
    minRiskUSDT: MIN_RISK_USDT
  };
}

module.exports = {
  calculateMaxLoss,
  calculateProtectionTrigger,
  calculateTrailingFloor,
  calculateTradeRiskFromStop,
  estimateQuantityFromCapital,
  calculateActiveRisk,
  validateTradeRisk,
  isActiveRiskStatus
};
