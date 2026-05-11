/**
 * config/env.futures.patch.js
 * Si tu config/env.js actual exporta un objeto, agrega estas claves.
 * No es necesario reemplazar todo tu env.js si ya funciona.
 */

const futuresEnv = {
  BOT_MODE: process.env.BOT_MODE || "FUTURES_GUARDIAN",

  AUTO_EXECUTE_ENTRIES: String(process.env.AUTO_EXECUTE_ENTRIES || "false").toLowerCase() === "true",
  AUTO_MONITOR_FUTURES: String(process.env.AUTO_MONITOR_FUTURES || "true").toLowerCase() === "true",
  GUARDIAN_DRY_RUN: String(process.env.GUARDIAN_DRY_RUN || "true").toLowerCase() === "true",
  AUTO_CLOSE_ON_RULE_BREACH: String(process.env.AUTO_CLOSE_ON_RULE_BREACH || "false").toLowerCase() === "true",
  AUTO_CANCEL_ORDERS_ON_RULE_BREACH: String(process.env.AUTO_CANCEL_ORDERS_ON_RULE_BREACH || "false").toLowerCase() === "true",
  REQUIRE_TP_SL: String(process.env.REQUIRE_TP_SL || "true").toLowerCase() === "true",

  BINANCE_FUTURES_API_KEY: process.env.BINANCE_FUTURES_API_KEY || "",
  BINANCE_FUTURES_API_SECRET: process.env.BINANCE_FUTURES_API_SECRET || "",
  BINANCE_FUTURES_TESTNET: String(process.env.BINANCE_FUTURES_TESTNET || "true").toLowerCase() === "true",
  BINANCE_FUTURES_BASE_URL: process.env.BINANCE_FUTURES_BASE_URL || "https://testnet.binancefuture.com",
  BINANCE_FUTURES_RECV_WINDOW: Number(process.env.BINANCE_FUTURES_RECV_WINDOW || 60000),

  FUTURES_SYMBOLS: process.env.FUTURES_SYMBOLS || "BTCUSDT",
  RISK_CHECK_INTERVAL_SECONDS: Number(process.env.RISK_CHECK_INTERVAL_SECONDS || 5),
  MAX_ACTIVE_RISK_PERCENT: Number(process.env.MAX_ACTIVE_RISK_PERCENT || 10),
};

module.exports = futuresEnv;
