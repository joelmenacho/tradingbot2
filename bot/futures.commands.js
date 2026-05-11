/**
 * bot/futures.commands.js
 * Comandos Telegram para Binance Futures Demo + Guardian.
 * Este archivo NO intercepta señales manuales para evitar respuestas duplicadas.
 * Las señales LONG/SHORT siguen siendo validadas por bot/telegram.js + session.manager.js.
 */

const BinanceFuturesService = require("../services/binance.futures.service");
const FuturesGuardian = require("../monitor/futures.guardian");

function isAdmin(msg) {
  const allowed = String(process.env.TELEGRAM_ADMIN_CHAT_ID || "");
  return !allowed || String(msg.chat.id) === allowed;
}

function fmt(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : "0.00";
}

function getDefaultSymbol(input) {
  return String(input || process.env.FUTURES_SYMBOLS || "BTCUSDT")
    .toUpperCase()
    .split(",")[0]
    .trim();
}

function registerFuturesCommands(bot) {
  if (bot.__futuresCommandsRegistered) return bot.__futuresContext;

  const futures = new BinanceFuturesService();
  const guardian = new FuturesGuardian({
    futuresService: futures,
    bot,
    adminChatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
  });

  bot.__futuresGuardian = guardian;
  bot.__futuresService = futures;

  bot.onText(/^\/guardian(?:\s+(.+))?$/i, async (msg, match) => {
    if (!isAdmin(msg)) return;

    const action = String(match?.[1] || "status").trim().toLowerCase();

    try {
      if (action === "start") {
        guardian.start();
        return bot.sendMessage(msg.chat.id, "🛡️ Guardian Futures ACTIVADO.");
      }

      if (action === "stop") {
        guardian.stop();
        return bot.sendMessage(msg.chat.id, "🛑 Guardian Futures DETENIDO.");
      }

      if (action === "check") {
        await guardian.tick();
        return bot.sendMessage(msg.chat.id, guardian.statusText());
      }

      return bot.sendMessage(msg.chat.id, guardian.statusText());
    } catch (error) {
      return bot.sendMessage(msg.chat.id, `❌ Error Guardian:\n${error.message}`);
    }
  });

  bot.onText(/^\/futures(?:\s+(.+))?$/i, async (msg, match) => {
    if (!isAdmin(msg)) return;

    const args = String(match?.[1] || "help").trim().split(/\s+/).filter(Boolean);
    const action = String(args[0] || "help").toLowerCase();
    const symbol = getDefaultSymbol(args[1]);

    try {
      await futures.syncTime();

      if (action === "balance") {
        const b = await futures.usdtBalance();
        return bot.sendMessage(
          msg.chat.id,
          [
            "💰 Futures Balance",
            `USDT total: ${fmt(b.balance)}`,
            `USDT disponible: ${fmt(b.availableBalance)}`,
            `Wallet/Cross: ${fmt(b.crossWalletBalance)}`,
            `Base URL: ${futures.baseUrl}`,
          ].join("\n")
        );
      }

      if (action === "positions") {
        const positions = await futures.openPositions(symbol);
        if (!positions.length) return bot.sendMessage(msg.chat.id, `✅ Sin posiciones abiertas en ${symbol}.`);

        const text = positions.map((p) => [
          `${p.symbol} ${p.side}`,
          `Cantidad: ${p.positionAmt}`,
          `Entrada: ${fmt(p.entryPrice)}`,
          `Mark: ${fmt(p.markPrice)}`,
          `PNL: ${fmt(p.unrealizedProfit)} USDT`,
          `Liq: ${fmt(p.liquidationPrice)}`,
          `Leverage: ${p.leverage}x`,
        ].join("\n")).join("\n\n");

        return bot.sendMessage(msg.chat.id, `📌 Posiciones Futures\n\n${text}`);
      }

      if (action === "orders") {
        const orders = await futures.openOrders(symbol);
        if (!orders.length) return bot.sendMessage(msg.chat.id, `✅ Sin órdenes abiertas en ${symbol}.`);

        const text = orders.map((o) => [
          `${o.symbol} ${o.side} ${o.type}`,
          `Qty: ${o.origQty}`,
          `Price: ${o.price}`,
          `Stop: ${o.stopPrice}`,
          `ReduceOnly: ${o.reduceOnly}`,
          `Status: ${o.status}`,
        ].join("\n")).join("\n\n");

        return bot.sendMessage(msg.chat.id, `📋 Órdenes abiertas Futures\n\n${text}`);
      }

      if (action === "cancel") {
        if (String(process.env.GUARDIAN_DRY_RUN || "true").toLowerCase() === "true") {
          return bot.sendMessage(
            msg.chat.id,
            "⚠️ GUARDIAN_DRY_RUN=true. No cancelo órdenes reales. Cambia a false cuando ya confirmes que el balance coincide."
          );
        }
        const res = await futures.cancelAllOpenOrders(symbol);
        return bot.sendMessage(msg.chat.id, `🧹 Órdenes canceladas en ${symbol}\n${JSON.stringify(res, null, 2)}`);
      }

      if (action === "close") {
        if (String(process.env.GUARDIAN_DRY_RUN || "true").toLowerCase() === "true") {
          return bot.sendMessage(
            msg.chat.id,
            "⚠️ GUARDIAN_DRY_RUN=true. No cierro posiciones. Cambia a false cuando ya confirmes que el balance coincide."
          );
        }
        const res = await futures.closeSymbolMarket(symbol);
        return bot.sendMessage(msg.chat.id, `🛑 Cierre MARKET enviado para ${symbol}\n${JSON.stringify(res, null, 2)}`);
      }

      return bot.sendMessage(
        msg.chat.id,
        [
          "Comandos Futures:",
          "/futures balance",
          "/futures positions BTCUSDT",
          "/futures orders BTCUSDT",
          "/futures cancel BTCUSDT",
          "/futures close BTCUSDT",
          "/guardian start",
          "/guardian status",
          "/guardian check",
          "/guardian stop",
        ].join("\n")
      );
    } catch (error) {
      return bot.sendMessage(msg.chat.id, `❌ Error Futures:\n${error.message}`);
    }
  });

  if (String(process.env.AUTO_MONITOR_FUTURES || "false").toLowerCase() === "true") {
    guardian.start();
    console.log("Guardian Futures auto-start activado.");
  }

  bot.__futuresCommandsRegistered = true;
  bot.__futuresContext = { futures, guardian };
  return bot.__futuresContext;
}

module.exports = registerFuturesCommands;
