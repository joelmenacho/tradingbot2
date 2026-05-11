const { executeSignal } = require("../services/binance.service");
const { notifyAdmin } = require("../bot/telegram");
const { formatError, formatMoney } = require("../utils/format");
const { app } = require("../config/env");
const sessionManager = require("../session/session.manager");

function normalizeAction(action) {
  const value = String(action || "").toLowerCase();
  if (value === "buy" || value === "long") return "BUY";
  if (value === "sell" || value === "short") return "SELL";
  throw new Error("action debe ser buy/long o sell/short.");
}

function normalizeDirection(side) {
  return side === "SELL" ? "SHORT" : "LONG";
}

function validateWebhookPayload(body) {
  if (!body || typeof body !== "object") throw new Error("El body debe ser un JSON válido.");

  const side = normalizeAction(body.action);
  const symbol = String(body.symbol || "").toUpperCase().trim();
  const price = Number(body.price || body.entry || body.entryPrice);
  const capitalPercent = Number(body.risk_percentage || body.capitalPercent || body.percent);
  const stopLoss = body.stop_loss || body.stopLoss || body.sl ? Number(body.stop_loss || body.stopLoss || body.sl) : null;
  const takeProfit = body.take_profit || body.takeProfit || body.tp ? Number(body.take_profit || body.takeProfit || body.tp) : null;

  if (!symbol) throw new Error("symbol es obligatorio.");
  if (!symbol.endsWith("USDT")) throw new Error("Por seguridad, solo se permiten pares contra USDT.");
  if (!Number.isFinite(price) || price <= 0) throw new Error("price/entry debe ser un número mayor a 0.");
  if (!Number.isFinite(capitalPercent) || capitalPercent <= 0) {
    throw new Error("risk_percentage/capitalPercent debe ser un número mayor a 0.");
  }

  if (stopLoss && side === "BUY" && stopLoss >= price) {
    throw new Error("Para LONG, el stop_loss debe estar debajo de la entrada.");
  }

  if (takeProfit && side === "BUY" && takeProfit <= price) {
    throw new Error("Para LONG, el take_profit debe estar encima de la entrada.");
  }

  if (stopLoss && side === "SELL" && stopLoss <= price) {
    throw new Error("Para SHORT, el stop_loss debe estar encima de la entrada.");
  }

  if (takeProfit && side === "SELL" && takeProfit >= price) {
    throw new Error("Para SHORT, el take_profit debe estar debajo de la entrada.");
  }

  return {
    type: stopLoss && takeProfit ? "ADVANCED_TP_SL_MANUAL" : "SIMPLE_LIMIT",
    side,
    direction: normalizeDirection(side),
    symbol,
    entryPrice: price,
    capitalPercent,
    stopLoss,
    takeProfit,
    source: body.source || "webhook"
  };
}

function isManualGuardianMode() {
  return app.manualGuardian || !app.autoExecuteOrders;
}

