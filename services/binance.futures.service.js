/**
 * services/binance.futures.service.js
 * Cliente Binance USD-M Futures para modo GUARDIÁN.
 *
 * No abre entradas de trading por sí solo. Se usa para:
 * - Leer balance Futures.
 * - Leer posiciones Futures.
 * - Leer/cancelar órdenes abiertas.
 * - Cerrar posiciones con orden MARKET reduceOnly cuando una regla de riesgo se rompe.
 *
 * Compatible con CommonJS.
 */

const crypto = require("crypto");

function toQuery(params = {}) {
  return Object.entries(params)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join("&");
}

function absNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.abs(n) : fallback;
}

function number(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

class BinanceFuturesService {
  constructor(options = {}) {
    this.apiKey = options.apiKey || process.env.BINANCE_FUTURES_API_KEY || process.env.BINANCE_API_KEY || "";
    this.apiSecret = options.apiSecret || process.env.BINANCE_FUTURES_API_SECRET || process.env.BINANCE_API_SECRET || "";

    const testnet =
      options.testnet !== undefined
        ? Boolean(options.testnet)
        : String(process.env.BINANCE_FUTURES_TESTNET || "true").toLowerCase() === "true";

    let envBaseUrl = process.env.BINANCE_FUTURES_BASE_URL || process.env.FUTURES_BASE_URL || "";

    // OJO: https://demo.binance.com/en/futures/BTCUSDT es una web visual, no endpoint API.
    // Si alguien lo puso por error en .env, lo corregimos para Futures Demo API.
    if (envBaseUrl.includes("demo.binance.com/en/futures")) {
      envBaseUrl = "https://demo-fapi.binance.com";
    }

    this.baseUrl = (options.baseUrl || envBaseUrl || (testnet ? "https://demo-fapi.binance.com" : "https://fapi.binance.com")).replace(/\/+$/, "");

    this.recvWindow = Number(process.env.BINANCE_FUTURES_RECV_WINDOW || 60000);
    this.timeoutMs = Number(process.env.BINANCE_FUTURES_TIMEOUT_MS || 15000);
    this.timeOffsetMs = 0;
  }

  assertKeys() {
    if (!this.apiKey || !this.apiSecret) {
      throw new Error(
        "Faltan BINANCE_FUTURES_API_KEY / BINANCE_FUTURES_API_SECRET en .env. También acepto BINANCE_API_KEY / BINANCE_API_SECRET como fallback."
      );
    }
  }

  sign(queryString) {
    return crypto
      .createHmac("sha256", this.apiSecret)
      .update(queryString)
      .digest("hex");
  }

  async publicRequest(method, path, params = {}) {
    const qs = toQuery(params);
    const url = `${this.baseUrl}${path}${qs ? `?${qs}` : ""}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url, {
        method,
        signal: controller.signal,
      });

      const text = await response.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      if (!response.ok) {
        throw new Error(`Binance Futures HTTP ${response.status}: ${JSON.stringify(data)}`);
      }

      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async signedRequest(method, path, params = {}) {
    this.assertKeys();

    const signedParams = {
      ...params,
      recvWindow: params.recvWindow || this.recvWindow,
      timestamp: Date.now() + this.timeOffsetMs,
    };

    const queryString = toQuery(signedParams);
    const signature = this.sign(queryString);
    const finalQuery = `${queryString}&signature=${signature}`;
    const url = `${this.baseUrl}${path}?${finalQuery}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(url, {
        method,
        headers: {
          "X-MBX-APIKEY": this.apiKey,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        signal: controller.signal,
      });

      const text = await response.text();
      let data;
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }

      if (!response.ok || data.code) {
        const msg = data && data.msg ? data.msg : JSON.stringify(data);
        throw new Error(`Binance Futures error ${data.code || response.status}: ${msg}`);
      }

      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async syncTime() {
    const data = await this.publicRequest("GET", "/fapi/v1/time");
    if (data && data.serverTime) {
      this.timeOffsetMs = Number(data.serverTime) - Date.now();
    }
    return this.timeOffsetMs;
  }

  async account() {
    return this.signedRequest("GET", "/fapi/v2/account");
  }

  async balance() {
    return this.signedRequest("GET", "/fapi/v2/balance");
  }

  async usdtBalance() {
    const balances = await this.balance();
    const usdt = balances.find((b) => b.asset === "USDT");
    return {
      asset: "USDT",
      balance: number(usdt?.balance),
      availableBalance: number(usdt?.availableBalance),
      crossWalletBalance: number(usdt?.crossWalletBalance),
      raw: usdt || null,
    };
  }

  async positionRisk(symbol) {
    const params = symbol ? { symbol } : {};
    const rows = await this.signedRequest("GET", "/fapi/v2/positionRisk", params);
    return Array.isArray(rows) ? rows.map(this.normalizePosition) : [];
  }

  normalizePosition(row) {
    const amt = number(row.positionAmt);
    const side = amt > 0 ? "LONG" : amt < 0 ? "SHORT" : "FLAT";

    return {
      symbol: row.symbol,
      positionAmt: amt,
      side,
      entryPrice: number(row.entryPrice),
      markPrice: number(row.markPrice),
      unrealizedProfit: number(row.unRealizedProfit),
      liquidationPrice: number(row.liquidationPrice),
      leverage: number(row.leverage),
      marginType: row.marginType,
      isolatedMargin: number(row.isolatedMargin),
      notional: number(row.notional),
      updateTime: row.updateTime,
      raw: row,
    };
  }

  async openPositions(symbol) {
    const positions = await this.positionRisk(symbol);
    return positions.filter((p) => Math.abs(p.positionAmt) > 0);
  }

  async openOrders(symbol) {
    const params = symbol ? { symbol } : {};
    return this.signedRequest("GET", "/fapi/v1/openOrders", params);
  }

  async cancelAllOpenOrders(symbol) {
    if (!symbol) throw new Error("cancelAllOpenOrders requiere symbol");
    return this.signedRequest("DELETE", "/fapi/v1/allOpenOrders", { symbol });
  }

  async newOrder(params) {
    if (!params.symbol || !params.side || !params.type) {
      throw new Error("newOrder requiere symbol, side y type");
    }
    return this.signedRequest("POST", "/fapi/v1/order", params);
  }

  async closePositionMarket(position) {
    const qty = absNumber(position.positionAmt);
    if (!qty) return { skipped: true, reason: "positionAmt=0" };

    const side = position.positionAmt > 0 ? "SELL" : "BUY";

    const params = {
      symbol: position.symbol,
      side,
      type: "MARKET",
      quantity: this.formatQty(qty),
      reduceOnly: "true",
      newOrderRespType: "RESULT",
    };

    return this.newOrder(params);
  }

  async closeSymbolMarket(symbol) {
    const positions = await this.openPositions(symbol);
    const results = [];

    for (const position of positions) {
      results.push({
        symbol: position.symbol,
        side: position.side,
        result: await this.closePositionMarket(position),
      });
    }

    return results;
  }

  async closeAllPositions(symbols = []) {
    let positions = [];
    if (symbols.length) {
      for (const symbol of symbols) {
        const symbolPositions = await this.openPositions(symbol);
        positions.push(...symbolPositions);
      }
    } else {
      positions = await this.openPositions();
    }

    const results = [];
    for (const position of positions) {
      results.push({
        symbol: position.symbol,
        side: position.side,
        result: await this.closePositionMarket(position),
      });
    }

    return results;
  }

  formatQty(qty) {
    // BTCUSDT permite normalmente 3 decimales, pero no forzamos demasiado.
    // Quitamos ceros finales para evitar errores de formato.
    return Number(qty).toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
  }
}

module.exports = BinanceFuturesService;
