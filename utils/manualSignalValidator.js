/**
 * utils/manualSignalValidator.js
 * Valida señales manuales antes de que el usuario opere en Binance.
 *
 * Formato:
 * LONG BTCUSDT ENTRADA:81400 SL:80900 TP:82400 2%
 * SHORT BTCUSDT ENTRADA:81400 SL:81900 TP:80900 2%
 */

function n(value, fallback = 0) {
  const x = Number(value);
  return Number.isFinite(x) ? x : fallback;
}

function parseManualSignal(text) {
  const clean = String(text || "").trim().replace(/\s+/g, " ");
  const match = clean.match(
    /^(LONG|SHORT)\s+([A-Z0-9]+)\s+ENTRADA\s*:\s*([0-9.]+)\s+SL\s*:\s*([0-9.]+)\s+TP\s*:\s*([0-9.]+)\s+([0-9.]+)\s*%$/i
  );

  if (!match) return null;

  return {
    side: match[1].toUpperCase(),
    symbol: match[2].toUpperCase(),
    entry: n(match[3]),
    stopLoss: n(match[4]),
    takeProfit: n(match[5]),
    capitalPercent: n(match[6]),
    raw: clean,
  };
}

function validateManualSignal(signal, context = {}) {
  const baseCapital = n(context.baseCapital, n(process.env.SESSION_DEFAULT_BASE_CAPITAL, 1000));
  const initialEquity = n(context.initialEquity, n(process.env.SESSION_INITIAL_EQUITY, 10000));
  const activeRisk = n(context.activeRisk, 0);

  const minRisk = n(process.env.MIN_RISK_USDT, 1);
  const maxActiveRiskPercent = n(process.env.MAX_ACTIVE_RISK_PERCENT, n(process.env.SESSION_MAX_LOSS_PERCENT, 10));
  const maxActiveRisk = baseCapital * (maxActiveRiskPercent / 100);

  const errors = [];

  if (!signal) errors.push("Formato inválido.");
  if (signal) {
    if (signal.entry <= 0) errors.push("ENTRADA debe ser mayor a 0.");
    if (signal.stopLoss <= 0) errors.push("SL debe ser mayor a 0.");
    if (signal.takeProfit <= 0) errors.push("TP debe ser mayor a 0.");
    if (signal.capitalPercent <= 0) errors.push("El porcentaje debe ser mayor a 0.");

    if (signal.side === "LONG") {
      if (!(signal.stopLoss < signal.entry)) errors.push("Para LONG, el SL debe estar debajo de la entrada.");
      if (!(signal.takeProfit > signal.entry)) errors.push("Para LONG, el TP debe estar arriba de la entrada.");
    }

    if (signal.side === "SHORT") {
      if (!(signal.stopLoss > signal.entry)) errors.push("Para SHORT, el SL debe estar arriba de la entrada.");
      if (!(signal.takeProfit < signal.entry)) errors.push("Para SHORT, el TP debe estar debajo de la entrada.");
    }
  }

  if (errors.length) {
    return {
      ok: false,
      errors,
      baseCapital,
      initialEquity,
      activeRisk,
      maxActiveRisk,
    };
  }

  const exposure = initialEquity * (signal.capitalPercent / 100);
  const qty = exposure / signal.entry;
  const distanceToStop = Math.abs(signal.entry - signal.stopLoss);
  const estimatedRisk = qty * distanceToStop;
  const newActiveRisk = activeRisk + estimatedRisk;

  if (estimatedRisk < minRisk) {
    errors.push(
      `La operación no cumple el riesgo mínimo. Riesgo estimado: ${estimatedRisk.toFixed(2)} USDT. Mínimo: ${minRisk} USDT.`
    );
  }

  if (newActiveRisk > maxActiveRisk) {
    errors.push(
      `Riesgo activo excedido. Nuevo riesgo: ${newActiveRisk.toFixed(2)} / ${maxActiveRisk.toFixed(2)} USDT.`
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    baseCapital,
    initialEquity,
    activeRisk,
    maxActiveRisk,
    exposure,
    qty,
    distanceToStop,
    estimatedRisk,
    newActiveRisk,
  };
}

module.exports = {
  parseManualSignal,
  validateManualSignal,
};