async function handleWebhookSignal(req, res) {
  try {
    const signal = validateWebhookPayload(req.body);
    const permission = await sessionManager.canOpenTrade(signal);

    if (isManualGuardianMode()) {
      const trade = await sessionManager.registerManualTrade(
        signal,
        "webhook_manual_guardian",
        permission.risk,
        { note: "Validada vía webhook. Entrada pendiente de ejecución manual." }
      );

      await notifyAdmin([
        "✅ Señal Webhook validada para ENTRADA MANUAL",
        "",
        `Trade ID: ${trade.id}`,
        `Fuente: ${signal.source}`,
        `Dirección: ${signal.direction}`,
        `Operación: ${signal.side}`,
        `Par: ${signal.symbol}`,
        `Entrada: ${signal.entryPrice}`,
        `Capital: ${signal.capitalPercent}%`,
        signal.stopLoss ? `SL: ${signal.stopLoss}` : null,
        signal.takeProfit ? `TP: ${signal.takeProfit}` : null,
        "",
        "🛡️ Validación de sesión aprobada:",
        `Capital base: ${formatMoney(permission.session.baseCapital, 2)} USDT`,
        `Modo riesgo: ${permission.risk.mode}`,
        `Exposición estimada: ${formatMoney(permission.risk.estimatedExposure, 2)} USDT`,
        permission.risk.estimatedQuantity ? `Cantidad sugerida: ${permission.risk.estimatedQuantity.toFixed(8)}` : null,
        `Riesgo operación: ${formatMoney(permission.risk.tradeRisk || permission.risk.estimatedExposure, 2)} USDT`,
        `Riesgo activo total: ${formatMoney(permission.risk.activeRiskAfter || permission.risk.estimatedExposure, 2)} / ${formatMoney(permission.risk.maxActiveRisk, 2)} USDT`,
        "",
        "El bot NO abrió ninguna orden. Ejecuta manualmente en Binance."
      ].filter(Boolean).join("\n"));

      return res.status(200).json({
        ok: true,
        mode: "MANUAL_GUARDIAN",
        message: "Señal validada y registrada como riesgo activo manual. No se envió orden a Binance.",
        trade,
        risk: permission.risk
      });
    }

    await notifyAdmin([
      "📡 Señal recibida vía Webhook",
      "",
      `Fuente: ${signal.source}`,
      `Operación: ${signal.side}`,
      `Par: ${signal.symbol}`,
      `Entrada: ${signal.entryPrice}`,
      `Riesgo: ${signal.capitalPercent}%`,
      "",
      "🛡️ Validación de sesión aprobada:",
      `Capital base: ${formatMoney(permission.session.baseCapital, 2)} USDT`,
      `Modo riesgo: ${permission.risk.mode}`,
      `Exposición estimada: ${formatMoney(permission.risk.estimatedExposure, 2)} USDT`,
      permission.risk.estimatedQuantity ? `Cantidad estimada: ${permission.risk.estimatedQuantity.toFixed(8)}` : null,
      `Riesgo operación: ${formatMoney(permission.risk.tradeRisk || permission.risk.estimatedExposure, 2)} USDT`,
      `Riesgo activo total: ${formatMoney(permission.risk.activeRiskAfter || permission.risk.estimatedExposure, 2)} / ${formatMoney(permission.risk.maxActiveRisk, 2)} USDT`,
      "",
      "Procesando orden en Binance..."
    ].filter(Boolean).join("\n"));

    const result = await executeSignal(signal);
    await sessionManager.registerTrade(signal, result, signal.source || "webhook", permission.risk);

    const entry = result.entryResult;

    await notifyAdmin([
      "✅ Orden procesada desde Webhook",
      "",
      `Par: ${signal.symbol}`,
      `Side: ${signal.side}`,
      `Precio: ${entry.payload.price}`,
      `Cantidad: ${entry.payload.quantity}`,
      `Capital aprox: ${formatMoney(entry.quoteAmount, 2)} USDT`,
      `USDT disponible antes: ${formatMoney(entry.availableUSDT, 2)}`,
      "",
      entry.testMode
        ? "🧪 TEST_MODE activo: orden validada, no enviada al mercado."
        : "🚀 Orden enviada a Binance.",
      "",
      "Payload:",
      JSON.stringify(entry.payload, null, 2)
    ].join("\n"));

    return res.status(200).json({
      ok: true,
      message: "Señal procesada correctamente.",
      testMode: entry.testMode,
      session: {
        id: permission.session.id,
        baseCapital: permission.session.baseCapital,
        estimatedExposure: permission.risk.estimatedExposure,
        maxActiveRisk: permission.risk.maxActiveRisk
      },
      order: {
        symbol: signal.symbol,
        side: signal.side,
        price: entry.payload.price,
        quantity: entry.payload.quantity,
        capitalUsed: entry.quoteAmount
      }
    });
  } catch (error) {
    console.error("Webhook signal error:", error);

    try {
      await notifyAdmin([
        "❌ Error procesando señal Webhook",
        "",
        `Detalle: ${formatError(error)}`,
        "",
        "Body recibido:",
        JSON.stringify(req.body, null, 2)
      ].join("\n"));
    } catch (telegramError) {
      console.error("No se pudo notificar a Telegram:", telegramError);
    }

    return res.status(400).json({ ok: false, error: formatError(error) });
  }
}

module.exports = {
  handleWebhookSignal
};
