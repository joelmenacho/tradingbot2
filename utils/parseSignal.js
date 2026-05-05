function parseSimpleSignal(text) {
  const regex = /^(LONG|BUY|SHORT|SELL)\s+([A-Z0-9]+)\s+([\d.]+)\s+([\d.]+)%$/i;
  const match = text.trim().match(regex);

  if (!match) return null;

  const [, sideRaw, symbolRaw, entryRaw, percentRaw] = match;

  return {
    type: "SIMPLE_LIMIT",
    side: normalizeSide(sideRaw),
    symbol: symbolRaw.toUpperCase(),
    entryPrice: Number(entryRaw),
    capitalPercent: Number(percentRaw),
    stopLoss: null,
    takeProfit: null
  };
}

function parseAdvancedSignal(text) {
  const clean = text.trim().replace(/\s+/g, " ");
  const mainRegex = /^(LONG|BUY|SHORT|SELL)\s+([A-Z0-9]+)/i;
  const main = clean.match(mainRegex);

  if (!main) return null;

  const side = normalizeSide(main[1]);
  const symbol = main[2].toUpperCase();

  const entry = extractNumber(clean, /ENTRADA\s*:\s*([\d.]+)/i);
  const sl = extractNumber(clean, /SL\s*:\s*([\d.]+)/i);
  const tp = extractNumber(clean, /TP\s*:\s*([\d.]+)/i);
  const percent = extractNumber(clean, /([\d.]+)\s*%/i);

  if (!entry || !sl || !tp) return null;

  return {
    type: "ADVANCED_OCO",
    side,
    symbol,
    entryPrice: entry,
    capitalPercent: percent || 5,
    stopLoss: sl,
    takeProfit: tp
  };
}

function extractNumber(text, regex) {
  const match = text.match(regex);
  return match ? Number(match[1]) : null;
}

function normalizeSide(side) {
  const value = side.toUpperCase();

  if (value === "LONG" || value === "BUY") return "BUY";
  if (value === "SHORT" || value === "SELL") return "SELL";

  throw new Error(`Operación no soportada: ${side}`);
}

function validateSignal(signal) {
  if (!signal) {
    throw new Error(
      "Formato inválido. Usa: LONG BTCUSDT 65000 5% o LONG ETHUSDT ENTRADA:3000 SL:2900 TP:3200 5%"
    );
  }

  if (!signal.symbol.endsWith("USDT")) {
    throw new Error("Por seguridad, esta versión solo permite pares contra USDT.");
  }

  if (!Number.isFinite(signal.entryPrice) || signal.entryPrice <= 0) {
    throw new Error("Precio de entrada inválido.");
  }

  if (!Number.isFinite(signal.capitalPercent) || signal.capitalPercent <= 0) {
    throw new Error("Porcentaje de capital inválido.");
  }

  if (signal.type === "ADVANCED_OCO") {
    if (!Number.isFinite(signal.stopLoss) || signal.stopLoss <= 0) {
      throw new Error("Stop Loss inválido.");
    }

    if (!Number.isFinite(signal.takeProfit) || signal.takeProfit <= 0) {
      throw new Error("Take Profit inválido.");
    }

    if (signal.side === "BUY") {
      if (signal.stopLoss >= signal.entryPrice) {
        throw new Error("Para LONG, el SL debe ser menor al precio de entrada.");
      }

      if (signal.takeProfit <= signal.entryPrice) {
        throw new Error("Para LONG, el TP debe ser mayor al precio de entrada.");
      }
    }

    if (signal.side === "SELL") {
      throw new Error("SHORT real no está soportado en Spot. Para SHORT necesitas Binance Futures o Margin.");
    }
  }

  return true;
}

function parseSignal(text) {
  const advanced = parseAdvancedSignal(text);
  if (advanced) {
    validateSignal(advanced);
    return advanced;
  }

  const simple = parseSimpleSignal(text);
  if (simple) {
    validateSignal(simple);
    return simple;
  }

  validateSignal(null);
}

module.exports = {
  parseSignal
};
