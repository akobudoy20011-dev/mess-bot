"use strict";

const { MultiAccountManager } = require("./multiAccountManager");
const { MultiAccountSessionStore } = require("./multiAccountSessionStore");
const { createFcaConnector } = require("./multiAccountFcaConnector");

function safeError(error) {
  const message = String(error?.message || error || "Request failed.");
  return message.slice(0, 240);
}

function registerMultiAccountDashboard({ app, auth, pool, onMessage, logger = console, connector = null }) {
  let store = null;
  let manager = null;
  let initPromise = null;
  let initError = null;

  const GROUP_ID_RE = /^\d{6,32}$/;
  const USER_ID_RE = /^\d{6,20}$/;
  let accountStateReady = false;
  let accountStatePromise = null;
  const liveChats = new Map();
  const liveChatOpen = new Set();
  function liveChatKey(accountId, threadID) { return String(accountId) + ":" + String(threadID); }
  function recordLiveChatEvent({ accountId, api, event }) {
    if (!event || !["message", "message_reply"].includes(event.type)) return;
    const threadID = String(event.threadID || event.threadId || "");
    const key = liveChatKey(accountId, threadID);
    if (!threadID || !liveChatOpen.has(key)) return;
    let state = liveChats.get(key);
    if (!state) { state = { seq: 0, messages: [] }; liveChats.set(key, state); }
    const senderID = String(event.senderID || event.senderId || "");
    let ownID = "";
    try { ownID = String(api?.getCurrentUserID?.() || ""); } catch (_) {}
    state.messages.push({
      seq: ++state.seq,
      messageID: String(event.messageID || event.messageId || "") || null,
      senderID: senderID || null,
      text: String(event.body || "").replace(/\u0000/g, "").slice(0, 2000),
      own: Boolean(ownID && senderID === ownID),
      at: Number(event.timestamp) > 0 ? Number(event.timestamp) : Date.now()
    });
    if (state.messages.length > 100) state.messages.splice(0, state.messages.length - 100);
  }

  async function ensureAccountState() {
    if (accountStateReady) return;
    if (accountStatePromise) return accountStatePromise;
    accountStatePromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS eclipse_account_group_state (
          account_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          settings JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (account_id, thread_id)
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS eclipse_account_analytics (
          account_id TEXT PRIMARY KEY,
          events_received BIGINT NOT NULL DEFAULT 0,
          messages_handled BIGINT NOT NULL DEFAULT 0,
          handler_errors BIGINT NOT NULL DEFAULT 0,
          last_event_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS eclipse_account_jobs (
          job_id BIGSERIAL PRIMARY KEY,
          account_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          target_user_id TEXT NOT NULL,
          action TEXT NOT NULL,
          status TEXT NOT NULL,
          detail TEXT,
          payload JSONB NOT NULL DEFAULT '{}'::jsonb,
          scheduled_at TIMESTAMPTZ,
          attempts INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);
      await pool.query("ALTER TABLE eclipse_account_jobs ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb");
      await pool.query("ALTER TABLE eclipse_account_jobs ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ");
      await pool.query("ALTER TABLE eclipse_account_jobs ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0");
      await pool.query("ALTER TABLE eclipse_account_jobs ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()");
      await pool.query("CREATE INDEX IF NOT EXISTS idx_eclipse_account_jobs_due ON eclipse_account_jobs(status, scheduled_at)");
      await pool.query(`
        CREATE TABLE IF NOT EXISTS eclipse_account_bans (
          account_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (account_id, thread_id, user_id)
        )
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS eclipse_account_temp_admins (
          account_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (account_id, thread_id, user_id)
        )
      `);
      await pool.query("CREATE INDEX IF NOT EXISTS idx_eclipse_temp_admin_expiry ON eclipse_account_temp_admins(status, expires_at)");
      await pool.query(`
        CREATE TABLE IF NOT EXISTS eclipse_account_spam_warnings (
          account_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          warned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          count INTEGER NOT NULL DEFAULT 1,
          PRIMARY KEY (account_id, thread_id, user_id)
        )
      `);

      // A process crash may leave a job in running state. Requeue it for
      // idempotent nickname resumption after the account reconnects.
      await pool.query("UPDATE eclipse_account_jobs SET status = 'pending', updated_at = NOW() WHERE status = 'running' AND action = 'nickname'");
      accountStateReady = true;
    })().catch((error) => {
      accountStatePromise = null;
      throw error;
    });
    return accountStatePromise;
  }

  async function getScopedApi(res, accountId) {
    const active = await getManager(res);
    if (!active) return null;
    const api = active.getApi(String(accountId || ""));
    if (!api) {
      res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
      return null;
    }
    return api;
  }

  function callApi(api, method, ...args) {
    return new Promise((resolve, reject) => {
      if (typeof api?.[method] !== "function") {
        reject(Object.assign(new Error("This account connector does not support " + method + "."), { code: "ACCOUNT_API_UNSUPPORTED" }));
        return;
      }
      let settled = false;
      const callback = (error, value) => {
        if (settled) return;
        settled = true;
        error ? reject(error) : resolve(value);
      };
      try {
        api[method](...args, callback);
      } catch (error) { reject(error); }
    });
  }

  function getVerifiedAdminIDs(info) {
    if (!Array.isArray(info?.adminIDs)) return null;
    return info.adminIDs.map(item => String(
      typeof item === "object" && item
        ? (item.id || item.userID || item.userId || "")
        : item
    )).filter(id => /^\d{6,20}$/.test(id));
  }

  const accountSendTimes = new Map();
  async function sendScopedMessage(accountId, api, message, threadID) {
    const id = String(accountId);
    if (!manager) throw Object.assign(new Error("Account manager is not initialized."), { code: "ACCOUNT_NOT_CONNECTED" });
    const accountConfig = await manager.getConfig(id);
    if (!accountConfig) throw Object.assign(new Error("Account not found."), { code: "ACCOUNT_NOT_FOUND" });
    const configuredLimit = Number(accountConfig.config?.trafficLimitPerMinute);
    const limit = Number.isInteger(configuredLimit) ? Math.max(1, Math.min(120, configuredLimit)) : 30;
    const now = Date.now();
    const recent = (accountSendTimes.get(id) || []).filter(at => now - at < 60000);
    if (recent.length >= limit) throw Object.assign(new Error("This account's traffic limit has been reached for the current minute."), { code: "ACCOUNT_SEND_RATE_LIMITED" });
    recent.push(now);
    accountSendTimes.set(id, recent);
    return callApi(api, "sendMessage", message, threadID);
  }

  function initialize() {
    if (manager) return Promise.resolve(manager);
    if (initPromise) return initPromise;
    initPromise = (async () => {
      if (!process.env.MULTI_ACCOUNT_ENCRYPTION_KEY) {
        throw new Error("Set MULTI_ACCOUNT_ENCRYPTION_KEY to enable multi-account sessions.");
      }
      await ensureAccountState();
      store = new MultiAccountSessionStore({ pool });
      await store.init();
      manager = new MultiAccountManager({
        store,
        connector: connector || createFcaConnector({ logger }),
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

  app.get("/api/dashboard/accounts/:id/settings", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      const result = await active.getConfig(String(req.params.id));
      if (!result) return res.status(404).json({ ok: false, error: "Account not found." });
      const config = result.config || {};
      res.json({ ok: true, accountId: String(req.params.id), settings: {
        automationEnabled: config.automationEnabled === true,
        antiSpamEnabled: config.antiSpamEnabled === true,
        moderationEnabled: config.moderationEnabled === true,
        adminUserIds: Array.isArray(config.adminUserIds) ? config.adminUserIds : [],
        banatLines: Array.isArray(config.banatLines) ? config.banatLines : [],
        trafficLimitPerMinute: config.trafficLimitPerMinute || 30
      }});
    } catch (error) { res.status(500).json({ ok: false, error: safeError(error) }); }
  });

  app.put("/api/dashboard/accounts/:id/settings", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    const input = req.body?.settings;
    if (!input || typeof input !== "object" || Array.isArray(input)) return res.status(400).json({ ok: false, error: "settings must be an object." });
    const settings = {};
    for (const key of Object.keys(input)) {
      if (!["automationEnabled", "antiSpamEnabled", "moderationEnabled", "adminUserIds", "banatLines", "trafficLimitPerMinute"].includes(key)) {
        return res.status(400).json({ ok: false, error: "Unsupported account setting: " + key });
      }
      const value = input[key];
      if (["automationEnabled", "antiSpamEnabled", "moderationEnabled"].includes(key)) {
        if (typeof value !== "boolean") return res.status(400).json({ ok: false, error: key + " must be boolean." });
        settings[key] = value;
      } else if (key === "adminUserIds") {
        if (!Array.isArray(value) || value.length > 100 || value.some(id => !USER_ID_RE.test(String(id)))) return res.status(400).json({ ok: false, error: "adminUserIds must contain up to 100 numeric Messenger user IDs." });
        settings[key] = [...new Set(value.map(String))];
      } else if (key === "banatLines") {
        if (!Array.isArray(value) || value.length > 500 || value.some(line => typeof line !== "string" || !line.trim() || line.length > 1500)) return res.status(400).json({ ok: false, error: "banatLines must contain up to 500 non-empty lines, each no longer than 1500 characters." });
        settings[key] = value.map(line => line.trim());
      } else {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1 || number > 120) return res.status(400).json({ ok: false, error: "trafficLimitPerMinute must be an integer from 1 to 120." });
        settings[key] = number;
      }
    }
    try {
      const result = await active.setConfig(String(req.params.id), settings);
      res.json({ ok: true, ...result });
    } catch (error) { res.status(/not found/i.test(error?.message || "") ? 404 : 400).json({ ok: false, error: safeError(error) }); }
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
      await sendScopedMessage(accountId, api, message, threadID);
      res.json({ ok: true, accountId, threadID, sent: true });
    } catch (error) {
      res.status(error.code === "ACCOUNT_SEND_RATE_LIMITED" ? 429 : error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_SEND_FAILED" });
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

  // Account-scoped Live Chat. Buffer keys include account ID, and all sends
  // resolve the selected account's API with no Bot A fallback.
  app.post("/api/dashboard/accounts/:id/livechat/:threadID/open", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.params.threadID || "");
    if (!GROUP_ID_RE.test(threadID)) return res.status(400).json({ ok: false, error: "Invalid thread ID." });
    const api = await getScopedApi(res, accountId);
    if (!api) return;
    const key = liveChatKey(accountId, threadID);
    liveChatOpen.add(key);
    if (!liveChats.has(key)) liveChats.set(key, { seq: 0, messages: [] });
    res.json({ ok: true, accountId, threadID, active: true });
  });
  app.post("/api/dashboard/accounts/:id/livechat/:threadID/close", auth, (req, res) => {
    const key = liveChatKey(req.params.id, req.params.threadID);
    liveChatOpen.delete(key);
    liveChats.delete(key);
    res.json({ ok: true, accountId: String(req.params.id), threadID: String(req.params.threadID), active: false });
  });
  app.get("/api/dashboard/accounts/:id/livechat/:threadID", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.params.threadID || "");
    const key = liveChatKey(accountId, threadID);
    if (!liveChatOpen.has(key)) return res.status(409).json({ ok: false, error: "Open this account's live chat before polling." });
    const api = await getScopedApi(res, accountId);
    if (!api) return;
    const state = liveChats.get(key) || { seq: 0, messages: [] };
    const after = Math.max(0, Number.parseInt(String(req.query.after || "0"), 10) || 0);
    res.json({ ok: true, accountId, threadID, latest_seq: state.seq, messages: state.messages.filter(item => item.seq > after) });
  });
  app.post("/api/dashboard/accounts/:id/livechat/:threadID/send", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.params.threadID || "");
    const message = String(req.body?.message || "").trim();
    if (!GROUP_ID_RE.test(threadID) || !message || message.length > 2000) return res.status(400).json({ ok: false, error: "Valid thread ID and message (1–2000 characters) are required." });
    if (!liveChatOpen.has(liveChatKey(accountId, threadID))) return res.status(409).json({ ok: false, error: "Open this account's live chat before sending." });
    const api = await getScopedApi(res, accountId);
    if (!api) return;
    try {
      await sendScopedMessage(accountId, api, message, threadID);
      recordLiveChatEvent({ accountId, api, event: { type: "message", threadID, senderID: api.getCurrentUserID?.(), body: message, timestamp: Date.now() } });
      res.json({ ok: true, accountId, threadID, sent: true });
    } catch (error) { res.status(error.code === "ACCOUNT_SEND_RATE_LIMITED" ? 429 : error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_LIVECHAT_SEND_FAILED" }); }
  });

  // Account-scoped group operations and persistent group settings. Every
  // route resolves the requested account API; none can fall back to Bot A.
  app.get("/api/dashboard/accounts/:id/groups", auth, async (req, res) => {
    const api = await getScopedApi(res, req.params.id);
    if (!api) return;
    try {
      const rows = await callApi(api, "getThreadList", 100, null, []);
      const groups = (Array.isArray(rows) ? rows : []).map((item) => ({
        threadID: String(item.threadID || item.threadKey?.threadFbId || ""),
        name: String(item.name || item.snippet || "Unnamed group").slice(0, 160),
        isGroup: Boolean(item.isGroup),
        participantIDs: Array.isArray(item.participantIDs) ? item.participantIDs.map(String).filter((id) => USER_ID_RE.test(id)) : [],
        timestamp: Number(item.timestamp || 0) || null,
      })).filter((item) => item.threadID && item.isGroup);
      res.json({ ok: true, accountId: String(req.params.id), groups });
    } catch (error) {
      const status = error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502;
      res.status(status).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_GROUPS_FAILED" });
    }
  });

  app.get("/api/dashboard/accounts/:id/groups/:threadID", auth, async (req, res) => {
    const threadID = String(req.params.threadID || "");
    if (!GROUP_ID_RE.test(threadID)) return res.status(400).json({ ok: false, error: "Invalid thread ID." });
    const api = await getScopedApi(res, req.params.id);
    if (!api) return;
    try {
      const [info, state] = await Promise.all([
        callApi(api, "getThreadInfo", threadID),
        (async () => {
          await ensureAccountState();
          const result = await pool.query("SELECT settings, updated_at FROM eclipse_account_group_state WHERE account_id = $1 AND thread_id = $2", [String(req.params.id), threadID]);
          return result.rows?.[0] || null;
        })(),
      ]);
      res.json({ ok: true, accountId: String(req.params.id), threadID, info, settings: state?.settings || {}, settingsUpdatedAt: state?.updated_at || null });
    } catch (error) {
      const status = error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502;
      res.status(status).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_GROUP_INFO_FAILED" });
    }
  });

  app.put("/api/dashboard/accounts/:id/groups/:threadID/settings", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.params.threadID || "");
    if (!GROUP_ID_RE.test(threadID)) return res.status(400).json({ ok: false, error: "Invalid thread ID." });
    const settings = req.body?.settings;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      return res.status(400).json({ ok: false, error: "settings must be an object." });
    }
    const allowed = new Set(["automationEnabled", "archived", "notes"]);
    const keys = Object.keys(settings);
    if (!keys.length || keys.some((key) => !allowed.has(key))) {
      return res.status(400).json({ ok: false, error: "Only automationEnabled, archived, and notes can be stored as account-scoped group settings." });
    }
    const clean = {};
    for (const key of keys) {
      if (key === "automationEnabled" || key === "archived") {
        if (typeof settings[key] !== "boolean") return res.status(400).json({ ok: false, error: key + " must be a boolean." });
        clean[key] = settings[key];
      } else {
        clean.notes = String(settings.notes || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
      }
    }
    try {
      await ensureAccountState();
      const result = await pool.query(
        "INSERT INTO eclipse_account_group_state (account_id, thread_id, settings) VALUES ($1, $2, $3::jsonb) ON CONFLICT (account_id, thread_id) DO UPDATE SET settings = eclipse_account_group_state.settings || EXCLUDED.settings, updated_at = NOW() RETURNING settings, updated_at",
        [accountId, threadID, JSON.stringify(clean)]
      );
      res.json({ ok: true, accountId, threadID, settings: result.rows[0].settings, updatedAt: result.rows[0].updated_at });
    } catch (error) {
      res.status(500).json({ ok: false, error: safeError(error), code: "ACCOUNT_GROUP_SETTINGS_FAILED" });
    }
  });

  app.post("/api/dashboard/accounts/:id/groups/:threadID/title", auth, async (req, res) => {
    const threadID = String(req.params.threadID || "");
    const title = String(req.body?.title || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (!GROUP_ID_RE.test(threadID) || !title || title.length > 100) {
      return res.status(400).json({ ok: false, error: "Valid threadID and a title of 1–100 characters are required." });
    }
    const api = await getScopedApi(res, req.params.id);
    if (!api) return;
    try {
      // ws3-fca's title operation is explicitly checked; no global API fallback.
      await callApi(api, "setTitle", title, threadID);
      res.json({ ok: true, accountId: String(req.params.id), threadID, title });
    } catch (error) {
      const status = error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502;
      res.status(status).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_GROUP_TITLE_FAILED" });
    }
  });

  app.post("/api/dashboard/accounts/:id/groups/:threadID/members/:userID/remove", auth, async (req, res) => {
    const threadID = String(req.params.threadID || "");
    const userID = String(req.params.userID || "");
    if (!GROUP_ID_RE.test(threadID) || !USER_ID_RE.test(userID)) return res.status(400).json({ ok: false, error: "Invalid thread or user ID." });
    const active = await getManager(res);
    if (!active) return;
    const config = await active.getConfig(String(req.params.id));
    if (!config) return res.status(404).json({ ok: false, error: "Account not found." });
    if (config.config?.moderationEnabled !== true) return res.status(403).json({ ok: false, error: "Enable Bot B moderation in this account's settings first.", code: "ACCOUNT_MODERATION_DISABLED" });
    const api = active.getApi(String(req.params.id));
    if (!api) return res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
    try {
      const info = await callApi(api, "getThreadInfo", threadID);
      const members = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
      if (!members.includes(userID)) return res.status(404).json({ ok: false, error: "That member is not in this account's group." });
      const adminIDs = getVerifiedAdminIDs(info);
      if (!adminIDs?.length || adminIDs.includes(userID)) return res.status(409).json({ ok: false, error: "Cannot remove this member because group-admin status could not be safely ruled out.", code: "MEMBER_ROLE_UNVERIFIED" });
      await callApi(api, "removeUserFromGroup", userID, threadID);
      res.json({ ok: true, accountId: String(req.params.id), threadID, removedUserID: userID });
    } catch (error) {
      const status = error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502;
      res.status(status).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_MEMBER_REMOVE_FAILED" });
    }
  });

  app.post("/api/dashboard/accounts/:id/broadcast", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadIDs = Array.isArray(req.body?.threadIDs) ? [...new Set(req.body.threadIDs.map(String))] : [];
    const message = String(req.body?.message || "").trim();
    if (!threadIDs.length || threadIDs.length > 25 || threadIDs.some((id) => !GROUP_ID_RE.test(id))) {
      return res.status(400).json({ ok: false, error: "Choose 1–25 valid destination thread IDs." });
    }
    if (!message || message.length > 5000) return res.status(400).json({ ok: false, error: "message must be 1–5000 characters." });
    const api = await getScopedApi(res, accountId);
    if (!api) return;
    const results = [];
    for (const threadID of threadIDs) {
      try {
        await sendScopedMessage(accountId, api, message, threadID);
        results.push({ threadID, sent: true });
      } catch (error) {
        results.push({ threadID, sent: false, error: safeError(error) });
      }
    }
    res.json({ ok: true, accountId, results, sent: results.filter((item) => item.sent).length, failed: results.filter((item) => !item.sent).length });
  });

  // Persistent nickname jobs are resumed after restart when their owning
  // account is connected. A database row is the source of truth, not a timer.
  let jobRunnerBusy = false;
  async function runDueNicknameJobs() {
    if (jobRunnerBusy || !manager) return;
    jobRunnerBusy = true;
    try {
      await ensureAccountState();
      const expired = await pool.query("SELECT account_id, thread_id, user_id FROM eclipse_account_temp_admins WHERE status = 'active' AND expires_at <= NOW() ORDER BY expires_at ASC LIMIT 20");
      for (const grant of expired.rows || []) {
        const scopedApi = manager.getApi(String(grant.account_id));
        if (!scopedApi) continue;
        try {
          await callApi(scopedApi, "changeAdminStatus", String(grant.thread_id), String(grant.user_id), false);
          await pool.query("UPDATE eclipse_account_temp_admins SET status = 'expired', updated_at = NOW() WHERE account_id = $1 AND thread_id = $2 AND user_id = $3 AND status = 'active'", [String(grant.account_id), String(grant.thread_id), String(grant.user_id)]);
        } catch (error) {
          logger.warn?.("[MULTI-ACCOUNT] Temporary-admin expiry failed for account " + String(grant.account_id) + ": " + safeError(error));
        }
      }
      const due = await pool.query("SELECT job_id, account_id, thread_id, target_user_id, payload, attempts FROM eclipse_account_jobs WHERE action = 'nickname' AND status = 'pending' AND (scheduled_at IS NULL OR scheduled_at <= NOW()) ORDER BY scheduled_at NULLS FIRST, job_id ASC LIMIT 10");
      for (const job of due.rows || []) {
        const accountId = String(job.account_id);
        const threadID = String(job.thread_id);
        const userID = String(job.target_user_id);
        const lockKey = accountId + ":" + threadID;
        if (nicknameLocks.has(lockKey)) continue;
        const api = manager.getApi(accountId);
        if (!api) continue; // remain pending until this account reconnects
        nicknameLocks.set(lockKey, true);
        let claimed;
        try {
          claimed = await pool.query("UPDATE eclipse_account_jobs SET status = 'running', attempts = attempts + 1, updated_at = NOW() WHERE job_id = $1 AND account_id = $2 AND status = 'pending' RETURNING job_id", [job.job_id, accountId]);
        } catch (error) {
          nicknameLocks.delete(lockKey);
          throw error;
        }
        if (!claimed.rows?.length) { nicknameLocks.delete(lockKey); continue; }
        try {
          const info = await callApi(api, "getThreadInfo", threadID);
          const members = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
          if (!members.includes(userID)) throw new Error("Target member is no longer in this account's group.");
          const nickname = String(job.payload?.nickname || "").trim();
          if (!nickname || nickname.length > 50) throw new Error("Stored nickname is invalid.");
          await callApi(api, "changeNickname", nickname, threadID, userID);
          await pool.query("UPDATE eclipse_account_jobs SET status = 'completed', detail = $2, updated_at = NOW() WHERE job_id = $1 AND account_id = $3", [job.job_id, "Nickname updated.", accountId]);
        } catch (error) {
          const attempts = Number(job.attempts || 0) + 1;
          const status = attempts < 3 && error.code !== "ACCOUNT_API_UNSUPPORTED" ? "pending" : "failed";
          await pool.query("UPDATE eclipse_account_jobs SET status = $2, detail = $3, updated_at = NOW() WHERE job_id = $1 AND account_id = $4", [job.job_id, status, safeError(error), accountId]);
        } finally { nicknameLocks.delete(lockKey); }
      }
    } catch (error) {
      logger.warn?.("[MULTI-ACCOUNT] Nickname job runner failed:", safeError(error));
    } finally { jobRunnerBusy = false; }
  }
  const nicknameJobTimer = setInterval(() => { void runDueNicknameJobs(); }, 5000);
  nicknameJobTimer.unref?.();

  // Account-isolated local bans. The ban list is keyed by account + group +
  // user, and group removal is executed only through that account's API.
  app.get("/api/dashboard/accounts/:id/moderation/bans", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      await ensureAccountState();
      const result = await pool.query("SELECT thread_id, user_id, reason, created_at FROM eclipse_account_bans WHERE account_id = $1 ORDER BY created_at DESC LIMIT 500", [String(req.params.id)]);
      res.json({ ok: true, accountId: String(req.params.id), bans: result.rows || [] });
    } catch (error) { res.status(500).json({ ok: false, error: safeError(error) }); }
  });

  app.post("/api/dashboard/accounts/:id/moderation/ban", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.body?.threadID || "");
    const userID = String(req.body?.userID || "");
    const reason = String(req.body?.reason || "Dashboard moderation").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
    if (!GROUP_ID_RE.test(threadID) || !USER_ID_RE.test(userID)) return res.status(400).json({ ok: false, error: "Valid thread and user IDs are required." });
    const active = await getManager(res);
    if (!active) return;
    const config = await active.getConfig(accountId);
    if (!config) return res.status(404).json({ ok: false, error: "Account not found." });
    if (config.config?.moderationEnabled !== true) return res.status(403).json({ ok: false, error: "Enable Bot B moderation in this account's settings first.", code: "ACCOUNT_MODERATION_DISABLED" });
    const api = active.getApi(accountId);
    if (!api) return res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
    try {
      const info = await callApi(api, "getThreadInfo", threadID);
      const members = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
      if (!members.includes(userID)) return res.status(404).json({ ok: false, error: "That user is not a member of this account's group." });
      const adminIDs = getVerifiedAdminIDs(info);
      if (!adminIDs?.length || adminIDs.includes(userID)) return res.status(409).json({ ok: false, error: "Cannot ban this member because group-admin status could not be safely ruled out.", code: "MEMBER_ROLE_UNVERIFIED" });
      await ensureAccountState();
      await pool.query("INSERT INTO eclipse_account_bans (account_id, thread_id, user_id, reason) VALUES ($1, $2, $3, $4) ON CONFLICT (account_id, thread_id, user_id) DO UPDATE SET reason = EXCLUDED.reason, created_at = NOW()", [accountId, threadID, userID, reason]);
      await callApi(api, "removeUserFromGroup", userID, threadID);
      res.json({ ok: true, accountId, threadID, userID, banned: true, removed: true });
    } catch (error) {
      res.status(error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_BAN_FAILED" });
    }
  });

  app.post("/api/dashboard/accounts/:id/moderation/unban", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.body?.threadID || "");
    const userID = String(req.body?.userID || "");
    if (!GROUP_ID_RE.test(threadID) || !USER_ID_RE.test(userID)) return res.status(400).json({ ok: false, error: "Valid thread and user IDs are required." });
    const active = await getManager(res);
    if (!active) return;
    try {
      await ensureAccountState();
      await pool.query("DELETE FROM eclipse_account_bans WHERE account_id = $1 AND thread_id = $2 AND user_id = $3", [accountId, threadID, userID]);
      res.json({ ok: true, accountId, threadID, userID, banned: false });
    } catch (error) { res.status(500).json({ ok: false, error: safeError(error) }); }
  });

  app.get("/api/dashboard/accounts/:id/temporary-admins", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      await ensureAccountState();
      const result = await pool.query("SELECT thread_id, user_id, expires_at, status, created_at FROM eclipse_account_temp_admins WHERE account_id = $1 ORDER BY expires_at DESC LIMIT 500", [String(req.params.id)]);
      res.json({ ok: true, accountId: String(req.params.id), temporaryAdmins: result.rows || [] });
    } catch (error) { res.status(500).json({ ok: false, error: safeError(error) }); }
  });

  app.post("/api/dashboard/accounts/:id/temporary-admins", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.body?.threadID || "");
    const userID = String(req.body?.userID || "");
    const durationMinutes = Number(req.body?.durationMinutes);
    if (!GROUP_ID_RE.test(threadID) || !USER_ID_RE.test(userID) || !Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 720) {
      return res.status(400).json({ ok: false, error: "Provide valid IDs and durationMinutes from 1 to 720." });
    }
    const active = await getManager(res);
    if (!active) return;
    const config = await active.getConfig(accountId);
    if (!config) return res.status(404).json({ ok: false, error: "Account not found." });
    if (config.config?.moderationEnabled !== true) return res.status(403).json({ ok: false, error: "Enable Bot B moderation in this account's settings first.", code: "ACCOUNT_MODERATION_DISABLED" });
    const api = active.getApi(accountId);
    if (!api) return res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
    try {
      const info = await callApi(api, "getThreadInfo", threadID);
      const members = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
      if (!members.includes(userID)) return res.status(404).json({ ok: false, error: "That user is not a member of this account's group." });
      const adminIDs = getVerifiedAdminIDs(info);
      if (!adminIDs?.length || adminIDs.includes(userID)) return res.status(409).json({ ok: false, error: "Cannot grant a temporary admin role because the member's existing admin status could not be safely verified.", code: "MEMBER_ROLE_UNVERIFIED" });
      await ensureAccountState();
      const expiresAt = new Date(Date.now() + durationMinutes * 60000).toISOString();
      await pool.query("INSERT INTO eclipse_account_temp_admins (account_id, thread_id, user_id, expires_at, status) VALUES ($1, $2, $3, $4, 'active') ON CONFLICT (account_id, thread_id, user_id) DO UPDATE SET expires_at = EXCLUDED.expires_at, status = 'active', updated_at = NOW()", [accountId, threadID, userID, expiresAt]);
      try {
        await callApi(api, "changeAdminStatus", threadID, userID, true);
      } catch (error) {
        await pool.query("UPDATE eclipse_account_temp_admins SET status = 'failed', updated_at = NOW() WHERE account_id = $1 AND thread_id = $2 AND user_id = $3", [accountId, threadID, userID]);
        throw error;
      }
      res.status(201).json({ ok: true, accountId, threadID, userID, expiresAt });
    } catch (error) { res.status(error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_TEMP_ADMIN_FAILED" }); }
  });

  app.delete("/api/dashboard/accounts/:id/temporary-admins/:threadID/:userID", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.params.threadID || "");
    const userID = String(req.params.userID || "");
    if (!GROUP_ID_RE.test(threadID) || !USER_ID_RE.test(userID)) return res.status(400).json({ ok: false, error: "Invalid thread or user ID." });
    const active = await getManager(res);
    if (!active) return;
    const api = active.getApi(accountId);
    if (!api) return res.status(409).json({ ok: false, error: "This account is not connected.", code: "ACCOUNT_NOT_CONNECTED" });
    try {
      await callApi(api, "changeAdminStatus", threadID, userID, false);
      await ensureAccountState();
      await pool.query("UPDATE eclipse_account_temp_admins SET status = 'revoked', updated_at = NOW() WHERE account_id = $1 AND thread_id = $2 AND user_id = $3 AND status = 'active'", [accountId, threadID, userID]);
      res.json({ ok: true, accountId, threadID, userID, revoked: true });
    } catch (error) { res.status(error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_TEMP_ADMIN_REVOKE_FAILED" }); }
  });

  // Nickname mutations use a per-account lock and persistent job log. Do
  // not call the legacy nickname guard because its locks/blocklist are global.
  const nicknameLocks = new Map();
  app.get("/api/dashboard/accounts/:id/nickname-jobs", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      await ensureAccountState();
      const result = await pool.query(
        "SELECT job_id, thread_id, target_user_id, action, status, detail, payload, scheduled_at, attempts, created_at, updated_at FROM eclipse_account_jobs WHERE account_id = $1 ORDER BY job_id DESC LIMIT 100",
        [String(req.params.id)]
      );
      res.json({ ok: true, accountId: String(req.params.id), jobs: result.rows || [] });
    } catch (error) { res.status(500).json({ ok: false, error: safeError(error), code: "ACCOUNT_JOBS_FAILED" }); }
  });

  app.post("/api/dashboard/accounts/:id/nickname-jobs", auth, async (req, res) => {
    const accountId = String(req.params.id || "");
    const threadID = String(req.body?.threadID || "");
    const userID = String(req.body?.userID || "");
    const nickname = String(req.body?.nickname || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    const scheduledAtInput = req.body?.scheduledAt;
    const scheduledAt = scheduledAtInput ? new Date(scheduledAtInput) : null;
    if (!GROUP_ID_RE.test(threadID) || !USER_ID_RE.test(userID) || !nickname || nickname.length > 50) {
      return res.status(400).json({ ok: false, error: "Valid thread/user IDs and a nickname of 1–50 characters are required." });
    }
    if (scheduledAtInput && (!scheduledAt || Number.isNaN(scheduledAt.getTime()) || scheduledAt.getTime() < Date.now() + 5000 || scheduledAt.getTime() > Date.now() + 90 * 24 * 60 * 60 * 1000)) {
      return res.status(400).json({ ok: false, error: "scheduledAt must be at least 5 seconds and no more than 90 days in the future." });
    }
    if (scheduledAt) {
      const active = await getManager(res);
      if (!active) return;
      try {
        const record = await active.getConfig(accountId);
        if (!record) return res.status(404).json({ ok: false, error: "Account not found." });
        await ensureAccountState();
        const created = await pool.query(
          "INSERT INTO eclipse_account_jobs (account_id, thread_id, target_user_id, action, status, payload, scheduled_at) VALUES ($1, $2, $3, 'nickname', 'pending', $4::jsonb, $5) RETURNING job_id, status, scheduled_at",
          [accountId, threadID, userID, JSON.stringify({ nickname }), scheduledAt.toISOString()]
        );
        return res.status(202).json({ ok: true, accountId, ...created.rows[0], scheduled: true });
      } catch (error) { return res.status(500).json({ ok: false, error: safeError(error), code: "ACCOUNT_NICKNAME_SCHEDULE_FAILED" }); }
    }
    const api = await getScopedApi(res, accountId);
    if (!api) return;
    const lockKey = accountId + ":" + threadID;
    if (nicknameLocks.has(lockKey)) return res.status(429).json({ ok: false, error: "A nickname mutation is already running for this account and group." });
    nicknameLocks.set(lockKey, true);
    let jobId = null;
    try {
      const info = await callApi(api, "getThreadInfo", threadID);
      const members = Array.isArray(info?.participantIDs) ? info.participantIDs.map(String) : [];
      if (!members.includes(userID)) return res.status(404).json({ ok: false, error: "That member is not in this account's group." });
      await ensureAccountState();
      const created = await pool.query(
        "INSERT INTO eclipse_account_jobs (account_id, thread_id, target_user_id, action, status, payload, updated_at) VALUES ($1, $2, $3, 'nickname', 'running', $4::jsonb, NOW()) RETURNING job_id",
        [accountId, threadID, userID, JSON.stringify({ nickname })]
      );
      jobId = created.rows?.[0]?.job_id;
      try {
        await callApi(api, "changeNickname", nickname, threadID, userID);
        await pool.query("UPDATE eclipse_account_jobs SET status = 'completed', detail = $2 WHERE job_id = $1 AND account_id = $3", [jobId, "Nickname updated.", accountId]);
        res.json({ ok: true, accountId, jobId, threadID, userID, status: "completed" });
      } catch (error) {
        await pool.query("UPDATE eclipse_account_jobs SET status = 'failed', detail = $2 WHERE job_id = $1 AND account_id = $3", [jobId, safeError(error), accountId]);
        const status = error.code === "ACCOUNT_API_UNSUPPORTED" ? 503 : 502;
        res.status(status).json({ ok: false, accountId, jobId, status: "failed", error: safeError(error), code: error.code || "ACCOUNT_NICKNAME_FAILED" });
      }
    } catch (error) {
      res.status(502).json({ ok: false, error: safeError(error), code: error.code || "ACCOUNT_NICKNAME_FAILED" });
    } finally {
      nicknameLocks.delete(lockKey);
    }
  });

  app.get("/api/dashboard/accounts/:id/analytics", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      const status = await active.getStatus(String(req.params.id));
      if (!status) return res.status(404).json({ ok: false, error: "Account not found." });
      await ensureAccountState();
      const result = await pool.query("SELECT events_received, messages_handled, handler_errors, last_event_at FROM eclipse_account_analytics WHERE account_id = $1", [String(req.params.id)]);
      const persisted = result.rows?.[0] || {};
      res.json({ ok: true, accountId: String(req.params.id), connection: status, analytics: {
        eventsReceived: Number(persisted.events_received ?? status.eventsReceived ?? 0),
        messagesHandled: Number(persisted.messages_handled ?? status.messagesHandled ?? 0),
        handlerErrors: Number(persisted.handler_errors ?? status.handlerErrors ?? 0),
        lastEventAt: persisted.last_event_at || status.lastEventAt || null,
        note: "Persistent totals come from Bot B's independent account-scoped message processor; uptime and live connection state reset on process restart."
      }});
    } catch (error) {
      res.status(500).json({ ok: false, error: safeError(error), code: "ACCOUNT_ANALYTICS_FAILED" });
    }
  });

  app.delete("/api/dashboard/accounts/:id", auth, async (req, res) => {
    const active = await getManager(res);
    if (!active) return;
    try {
      const accountId = String(req.params.id);
      await ensureAccountState();
      const grants = await pool.query("SELECT thread_id, user_id FROM eclipse_account_temp_admins WHERE account_id = $1 AND status = 'active'", [accountId]);
      if (grants.rows?.length) {
        const api = active.getApi(accountId);
        if (!api) return res.status(409).json({ ok: false, error: "This account has active temporary-admin grants. Reconnect it and revoke/expire those grants before deleting the session.", code: "ACTIVE_TEMP_ADMIN_GRANTS" });
        for (const grant of grants.rows) {
          await callApi(api, "changeAdminStatus", String(grant.thread_id), String(grant.user_id), false);
        }
        await pool.query("UPDATE eclipse_account_temp_admins SET status = 'revoked', updated_at = NOW() WHERE account_id = $1 AND status = 'active'", [accountId]);
      }
      const account = await active.remove(accountId);
      await pool.query("DELETE FROM eclipse_account_group_state WHERE account_id = $1", [accountId]);
      await pool.query("DELETE FROM eclipse_account_analytics WHERE account_id = $1", [accountId]);
      await pool.query("DELETE FROM eclipse_account_jobs WHERE account_id = $1", [accountId]);
      await pool.query("DELETE FROM eclipse_account_bans WHERE account_id = $1", [accountId]);
      await pool.query("DELETE FROM eclipse_account_temp_admins WHERE account_id = $1", [accountId]);
      await pool.query("DELETE FROM eclipse_account_spam_warnings WHERE account_id = $1", [accountId]);
      for (const key of liveChats.keys()) if (key.startsWith(accountId + ":")) liveChats.delete(key);
      for (const key of liveChatOpen) if (key.startsWith(accountId + ":")) liveChatOpen.delete(key);
      res.json({ ok: true, account });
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
      clearInterval(nicknameJobTimer);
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
    recordLiveChatEvent,
    async sendMessage(accountId, api, message, threadID) {
      return sendScopedMessage(String(accountId), api, message, threadID);
    },
    // Explicit scheduler hook is also used by integration tests; production
    // still invokes it from the unref'ed timer.
    async runDueJobs() {
      return runDueNicknameJobs();
    },
    async removeMember(accountId, api, userID, threadID) {
      const id = String(accountId);
      if (!manager || manager.getApi(id) !== api) throw Object.assign(new Error("Refusing to use a different account API."), { code: "ACCOUNT_API_SCOPE_MISMATCH" });
      return callApi(api, "removeUserFromGroup", String(userID), String(threadID));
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
