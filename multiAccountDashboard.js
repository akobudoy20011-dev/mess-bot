"use strict";

const { MultiAccountManager } = require("./multiAccountManager");
const { MultiAccountSessionStore } = require("./multiAccountSessionStore");
const { createFcaConnector } = require("./multiAccountFcaConnector");

function safeError(error) {
  const message = String(error?.message || error || "Request failed.");
  return message.slice(0, 240);
}

function registerMultiAccountDashboard({ app, auth, pool, onMessage, logger = console }) {
  let store = null;
  let manager = null;
  let initPromise = null;
  let initError = null;

  function initialize() {
    if (manager) return Promise.resolve(manager);
    if (initPromise) return initPromise;
    initPromise = (async () => {
      if (!process.env.MULTI_ACCOUNT_ENCRYPTION_KEY) {
        throw new Error("Set MULTI_ACCOUNT_ENCRYPTION_KEY to enable multi-account sessions.");
      }
      store = new MultiAccountSessionStore({ pool });
      await store.init();
      manager = new MultiAccountManager({
        store,
        connector: createFcaConnector({ logger }),
        onMessage,
        logger,
      });
      await manager.initialize();
      logger.info?.("[MULTI-ACCOUNT] Persistent account manager initialized.");
      return manager;
    })().catch((error) => {
      initError = error;
      initPromise = null;
      throw error;
    });
    return initPromise;
  }

  async function getManager(res) {
    try {
      return await initialize();
    } catch (error) {
      res.status(503).json({
        ok: false,
        error: safeError(error),
        code: process.env.MULTI_ACCOUNT_ENCRYPTION_KEY ? "MULTI_ACCOUNT_INIT_FAILED" : "MULTI_ACCOUNT_KEY_REQUIRED",
      });
      return null;
    }
  }

  app.get("/api/dashboard/accounts", auth, async (_req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      res.json({ ok: true, accounts: await active.list() });
    } catch (error) {
      res.status(500).json({ ok: false, error: safeError(error) });
    }
  });

  app.get("/api/dashboard/accounts/:id/config", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      const result = await active.getConfig(String(req.params.id));
      if (!result) return res.status(404).json({ ok: false, error: "Account not found." });
      res.json({ ok: true, ...result });
    } catch (error) { res.status(500).json({ ok: false, error: safeError(error) }); }
  });

  app.put("/api/dashboard/accounts/:id/config", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      const result = await active.setConfig(String(req.params.id), req.body?.config);
      res.json({ ok: true, ...result });
    } catch (error) {
      const code = /not found/i.test(error?.message || "") ? 404 : 400;
      res.status(code).json({ ok: false, error: safeError(error) });
    }
  });

  app.get("/api/dashboard/accounts/:id/status", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      const status = await active.getStatus(String(req.params.id));
      if (!status) return res.status(404).json({ ok: false, error: "Account not found." });
      res.json({ ok: true, account: status });
    } catch (error) {
      res.status(500).json({ ok: false, error: safeError(error) });
    }
  });

  app.post("/api/dashboard/accounts", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    const label = String(req.body?.label || "").trim();
    const session = req.body?.appState ?? req.body?.session;
    if (!label || label.length > 80) {
      return res.status(400).json({ ok: false, error: "label must be 1–80 characters." });
    }
    if (!Array.isArray(session) || session.length < 1 || session.length > 500) {
      return res.status(400).json({ ok: false, error: "appState must be a non-empty cookie array (maximum 500 entries)." });
    }
    try {
      const account = await active.add({ label, session });
      // Session is encrypted before it is persisted; never echo it in the response.
      res.status(201).json({ ok: true, account });
    } catch (error) {
      res.status(400).json({ ok: false, error: safeError(error) });
    }
  });

  app.post("/api/dashboard/accounts/:id/connect", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      res.status(202).json({ ok: true, account: await active.connect(String(req.params.id)) });
    } catch (error) {
      const code = error?.code === "SESSION_REJECTED" ? 409 : /not found/i.test(error?.message || "") ? 404 : 400;
      res.status(code).json({ ok: false, error: safeError(error), code: error?.code || "ACCOUNT_CONNECT_FAILED" });
    }
  });

  app.post("/api/dashboard/accounts/:id/disconnect", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      res.json({ ok: true, account: await active.disconnect(String(req.params.id)) });
    } catch (error) {
      res.status(400).json({ ok: false, error: safeError(error) });
    }
  });

  // All outbound operations resolve the API from the requested account runtime.
  // Never fall back to the primary/global Messenger API when Bot B is offline.
  app.post("/api/dashboard/accounts/:id/send", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    const accountId = String(req.params.id || "");
    const threadID = String(req.body?.threadID || "").trim();
    const message = String(req.body?.message || "").trim();
    if (!threadID || threadID.length > 160) {
      return res.status(400).json({ ok: false, error: "threadID must be 1–160 characters." });
    }
    if (!message || message.length > 5000) {
      return res.status(400).json({ ok: false, error: "message must be 1–5000 characters." });
    }
    const api = active.getApi(accountId);
    if (!api) return res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
    if (typeof api.sendMessage !== "function") {
      return res.status(503).json({ ok: false, error: "This account connector does not support sending messages." });
    }
    try {
      await new Promise((resolve, reject) => {
        api.sendMessage(message, threadID, (error, info) => {
          if (error) reject(error);
          else resolve(info);
        });
      });
      res.json({ ok: true, accountId, threadID, sent: true });
    } catch (error) {
      res.status(502).json({ ok: false, error: safeError(error), code: "ACCOUNT_SEND_FAILED" });
    }
  });

  app.get("/api/dashboard/accounts/:id/threads", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    const accountId = String(req.params.id || "");
    const api = active.getApi(accountId);
    if (!api) return res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
    if (typeof api.getThreadList !== "function") {
      return res.status(503).json({ ok: false, error: "This account connector does not support listing threads." });
    }
    try {
      const threads = await new Promise((resolve, reject) => {
        api.getThreadList(50, null, [], (error, result) => {
          if (error) reject(error);
          else resolve(Array.isArray(result) ? result : []);
        });
      });
      res.json({
        ok: true,
        accountId,
        threads: threads.map((thread) => ({
          threadID: String(thread.threadID || thread.threadKey?.threadFbId || ""),
          name: String(thread.name || thread.snippet || "Unnamed conversation").slice(0, 160),
          isGroup: Boolean(thread.isGroup),
          timestamp: Number(thread.timestamp || 0) || null,
        })).filter((thread) => thread.threadID),
      });
    } catch (error) {
      res.status(502).json({ ok: false, error: safeError(error), code: "ACCOUNT_THREADS_FAILED" });
    }
  });

  app.delete("/api/dashboard/accounts/:id", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      res.json({ ok: true, account: await active.remove(String(req.params.id)) });
    } catch (error) {
      res.status(400).json({ ok: false, error: safeError(error) });
    }
  });

  // Restore enabled accounts automatically on process start. A missing key
  // leaves the existing single-account service healthy and the endpoints report 503.
  if (process.env.MULTI_ACCOUNT_ENCRYPTION_KEY) {
    initialize().catch((error) => logger.error?.("[MULTI-ACCOUNT] Startup restore failed:", safeError(error)));
  }

  return {
    initialize,
    async shutdown() {
      if (manager) await manager.shutdown();
    },
    async getConfig(accountId) {
      if (!manager) return null;
      return manager.getConfig(accountId);
    },
    // Expose only the requested account's live API to trusted route registrars.
    // Callers must handle null as disconnected and must never fall back to Bot A.
    getApi(accountId) {
      if (!manager) return null;
      return manager.getApi(String(accountId));
    },
    async getAccountStatus(accountId) {
      if (!manager) return null;
      return manager.getStatus(String(accountId));
    },
    get status() {
      return { initialized: Boolean(manager), initializing: Boolean(initPromise), error: initError ? safeError(initError) : null };
    },
  };
}

module.exports = { registerMultiAccountDashboard };
