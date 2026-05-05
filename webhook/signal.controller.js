const { executeSignal } = require("../services/binance.service");
const { notifyAdmin } = require("../bot/telegram");
const { formatError, formatMoney } = require("../utils/format");
const sessionManager = require("../session/session.manager");

function normalizeAction(action) {
  const value = String(action || "").toLowerCase();
  if (value === "buy" || value === "long") return "BUY";
  if (value === "sell" || value === "short") return "SELL";
  throw new Error("action debe ser buy o sell.");
}

function validateWebhookPayload(body) {
  if (!body || typeof body !== "object") throw new Error("El body debe ser un JSON válido.");

  const side = normalizeAction(body.action);
  const symbol = String(body.symbol || "").toUpperCase().trim();
  const price = Number(body.price);
  const capitalPercent = Number(body.risk_percentage);

  if (!symbol) throw new Error("symbol es obligatorio.");
  if (!symbol.endsWith("USDT")) throw new Error("Por seguridad, solo se permiten pares contra USDT.");
  if (!Number.isFinite(price) || price <= 0) throw new Error("price debe ser un número mayor a 0.");
  if (!Number.isFinite(capitalPercent) || capitalPercent <= 0) {
    throw new Error("risk_percentage debe ser un número mayor a 0.");
  }

  if (side === "SELL") {
    throw new Error("SELL/SHORT no está habilitado para señales automáticas Spot en esta base. Habilítalo manualmente cuando definas la lógica de salida.");
  }

  return {
    type: "SIMPLE_LIMIT",
    side,
    symbol,
    entryPrice: price,
    capitalPercent,
    stopLoss: body.stop_loss ? Number(body.stop_loss) : null,
    takeProfit: body.take_profit ? Number(body.take_profit) : null,
    source: body.source || "webhook"
  };
}

async function handleWebhookSignal(req, res) {
  try {
    const signal = validateWebhookPayload(req.body);
    const permission = await sessionManager.canOpenTrade(signal);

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
      `Exposición estimada: ${formatMoney(permission.risk.estimatedExposure, 2)} USDT`,
      `Máximo permitido: ${formatMoney(permission.risk.maxActiveRisk, 2)} USDT`,
      "",
      "Procesando orden en Binance..."
    ].join("\n"));

    const result = await executeSignal(signal);
    await sessionManager.registerTrade(signal, result, signal.source || "webhook");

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
