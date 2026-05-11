/**
 * monitor/futures.guardian.js
 * Guardián automático para Binance USD-M Futures.
 *
 * Objetivo:
 * - Ver posiciones reales de Futures.
 * - Calcular PNL no realizado.
 * - Revisar órdenes TP/SL.
 * - Alertar/cancelar/cerrar si se rompen reglas de sesión.
 */

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value).toLowerCase() === "true";
}

function n(value, fallback = 0) {
  const x = Number(value);
  return Number.isFinite(x) ? x : fallback;
}

function fmt(value, digits = 2) {
  return n(value).toFixed(digits);
}

class FuturesGuardian {
  constructor({ futuresService, bot = null, adminChatId = null } = {}) {
    if (!futuresService) throw new Error("FuturesGuardian requiere futuresService");

    this.futures = futuresService;
    this.bot = bot;
    this.adminChatId = adminChatId || process.env.TELEGRAM_ADMIN_CHAT_ID;

    this.intervalMs = n(process.env.RISK_CHECK_INTERVAL_SECONDS, 5) * 1000;
    this.symbols = String(process.env.FUTURES_SYMBOLS || "BTCUSDT")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    this.baseCapital = n(process.env.SESSION_DEFAULT_BASE_CAPITAL, 1000);
    this.maxLossPercent = n(process.env.SESSION_MAX_LOSS_PERCENT, 10);
    this.protectionTriggerPercent = n(process.env.SESSION_PROFIT_PROTECTION_TRIGGER_PERCENT, 20);
    this.trailingProfitPercent = n(process.env.SESSION_TRAILING_PROFIT_PERCENT, 50);
    this.maxActiveRiskPercent = n(process.env.MAX_ACTIVE_RISK_PERCENT, this.maxLossPercent);

    this.guardianDryRun = toBool(process.env.GUARDIAN_DRY_RUN, true);
    this.autoClose = toBool(process.env.AUTO_CLOSE_ON_RULE_BREACH, false);
    this.autoCancelOrders = toBool(process.env.AUTO_CANCEL_ORDERS_ON_RULE_BREACH, false);
    this.requireTpSl = toBool(process.env.REQUIRE_TP_SL, true);

    this.timer = null;
    this.running = false;
    this.lastAlertKey = "";
    this.protectionMode = false;
    this.maxSessionProfit = 0;
    this.lastSnapshot = null;
  }

  start() {
    if (this.running) return false;
    this.running = true;

    this.tick().catch((err) => this.notify(`⚠️ Error inicial Guardian: ${err.message}`));
    this.timer = setInterval(() => {
      this.tick().catch((err) => this.notify(`⚠️ Error Guardian: ${err.message}`));
    }, this.intervalMs);

    return true;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.running = false;
    return true;
  }

  async tick() {
    await this.futures.syncTime();

    const positions = [];
    const allOrders = [];

    for (const symbol of this.symbols) {
      const symbolPositions = await this.futures.openPositions(symbol);
      const symbolOrders = await this.futures.openOrders(symbol);
      positions.push(...symbolPositions);
      allOrders.push(...symbolOrders);
    }

    const unrealizedPnl = positions.reduce((sum, p) => sum + n(p.unrealizedProfit), 0);
    const activeRiskResult = this.estimateActiveRisk(positions, allOrders);

    const maxLoss = this.baseCapital * (this.maxLossPercent / 100);
    const protectionTrigger = this.baseCapital * (this.protectionTriggerPercent / 100);
    const maxActiveRisk = this.baseCapital * (this.maxActiveRiskPercent / 100);

    if (unrealizedPnl > this.maxSessionProfit) {
      this.maxSessionProfit = unrealizedPnl;
    }

    if (!this.protectionMode && unrealizedPnl >= protectionTrigger) {
      this.protectionMode = true;
      await this.notify(
        `🛡️ MODO PROTECCIÓN ACTIVADO\n` +
          `PNL sesión: ${fmt(unrealizedPnl)} USDT\n` +
          `Ganancia máxima: ${fmt(this.maxSessionProfit)} USDT\n` +
          `Trigger: +${fmt(protectionTrigger)} USDT`
      );
    }

    const trailingFloor = this.maxSessionProfit * (1 - this.trailingProfitPercent / 100);
    const violations = [];

    if (unrealizedPnl <= -maxLoss) {
      violations.push(`Pérdida máxima alcanzada: ${fmt(unrealizedPnl)} <= -${fmt(maxLoss)} USDT`);
    }

    if (this.protectionMode && unrealizedPnl <= trailingFloor) {
      violations.push(
        `Trailing de protección activado: PNL ${fmt(unrealizedPnl)} <= piso ${fmt(trailingFloor)} USDT`
      );
    }

    if (activeRiskResult.activeRisk > maxActiveRisk) {
      violations.push(
        `Riesgo activo excedido: ${fmt(activeRiskResult.activeRisk)} > ${fmt(maxActiveRisk)} USDT`
      );
    }

    if (this.requireTpSl && activeRiskResult.missingStops.length > 0) {
      violations.push(
        `Posición sin Stop Loss detectada: ${activeRiskResult.missingStops.join(", ")}`
      );
    }

    this.lastSnapshot = {
      at: new Date().toISOString(),
      running: this.running,
      dryRun: this.guardianDryRun,
      positions,
      orders: allOrders,
      unrealizedPnl,
      activeRisk: activeRiskResult.activeRisk,
      maxActiveRisk,
      missingStops: activeRiskResult.missingStops,
      protectionMode: this.protectionMode,
      maxSessionProfit: this.maxSessionProfit,
      violations,
    };

    if (violations.length) {
      await this.handleViolations(violations, positions);
    }

    return this.lastSnapshot;
  }

