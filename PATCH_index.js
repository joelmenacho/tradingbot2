/**
 * PATCH_index.js
 *
 * En tu index.js principal, después de crear/iniciar el bot Telegram,
 * agrega estas líneas.
 *
 * Ejemplo:
 * const bot = require("./bot/telegram");
 * const registerFuturesCommands = require("./bot/futures.commands");
 * registerFuturesCommands(bot);
 *
 * Si tu bot/telegram.js NO exporta el bot, abre bot/telegram.js y al final agrega:
 * module.exports = bot;
 */

const registerFuturesCommands = require("./bot/futures.commands");

// Si tienes una variable bot:
registerFuturesCommands(bot);
