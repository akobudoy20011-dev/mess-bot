"use strict";

const { EventEmitter } = require("node:events");
const { randomUUID } = require("node:crypto");

const ALLOWED_STATES = new Set([
  "saved",
  "connecting",
  "connected",
  "disconnected",
  "needs_reauth",
  "error",
]);

/**
 * Owns independent account runtimes. The connector is injected so each
 * account gets its own API instance and listener rather than sharing globals.
 *
 * connector({ account, session, onEvent, onState }) must resolve to an object
 * with an API instance and an optional async close() method:
 *   { api, close }
 * Message handlers must use the accountId supplied in onEvent.
 */
class MultiAccountManager extends EventEmitter {
  constructor({ store, connector, onMessage, logger = console, reconnect = {} }) {
    super();
    if (!store || typeof store.list !== "function" ||
        typeof store.save !== "function" ||
        typeof store.getSession !== "function") {
      throw new TypeError("A persistent account store is required.");
    }
    if (typeof connector !== "function") {
      throw new TypeError("A per-account connector function is required.");
    }
    if (typeof onMessage !== "function") {
      throw new TypeError("An account-isolated message handler is required; refusing to connect accounts with a silent no-op handler.");
    }
    this.store = store;
    this.connector = connector;
    this.onMessage = onMessage;
    this.logger = logger;
    this.runtimes = new Map();
    this.stopping = false;
    this.baseBackoffMs = Math.max(1000, Number(reconnect.baseMs) || 2000);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, Number(reconnect.maxMs) || 300000);
  }

  async initialize() {
    const accounts = await this.store.list();
    for (const account of accounts) {
      if (account.enabled !== false && account.status !== "needs_reauth") {
        // Startup reconnects are isolated; one failed account cannot prevent
        // the other saved accounts from being restored.
        this.connect(account.id).catch((error) => {
          this.logger.error?.("[MULTI-ACCOUNT] Startup reconnect failed:", error?.message || error);
        });
      }
    }
    return accounts.length;
  }

  async add({ label, session, accountId = randomUUID() }) {
    if (!label || typeof label !== "string" || !label.trim()) {
      throw new TypeError("Account label is required.");
    }
    if (this.runtimes.has(accountId)) {
      throw new Error("Account ID already exists.");
    }
    await this.store.save({
      id: accountId,
      label: label.trim().slice(0, 80),
      enabled: true,
      status: "saved",
      createdAt: new Date().toISOString(),
    }, session);
    this.emit("account", { id: accountId, status: "saved" });
    return { id: accountId, label: label.trim().slice(0, 80), status: "saved" };
  }

  async connect(accountId) {
    if (this.stopping) throw new Error("Account manager is shutting down.");
    const record = await this.store.get(accountId);
    if (!record) throw new Error("Account not found.");
    if (record.enabled === false) throw new Error("Account is disabled.");
    if (record.status === "needs_reauth") {
      throw Object.assign(new Error("This account requires a fresh session before it can reconnect."), { code: "SESSION_REJECTED" });
    }

    let runtime = this.runtimes.get(accountId);
    if (runtime?.connecting) return runtime.connectPromise;
    if (runtime?.api) return { id: accountId, status: "connected" };

    if (!runtime) {
      runtime = { id: accountId, api: null, close: null, connecting: false,
        attempts: 0, retryTimer: null, generation: 0, connectPromise: null, pendingEvents: [], startedAt: null, eventsReceived: 0, messagesHandled: 0, handlerErrors: 0, lastEventAt: null, lastError: null };
      this.runtimes.set(accountId, runtime);
    }

    runtime.connecting = true;
    const generation = ++runtime.generation;
    await this.store.setStatus?.(accountId, "connecting");
    this.emit("account", { id: accountId, status: "connecting" });

    runtime.connectPromise = (async () => {
      try {
        const session = await this.store.getSession(accountId);
        if (!session) throw Object.assign(new Error("Saved session is unavailable."), { code: "SESSION_MISSING" });
        const connected = await this.connector({
          account: record,
          session,
          onEvent: (event) => {
            if (generation !== runtime.generation) return;
            // Some connectors attach their listener before returning the API.
            // Buffer those first events instead of silently dropping them.
            if (!runtime.api) {
              runtime.pendingEvents ||= [];
              if (runtime.pendingEvents.length < 100) runtime.pendingEvents.push(event);
              return;
            }
            runtime.eventsReceived++;
            runtime.lastEventAt = new Date().toISOString();
            Promise.resolve(this.onMessage({ accountId, account: record, api: runtime.api, event }))
              .then((handled) => { if (handled !== false) runtime.messagesHandled++; })
              .catch((error) => { runtime.handlerErrors++; runtime.lastError = String(error?.message || error).slice(0, 240); this.logger.error?.("[MULTI-ACCOUNT] Message handler failed:", error?.message || error); });
          },
          onState: (state, error) => this._handleState(accountId, generation, state, error),
        });
        if (!connected || !connected.api) throw new Error("Connector did not return an API instance.");
        if (generation !== runtime.generation || this.stopping) {
          // A disconnect/session-rejection callback can arrive before the
          // connector resolves. Clear the connecting latch or every later
          // connect attempt would keep reusing this superseded promise.
          runtime.connecting = false;
          await connected.close?.();
          return { id: accountId, status: "superseded" };
        }
        runtime.api = connected.api;
        runtime.close = typeof connected.close === "function" ? connected.close : null;
        runtime.attempts = 0;
        runtime.startedAt = Date.now();
        runtime.lastError = null;
        runtime.connecting = false;
        const queuedEvents = runtime.pendingEvents || [];
        runtime.pendingEvents = [];
        for (const event of queuedEvents) {
          runtime.eventsReceived++;
          runtime.lastEventAt = new Date().toISOString();
          Promise.resolve(this.onMessage({ accountId, account: record, api: runtime.api, event }))
            .then((handled) => { if (handled !== false) runtime.messagesHandled++; })
            .catch((error) => { runtime.handlerErrors++; runtime.lastError = String(error?.message || error).slice(0, 240); this.logger.error?.("[MULTI-ACCOUNT] Buffered message handler failed:", error?.message || error); });
        }
        await this.store.setStatus?.(accountId, "connected");
        this.emit("account", { id: accountId, status: "connected" });
        return { id: accountId, status: "connected" };
      } catch (error) {
        runtime.connecting = false;
        const needsReauth = error?.code === "SESSION_REJECTED" || error?.code === "SESSION_MISSING";
        await this.store.setStatus?.(accountId, needsReauth ? "needs_reauth" : "error");
        runtime.lastError = String(error?.message || error).slice(0, 240);
        this.emit("account", { id: accountId, status: needsReauth ? "needs_reauth" : "error", error: error?.message });
        if (!needsReauth && !this.stopping) this._scheduleReconnect(accountId, runtime);
        throw error;
      }
    })();
    return runtime.connectPromise;
  }

  async _handleState(accountId, generation, state, error) {
    const runtime = this.runtimes.get(accountId);
    if (!runtime || runtime.generation !== generation) return;
    if (state === "session_rejected" || state === "needs_reauth") {
      runtime.generation++;
      runtime.connecting = false;
      await this._closeRuntime(runtime);
      await this.store.setStatus?.(accountId, "needs_reauth");
      this.emit("account", { id: accountId, status: "needs_reauth", error: error?.message });
      return;
    }
    if (state === "disconnected" || state === "error") {
      // Invalidate a connector that has not resolved yet as well as events
      // from the old runtime, so a late connector resolution cannot mark a
      // disconnected account as connected again.
      runtime.generation++;
      runtime.connecting = false;
      await this._closeRuntime(runtime);
      await this.store.setStatus?.(accountId, state);
      this.emit("account", { id: accountId, status: state, error: error?.message });
      if (!this.stopping) this._scheduleReconnect(accountId, runtime);
    }
  }

  _scheduleReconnect(accountId, runtime) {
    if (runtime.retryTimer || this.stopping) return;
    runtime.attempts++;
    const exponential = Math.min(this.maxBackoffMs, this.baseBackoffMs * (2 ** Math.min(runtime.attempts - 1, 16)));
    const jittered = Math.round(exponential * (0.8 + Math.random() * 0.4));
    runtime.retryTimer = setTimeout(() => {
      runtime.retryTimer = null;
      this.connect(accountId).catch(() => {});
    }, jittered);
    runtime.retryTimer.unref?.();
  }

  async _closeRuntime(runtime) {
    const close = runtime.close;
    runtime.api = null;
    runtime.close = null;
    if (close) {
      try { await close(); } catch (error) {
        this.logger.warn?.("[MULTI-ACCOUNT] Runtime close failed:", error?.message || error);
      }
    }
  }

  async disconnect(accountId) {
    const runtime = this.runtimes.get(accountId);
    if (runtime) {
      runtime.generation++;
      if (runtime.retryTimer) clearTimeout(runtime.retryTimer);
      runtime.retryTimer = null;
      runtime.connecting = false;
      await this._closeRuntime(runtime);
      this.runtimes.delete(accountId);
    }
    await this.store.setStatus?.(accountId, "disconnected");
    this.emit("account", { id: accountId, status: "disconnected" });
    return { id: accountId, status: "disconnected" };
  }

  async remove(accountId) {
    await this.disconnect(accountId);
    await this.store.remove?.(accountId);
    this.emit("account", { id: accountId, status: "removed" });
    return { id: accountId, status: "removed" };
  }

  async list() {
    const records = await this.store.list();
    return records.map(({ id, label, enabled, status, createdAt }) => ({
      id, label, enabled: enabled !== false,
      status: this.runtimes.get(id)?.api ? "connected" : (status || "saved"),
      createdAt,
    }));
  }

  async getConfig(accountId) {
    const record = await this.store.get(accountId);
    if (!record) return null;
    return { accountId, config: await this.store.getConfig(accountId) };
  }

  async setConfig(accountId, config) {
    const record = await this.store.get(accountId);
    if (!record) throw new Error("Account not found.");
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new TypeError("config must be an object.");
    const allowed = new Set(["automationEnabled", "antiSpamEnabled", "moderationEnabled", "adminUserIds", "banatLines", "trafficLimitPerMinute"]);
    const current = await this.store.getConfig(accountId);
    const next = { ...current };
    for (const [key, value] of Object.entries(config)) {
      if (!allowed.has(key)) throw new TypeError("Unsupported account setting: " + key);
      if (["automationEnabled", "antiSpamEnabled", "moderationEnabled"].includes(key)) {
        if (typeof value !== "boolean") throw new TypeError(key + " must be boolean.");
        next[key] = value;
      } else if (key === "adminUserIds") {
        if (!Array.isArray(value) || value.length > 100 || value.some(id => !/^\d{6,20}$/.test(String(id)))) throw new TypeError("adminUserIds must contain up to 100 numeric Messenger IDs.");
        next[key] = [...new Set(value.map(String))];
      } else if (key === "banatLines") {
        if (!Array.isArray(value) || value.length > 500 || value.some(line => typeof line !== "string" || !line.trim() || line.length > 1500)) throw new TypeError("banatLines must contain up to 500 non-empty lines up to 1500 characters.");
        next[key] = value.map(line => line.trim());
      } else {
        const number = Number(value);
        if (!Number.isInteger(number) || number < 1 || number > 120) throw new TypeError("trafficLimitPerMinute must be an integer from 1 to 120.");
        next[key] = number;
      }
    }
    await this.store.setConfig(accountId, next);
    this.emit("config", { id: accountId });
    return { accountId, config: next };
  }

  async getStatus(accountId) {
    const records = await this.store.list();
    const record = records.find((item) => item.id === accountId);
    if (!record) return null;
    const runtime = this.runtimes.get(accountId);
    const status = runtime?.api ? "connected" : runtime?.connecting ? "connecting" : (record.status || "saved");
    return {
      id: record.id,
      label: record.label,
      enabled: record.enabled !== false,
      status,
      connected: Boolean(runtime?.api),
      connecting: Boolean(runtime?.connecting),
      reconnectScheduled: Boolean(runtime?.retryTimer),
      telemetryScope: "account-event-handler",
      metricsAvailable: true,
      eventsReceived: runtime?.eventsReceived || 0,
      messagesHandled: runtime?.messagesHandled || 0,
      handlerErrors: runtime?.handlerErrors || 0,
      lastEventAt: runtime?.lastEventAt || null,
      uptimeSeconds: runtime?.startedAt && runtime.api ? Math.floor((Date.now() - runtime.startedAt) / 1000) : 0,
      lastError: runtime?.lastError || null,
      createdAt: record.createdAt || null,
    };
  }

  getApi(accountId) {
    return this.runtimes.get(accountId)?.api || null;
  }

  // Shared send accounting covers automatic replies, live chat, broadcasts,
  // and direct dashboard sends for this process.
  _sendWindows = new Map();
  _lastSendAt = new Map();

  // All Bot B mutations are explicitly bound to the supplied account API.
  // These helpers intentionally never consult the legacy/global Messenger API.
  _callAccountApi(accountId, method, ...args) {
    const api = this.getApi(String(accountId));
    if (!api) return Promise.reject(Object.assign(new Error("This account is not connected."), { code: "ACCOUNT_NOT_CONNECTED" }));
    if (typeof api[method] !== "function") return Promise.reject(Object.assign(new Error("This account connector does not support " + method + "."), { code: "ACCOUNT_API_UNSUPPORTED" }));
    return new Promise((resolve, reject) => {
      let settled = false;
      const callback = (error, value) => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve(value);
      };
      try { api[method](...args, callback); }
      catch (error) { reject(error); }
    });
  }

  async sendMessage(accountId, api, message, threadID) {
    const id = String(accountId);
    const bound = this.getApi(id);
    if (!bound || bound !== api) throw Object.assign(new Error("Account API binding changed; refusing to send."), { code: "ACCOUNT_NOT_CONNECTED" });
    const record = await this.getConfig(id);
    if (!record) throw Object.assign(new Error("Account not found."), { code: "ACCOUNT_NOT_FOUND" });
    const rawLimit = Number(record.config?.trafficLimitPerMinute);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(120, rawLimit)) : 30;
    const now = Date.now();
    if (now - (this._lastSendAt.get(id) || 0) < 1000) {
      throw Object.assign(new Error("Bot B send pacing is active; retry shortly."), { code: "ACCOUNT_SEND_RATE_LIMITED" });
    }
    const recent = (this._sendWindows.get(id) || []).filter(at => now - at < 60000);
    if (recent.length >= limit) throw Object.assign(new Error("This account's traffic limit has been reached for the current minute."), { code: "ACCOUNT_SEND_RATE_LIMITED" });
    recent.push(now);
    this._sendWindows.set(id, recent);
    this._lastSendAt.set(id, now);
    try {
      return await this._callAccountApi(id, "sendMessage", message, String(threadID));
    } catch (error) {
      // Failed sends should not consume the account's traffic allowance.
      const current = this._sendWindows.get(id) || [];
      current.pop();
      this._sendWindows.set(id, current);
      if (this._lastSendAt.get(id) === now) this._lastSendAt.delete(id);
      throw error;
    }
  }

  async removeMember(accountId, api, userID, threadID) {
    const bound = this.getApi(String(accountId));
    if (!bound || bound !== api) throw Object.assign(new Error("Account API binding changed; refusing member removal."), { code: "ACCOUNT_NOT_CONNECTED" });
    return this._callAccountApi(String(accountId), "removeUserFromGroup", String(userID), String(threadID));
  }

  async shutdown() {
    this.stopping = true;
    await Promise.all([...this.runtimes.values()].map(async (runtime) => {
      if (runtime.retryTimer) clearTimeout(runtime.retryTimer);
      runtime.retryTimer = null;
      runtime.generation++;
      await this._closeRuntime(runtime);
    }));
    this.runtimes.clear();
  }
}

module.exports = { MultiAccountManager, ALLOWED_STATES };
