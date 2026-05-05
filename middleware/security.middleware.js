const { server } = require("../config/env");

function getClientIp(req) {
  const forwardedFor = req.headers["x-forwarded-for"];
  if (forwardedFor) return forwardedFor.split(",")[0].trim();
  return req.socket.remoteAddress;
}

function normalizeIp(ip) {
  if (!ip) return "";
  return ip.replace("::ffff:", "").replace("::1", "127.0.0.1");
}

function validateWebhookSecurity(req, res, next) {
  // Header x-api-key recomendado. Query token opcional para TradingView si no permite headers.
  const receivedApiKey = req.headers["x-api-key"] || req.query.token;
  const clientIp = normalizeIp(getClientIp(req));

  if (!receivedApiKey) {
    return res.status(401).json({ ok: false, error: "Falta x-api-key o token en query." });
  }

  if (receivedApiKey !== server.webhookApiKey) {
    return res.status(403).json({ ok: false, error: "Token de webhook inválido." });
  }

  if (server.allowedIps.length > 0) {
    const isAllowedIp = server.allowedIps.includes(clientIp);
    if (!isAllowedIp) {
      return res.status(403).json({ ok: false, error: `IP no autorizada: ${clientIp}` });
    }
  }

  next();
}

module.exports = {
  validateWebhookSecurity
};
