const express = require("express");
const { server } = require("./config/env");
const { validateWebhookSecurity } = require("./middleware/security.middleware");
const { handleWebhookSignal } = require("./webhook/signal.controller");
const { notifyAdmin } = require("./bot/telegram");

function createServer() {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (req, res) => {
    return res.status(200).json({
      ok: true,
      service: "telegram-binance-bot-webhook",
      status: "running",
      timestamp: new Date().toISOString()
    });
  });

  app.post("/webhook/signal", validateWebhookSecurity, handleWebhookSignal);

  app.use((req, res) => {
    return res.status(404).json({ ok: false, error: "Ruta no encontrada." });
  });

  app.use(async (error, req, res, next) => {
    console.error("Express global error:", error);

    try {
      await notifyAdmin(["🔥 Error crítico en servidor Express", "", error.message || String(error)].join("\n"));
    } catch (notifyError) {
      console.error("No se pudo notificar a Telegram:", notifyError);
    }

    return res.status(500).json({ ok: false, error: "Error interno del servidor." });
  });

  return app;
}

function startServer() {
  const app = createServer();
  app.listen(server.port, () => {
    console.log(`Webhook server escuchando en http://localhost:${server.port}`);
    console.log(`Endpoint: POST http://localhost:${server.port}/webhook/signal`);
  });
}

module.exports = {
  createServer,
  startServer
};
