function calculateMaxLoss(baseCapital) {
  return Number(baseCapital) * 0.10;
}

function calculateProtectionTrigger(baseCapital) {
  return Number(baseCapital) * 0.20;
}

function calculateTrailingFloor(maxProfit) {
  return Number(maxProfit) * 0.50;
}

function validateTradeRisk({ signal, availableUSDT, baseCapital }) {
  const capitalPercent = Number(signal.capitalPercent);

  if (!Number.isFinite(capitalPercent) || capitalPercent <= 0) {
    throw new Error("Porcentaje de capital inválido para la operación.");
  }

  const estimatedExposure = Number(availableUSDT) * (capitalPercent / 100);
  const maxActiveRisk = calculateMaxLoss(baseCapital);

  if (estimatedExposure < 1) {
    throw new Error(
      `La operación no cumple el riesgo mínimo. Exposición estimada: ${estimatedExposure.toFixed(2)} USDT. Mínimo: 1 USDT.`
    );
  }

  if (estimatedExposure > maxActiveRisk) {
    throw new Error(
      [
        "Operación bloqueada por gestión de riesgo de sesión.",
        `Capital base de sesión: ${Number(baseCapital).toFixed(2)} USDT`,
        `Riesgo máximo activo permitido: ${maxActiveRisk.toFixed(2)} USDT`,
        `Exposición estimada de esta operación: ${estimatedExposure.toFixed(2)} USDT`,
        "Reduce el porcentaje de capital o inicia una sesión con mayor capital consolidado."
      ].join("\n")
    );
  }

  return {
    estimatedExposure,
    maxActiveRisk
  };
}

module.exports = {
  calculateMaxLoss,
  calculateProtectionTrigger,
  calculateTrailingFloor,
  validateTradeRisk
};
