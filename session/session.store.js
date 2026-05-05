const fs = require("fs");
const path = require("path");

const STORE_PATH = path.join(__dirname, "session.store.json");

const DEFAULT_STORE = {
  consolidatedCapital: 1000,
  currentSession: null,
  lastSessionClosedAt: null,
  lastCloseType: null,
  blockedUntil: null,
  audit: []
};

function ensureStoreExists() {
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(DEFAULT_STORE, null, 2), "utf8");
  }
}

function readStore() {
  ensureStoreExists();

  try {
    const raw = fs.readFileSync(STORE_PATH, "utf8");
    return {
      ...DEFAULT_STORE,
      ...JSON.parse(raw)
    };
  } catch (error) {
    throw new Error(`No se pudo leer session.store.json: ${error.message}`);
  }
}

function writeStore(store) {
  ensureStoreExists();
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
  return store;
}

function appendAudit(event) {
  const store = readStore();

  store.audit = Array.isArray(store.audit) ? store.audit : [];
  store.audit.unshift({
    ...event,
    createdAt: new Date().toISOString()
  });

  store.audit = store.audit.slice(0, 300);
  writeStore(store);

  return event;
}

module.exports = {
  readStore,
  writeStore,
  appendAudit,
  STORE_PATH
};
