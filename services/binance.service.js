const Binance = require("binance-api-node").default;
const { binance, app } = require("../config/env");
const { calculateQuoteAmount } = require("../utils/risk");

// binance-api-node agrega internamente /api/v3, por eso aquí NO usamos /api.
const binanceHttpBase = binance.testnet
  ? "https://testnet.binance.vision"
  : "https://api.binance.com";

console.log(
  "Binance endpoint:",
  binance.testnet
    ? "TESTNET https://testnet.binance.vision"
    : "REAL https://api.binance.com"
);

const client = Binance({
  apiKey: binance.apiKey,
  apiSecret: binance.apiSecret,
  useServerTime: true,
  httpBase: binanceHttpBase
});

async function getAccountBalance() {
  const account = await client.accountInfo({ recvWindow: 60000 });

  const balances = account.balances
    .filter((asset) => Number(asset.free) > 0 || Number(asset.locked) > 0)
    .map((asset) => ({
      asset: asset.asset,
      free: Number(asset.free),
      locked: Number(asset.locked),
      total: Number(asset.free) + Number(asset.locked)
    }));

  const usdt = balances.find((item) => item.asset === "USDT") || {
    asset: "USDT",
    free: 0,
    locked: 0,
    total: 0
  };

  return { usdt, balances };
}

async function getEstimatedAccountValueUSDT() {
  const { balances } = await getAccountBalance();
  let totalUSDT = 0;
  const details = [];

  for (const item of balances) {
    const qty = Number(item.total);

    if (!Number.isFinite(qty) || qty <= 0) continue;

    if (item.asset === "USDT") {
      totalUSDT += qty;
      details.push({ asset: item.asset, qty, priceUSDT: 1, valueUSDT: qty });
      continue;
    }

    const symbol = `${item.asset}USDT`;

    try {
      const ticker = await client.prices({ symbol });
      const price = Number(ticker[symbol]);

      if (Number.isFinite(price) && price > 0) {
        const valueUSDT = qty * price;
        totalUSDT += valueUSDT;
        details.push({ asset: item.asset, qty, priceUSDT: price, valueUSDT });
      }
    } catch (error) {
      // En Testnet existen activos raros sin par USDT. Se ignoran para el equity estimado.
    }
  }

  return totalUSDT;
}

async function getAvailableUSDT() {
  const balance = await getAccountBalance();
  return balance.usdt.free;
}

async function getSymbolInfo(symbol) {
  const exchangeInfo = await client.exchangeInfo();
  const symbolInfo = exchangeInfo.symbols.find((item) => item.symbol === symbol);

  if (!symbolInfo) throw new Error(`El par ${symbol} no existe en Binance.`);
  if (symbolInfo.status !== "TRADING") throw new Error(`El par ${symbol} no está habilitado para trading.`);

  return symbolInfo;
}

async function getCurrentPrice(symbol) {
  const ticker = await client.prices({ symbol });
  const price = Number(ticker[symbol]);

  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`No se pudo obtener precio actual para ${symbol}.`);
  }

  return price;
}

function getFilter(symbolInfo, filterType) {
  return symbolInfo.filters.find((filter) => filter.filterType === filterType);
}

function getPrecisionFromStep(stepSize) {
  const step = String(stepSize);
  if (!step.includes(".")) return 0;
  const decimals = step.split(".")[1];
  const firstOneIndex = decimals.indexOf("1");
  if (firstOneIndex === -1) return decimals.replace(/0+$/, "").length;
  return firstOneIndex + 1;
}

function roundToStep(value, stepSize) {
  const step = Number(stepSize);
  const precision = getPrecisionFromStep(stepSize);
  const rounded = Math.floor(Number(value) / step) * step;
  return Number(rounded.toFixed(precision));
}

function roundPriceToTick(value, tickSize) {
  const tick = Number(tickSize);
  const precision = getPrecisionFromStep(tickSize);
  const rounded = Math.floor(Number(value) / tick) * tick;
  return Number(rounded.toFixed(precision));
}

async function calculateOrderQuantity(symbol, entryPrice, capitalPercent) {
  const symbolInfo = await getSymbolInfo(symbol);

  const lotSize = getFilter(symbolInfo, "LOT_SIZE");
  const priceFilter = getFilter(symbolInfo, "PRICE_FILTER");
  const minNotional = getFilter(symbolInfo, "MIN_NOTIONAL") || getFilter(symbolInfo, "NOTIONAL");

  if (!lotSize || !priceFilter) {
    throw new Error(`No se pudieron obtener filtros de trading para ${symbol}.`);
  }

  const availableUSDT = await getAvailableUSDT();
  const quoteAmount = calculateQuoteAmount(availableUSDT, capitalPercent);

  let quantity = quoteAmount / entryPrice;
  quantity = roundToStep(quantity, lotSize.stepSize);

  const price = roundPriceToTick(entryPrice, priceFilter.tickSize);
  const notional = quantity * price;

  const minNotionalValue = Number(
    minNotional?.minNotional ||
    minNotional?.notional ||
    minNotional?.minNotionalApplyToMarket ||
    0
  );

  if (minNotionalValue && notional < minNotionalValue) {
    throw new Error(
      `La orden no cumple el mínimo notional. Monto calculado: ${notional.toFixed(2)} USDT. Mínimo: ${minNotionalValue} USDT.`
    );
  }

  if (quantity <= 0) {
    throw new Error("La cantidad calculada es 0. Aumenta el porcentaje o usa un par con menor precio.");
  }

  return { quantity, price, quoteAmount, availableUSDT, symbolInfo };
}