  estimateActiveRisk(positions, orders) {
    let activeRisk = 0;
    const missingStops = [];

    for (const p of positions) {
      const qty = Math.abs(n(p.positionAmt));
      if (!qty) continue;

      const stopOrder = orders.find((o) => {
        if (o.symbol !== p.symbol) return false;

        const type = String(o.type || "").toUpperCase();
        const isStop = type.includes("STOP");
        if (!isStop) return false;

        const stopPrice = n(o.stopPrice);
        if (!stopPrice) return false;

        // LONG cierra con SELL stop debajo; SHORT cierra con BUY stop arriba.
        if (p.side === "LONG") return stopPrice < p.entryPrice;
        if (p.side === "SHORT") return stopPrice > p.entryPrice;
        return false;
      });

      if (!stopOrder) {
        missingStops.push(`${p.symbol} ${p.side}`);
        // Sin stop, lo consideramos riesgo no medible. No inventamos monto.
        continue;
      }

      const stopPrice = n(stopOrder.stopPrice);
      activeRisk += Math.abs(p.entryPrice - stopPrice) * qty;
    }

    return { activeRisk, missingStops };
  }

  async handleViolations(violations, positions) {
    const alertKey = `${violations.join("|")}|${positions.map((p) => `${p.symbol}:${p.positionAmt}`).join(",")}`;

    if (alertKey !== this.lastAlertKey) {
      this.lastAlertKey = alertKey;

      await this.notify(
        `🚨 GUARDIAN FUTURES: REGLA ROTA\n\n` +
          violations.map((v) => `• ${v}`).join("\n") +
          `\n\nDry run: ${this.guardianDryRun ? "SÍ" : "NO"}\n` +
          `Auto-cancelar órdenes: ${this.autoCancelOrders ? "SÍ" : "NO"}\n` +
          `Auto-cerrar posiciones: ${this.autoClose ? "SÍ" : "NO"}`
      );
    }

    if (this.guardianDryRun) return;

    if (this.autoCancelOrders) {
      for (const symbol of this.symbols) {
        try {
          await this.futures.cancelAllOpenOrders(symbol);
          await this.notify(`🧹 Órdenes abiertas canceladas: ${symbol}`);
        } catch (error) {
          await this.notify(`⚠️ No se pudo cancelar órdenes ${symbol}: ${error.message}`);
        }
      }
    }

    if (this.autoClose && positions.length) {
      for (const p of positions) {
        try {
          await this.futures.closePositionMarket(p);
          await this.notify(`🛑 Posición cerrada por Guardian: ${p.symbol} ${p.side} ${p.positionAmt}`);
        } catch (error) {
          await this.notify(`⚠️ No se pudo cerrar ${p.symbol}: ${error.message}`);
        }
      }
    }
  }

  async notify(message) {
    console.log(message);

    if (this.bot && this.adminChatId) {
      try {
        await this.bot.sendMessage(this.adminChatId, message);
      } catch (error) {
        console.error("No se pudo enviar alerta Telegram:", error.message);
      }
    }
  }

  statusText() {
    const s = this.lastSnapshot;

    if (!s) {
      return (
        `🛡️ Guardian Futures\n` +
        `Estado: ${this.running ? "ACTIVO" : "DETENIDO"}\n` +
        `Dry run: ${this.guardianDryRun ? "SÍ" : "NO"}\n` +
        `Símbolos: ${this.symbols.join(", ")}\n` +
        `Aún no hay snapshot.`
      );
    }

    const positionsText =
      s.positions.length === 0
        ? "Sin posiciones abiertas"
        : s.positions
            .map(
              (p) =>
                `${p.symbol} ${p.side} qty=${p.positionAmt} entry=${fmt(p.entryPrice)} mark=${fmt(
                  p.markPrice
                )} PNL=${fmt(p.unrealizedProfit)}`
            )
            .join("\n");

    return (
      `🛡️ Guardian Futures\n` +
      `Estado: ${this.running ? "ACTIVO" : "DETENIDO"}\n` +
      `Dry run: ${this.guardianDryRun ? "SÍ" : "NO"}\n` +
      `Última revisión: ${s.at}\n\n` +
      `PNL no realizado: ${fmt(s.unrealizedPnl)} USDT\n` +
      `Riesgo activo estimado: ${fmt(s.activeRisk)} / ${fmt(s.maxActiveRisk)} USDT\n` +
      `Modo protección: ${s.protectionMode ? "SÍ" : "NO"}\n` +
      `Ganancia máxima vista: ${fmt(s.maxSessionProfit)} USDT\n\n` +
      `Posiciones:\n${positionsText}\n\n` +
      `Violaciones:\n${s.violations.length ? s.violations.join("\n") : "Ninguna"}`
    );
  }
}

module.exports = FuturesGuardian;
