require("dotenv").config();

const requiredEnv = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_ADMIN_CHAT_ID",
  "BINANCE_API_KEY",
  "BINANCE_API_SECRET",
  "WEBHOOK_API_KEY"
];

for (const key of requiredEnv) {
  if (!process.env[key]) {
    throw new Error(`Falta variable de entorno obligatoria: ${key}`);
  }
}

function parseAllowedIps(value) {
  if (!value) return [];
  return value.split(",").map((ip) => ip.trim()).filter(Boolean);
}

module.exports = {
  telegram: {
    token: process.env.TELEGRAM_BOT_TOKEN,
    adminChatId: String(process.env.TELEGRAM_ADMIN_CHAT_ID)
  },

  binance: {
    apiKey: process.env.BINANCE_API_KEY,
    apiSecret: process.env.BINANCE_API_SECRET,
    testnet: process.env.BINANCE_TESTNET === "true"
  },

  app: {
    testMode: process.env.TEST_MODE === "true",
    defaultQuoteAsset: process.env.DEFAULT_QUOTE_ASSET || "USDT",
    maxCapitalPercentPerTrade: Number(process.env.MAX_CAPITAL_PERCENT_PER_TRADE || 10),
    orderCheckIntervalMs: Number(process.env.ORDER_CHECK_INTERVAL_MS || 7000)
  },

  server: {
    port: Number(process.env.PORT || 3000),
    webhookApiKey: process.env.WEBHOOK_API_KEY,
    allowedIps: parseAllowedIps(process.env.WEBHOOK_ALLOWED_IPS)
  }
};
