const { app } = require("../config/env");

function validateCapitalPercent(percent) {
  if (!Number.isFinite(percent)) {
    throw new Error("El porcentaje de capital no es válido.");
  }

  if (percent <= 0) {
    throw new Error("El porcentaje de capital debe ser mayor a 0.");
  }

  if (percent > app.maxCapitalPercentPerTrade) {
    throw new Error(
      `Riesgo demasiado alto. Máximo permitido por operación: ${app.maxCapitalPercentPerTrade}%.`
    );
  }

  return true;
}

function calculateQuoteAmount(availableUSDT, percent) {
  validateCapitalPercent(percent);

  const amount = availableUSDT * (percent / 100);

  if (amount <= 0) {
    throw new Error("El monto calculado para la operación es inválido.");
  }

  return amount;
}

module.exports = {
  validateCapitalPercent,
  calculateQuoteAmount
};