async function placeLimitEntryOrder(signal) {
  const { quantity, price, quoteAmount, availableUSDT } = await calculateOrderQuantity(
    signal.symbol,
    signal.entryPrice,
    signal.capitalPercent
  );

  const orderPayload = {
    symbol: signal.symbol,
    side: signal.side,
    type: "LIMIT",
    quantity: String(quantity),
    price: String(price),
    timeInForce: "GTC",
    recvWindow: 60000
  };

  if (app.testMode) {
    await client.orderTest(orderPayload);
    return {
      testMode: true,
      message: "Orden validada en TEST_MODE. No fue enviada al mercado.",
      payload: orderPayload,
      quoteAmount,
      availableUSDT
    };
  }

  const order = await client.order(orderPayload);
  return { testMode: false, order, payload: orderPayload, quoteAmount, availableUSDT };
}

async function getOrderStatus(symbol, orderId) {
  return client.getOrder({ symbol, orderId, recvWindow: 60000 });
}

async function getOpenOrders(symbol = null) {
  const payload = { recvWindow: 60000 };
  if (symbol) payload.symbol = symbol.toUpperCase();
  return client.openOrders(payload);
}

async function cancelOpenOrders(symbol) {
  if (!symbol) throw new Error("Debes indicar un símbolo. Ejemplo: /cancel BTCUSDT");
  return client.cancelOpenOrders({ symbol: symbol.toUpperCase(), recvWindow: 60000 });
}

async function placeOcoForLongPosition({ symbol, quantity, takeProfit, stopLoss }) {
  const symbolInfo = await getSymbolInfo(symbol);
  const priceFilter = getFilter(symbolInfo, "PRICE_FILTER");
  const lotSize = getFilter(symbolInfo, "LOT_SIZE");

  if (!priceFilter || !lotSize) {
    throw new Error(`No se pudieron obtener filtros para ${symbol}.`);
  }

  const qty = roundToStep(quantity, lotSize.stepSize);
  const currentPriceRaw = await getCurrentPrice(symbol);

  const currentPrice = roundPriceToTick(currentPriceRaw, priceFilter.tickSize);
  const tpPrice = roundPriceToTick(takeProfit, priceFilter.tickSize);
  const slStopPrice = roundPriceToTick(stopLoss, priceFilter.tickSize);
  const slLimitPrice = roundPriceToTick(stopLoss * 0.995, priceFilter.tickSize);

  if (qty <= 0) throw new Error("La cantidad para la OCO es inválida.");

  if (!(tpPrice > currentPrice)) {
    throw new Error([
      "Relación inválida para OCO LONG.",
      "Binance requiere que el Take Profit esté por encima del precio actual.",
      "",
      `TP enviado: ${tpPrice}`,
      `Precio actual: ${currentPrice}`,
      `SL enviado: ${slStopPrice}`,
      `SL Limit: ${slLimitPrice}`,
      "",
      "Solución: sube el TP o calcula el TP usando el precio actual de mercado."
    ].join("\n"));
  }

  if (!(currentPrice > slStopPrice)) {
    throw new Error([
      "Relación inválida para OCO LONG.",
      "Binance requiere que el Stop Loss esté por debajo del precio actual.",
      "",
      `TP enviado: ${tpPrice}`,
      `Precio actual: ${currentPrice}`,
      `SL enviado: ${slStopPrice}`,
      `SL Limit: ${slLimitPrice}`,
      "",
      "Solución: baja el SL o calcula el SL usando el precio actual de mercado."
    ].join("\n"));
  }

  if (!(slStopPrice > slLimitPrice)) {
    throw new Error([
      "Relación inválida para OCO LONG.",
      "Binance requiere que el Stop Limit esté por debajo del Stop Loss.",
      "",
      `TP enviado: ${tpPrice}`,
      `Precio actual: ${currentPrice}`,
      `SL enviado: ${slStopPrice}`,
      `SL Limit: ${slLimitPrice}`
    ].join("\n"));
  }

  const ocoPayload = {
    symbol,
    side: "SELL",
    quantity: String(qty),
    price: String(tpPrice),
    stopPrice: String(slStopPrice),
    stopLimitPrice: String(slLimitPrice),
    stopLimitTimeInForce: "GTC",
    recvWindow: 60000
  };

  if (app.testMode) {
    return {
      testMode: true,
      message: "OCO simulada en TEST_MODE. No fue enviada al mercado.",
      payload: ocoPayload,
      currentPrice
    };
  }

  const oco = await client.orderOco(ocoPayload);
  return { testMode: false, oco, payload: ocoPayload, currentPrice };
}

async function executeSignal(signal) {
  const entryResult = await placeLimitEntryOrder(signal);
  return {
    entryResult,
    needsOcoAfterFill: signal.type === "ADVANCED_OCO",
    signal
  };
}

module.exports = {
  getAccountBalance,
  getEstimatedAccountValueUSDT,
  getAvailableUSDT,
  getSymbolInfo,
  getCurrentPrice,
  placeLimitEntryOrder,
  placeOcoForLongPosition,
  executeSignal,
  getOrderStatus,
  getOpenOrders,
  cancelOpenOrders
};
