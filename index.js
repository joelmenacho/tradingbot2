const { setupTelegramBot } = require("./bot/telegram");
const { startServer } = require("./server");
const { app, binance, server } = require("./config/env");

process.on("uncaughtException", (error) => {
  console.error("UNCAUGHT_EXCEPTION:", error);
});

process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED_REJECTION:", reason);
});

console.log("=================================");
console.log(" Binance Telegram Trading Bot");
console.log(` Modo TEST_MODE: ${app.testMode}`);
console.log(` Binance Testnet: ${binance.testnet}`);
console.log(` Webhook Port: ${server.port}`);
console.log("=================================");

setupTelegramBot();
startServer();
