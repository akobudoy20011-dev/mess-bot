"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { MultiAccountManager } = require("../multiAccountManager");
const { MultiAccountSessionStore, encryptSession, decryptSession } = require("../multiAccountSessionStore");

const key = crypto.randomBytes(32);
const sampleSession = [{ key: "c_user", value: "test-user", domain: ".facebook.com" }];

test("session encryption round-trips and ciphertext does not expose cookies", () => {
  const encrypted = encryptSession(sampleSession, key);
  assert.deepEqual(decryptSession(encrypted, key), sampleSession);
  assert.equal(JSON.stringify(encrypted).includes("test-user"), false);
  assert.throws(() => decryptSession(encrypted, crypto.randomBytes(32)));
});

test("session store requires a 32-byte external encryption key", () => {
  assert.throws(() => new MultiAccountSessionStore({ pool: { query: async () => ({ rows: [] }) }, encryptionKey: "too-short" }), /32 bytes/);
});

test("account runtimes connect and route events independently", async () => {
  const records = new Map();
  const sessions = new Map();
  const store = {
    async save(record, session) { records.set(record.id, { ...record }); sessions.set(record.id, session); },
    async list() { return [...records.values()]; },
    async get(id) { return records.get(id) || null; },
    async getSession(id) { return sessions.get(id) || null; },
    async getConfig(id) { return id === "b" ? { trafficLimitPerMinute: 1 } : {}; },
    async setConfig() {},
    async setStatus(id, status) { if (records.has(id)) records.get(id).status = status; },
    async remove(id) { records.delete(id); sessions.delete(id); },
  };
  const delivered = [];
  const connectors = new Map();
  const manager = new MultiAccountManager({
    store,
    logger: { error() {}, warn() {} },
    connector: async ({ account, onEvent, onState }) => {
      const api = {
        accountId: account.id,
        sendMessage(message, threadID, callback) { delivered.push({ type: "send", accountId: account.id, message, threadID }); callback(null, { messageID: account.id + "-sent" }); },
        removeUserFromGroup(userID, threadID, callback) { delivered.push({ type: "remove", accountId: account.id, userID, threadID }); callback(null, true); },
      };
      connectors.set(account.id, { api, onEvent, onState });
      if (account.id === "a") onEvent({ body: "early A" });
      return { api, close: async () => {} };
    },
    onMessage: async (ctx) => delivered.push({ accountId: ctx.accountId, apiId: ctx.api.accountId, event: ctx.event }),
  });

  await manager.add({ accountId: "a", label: "Account A", session: sampleSession });
  await manager.add({ accountId: "b", label: "Account B", session: sampleSession });
  await Promise.all([manager.connect("a"), manager.connect("b")]);

  connectors.get("a").onEvent({ body: "from A" });
  connectors.get("b").onEvent({ body: "from B" });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(manager.getApi("a").accountId, "a");
  assert.equal(manager.getApi("b").accountId, "b");
  await manager.sendMessage("b", manager.getApi("b"), "only B", "thread-b");
  await assert.rejects(manager.sendMessage("b", manager.getApi("b"), "over limit", "thread-b"), error => error.code === "ACCOUNT_SEND_RATE_LIMITED");
  await manager.removeMember("b", manager.getApi("b"), "123456", "thread-b");
  assert.deepEqual(delivered.filter(item => item.type).map(({type,accountId})=>[type,accountId]), [["send","b"],["remove","b"]]);
  await assert.rejects(manager.sendMessage("a", manager.getApi("b"), "cross-account", "thread-a"), /binding changed/);
  assert.deepEqual(delivered.filter(item => item.event).map((item) => [item.accountId, item.apiId, item.event.body]), [
    ["a", "a", "early A"],
    ["a", "a", "from A"],
    ["b", "b", "from B"],
  ]);

  await manager.disconnect("a");
  assert.equal(manager.getApi("a"), null);
  assert.equal(manager.getApi("b").accountId, "b");
  await manager.shutdown();
});

test("rejected session is marked for re-authentication without infinite retry", async () => {
  const record = { id: "x", label: "X", enabled: true, status: "saved" };
  const store = {
    async save() {}, async list() { return [record]; }, async get() { return record; },
    async getSession() { return sampleSession; }, async setStatus(_id, status) { record.status = status; },
  };
  const manager = new MultiAccountManager({
    store,
    logger: { error() {}, warn() {} },
    connector: async () => { throw Object.assign(new Error("expired session"), { code: "SESSION_REJECTED" }); },
    onMessage: async () => {},
  });
  await assert.rejects(manager.connect("x"), /expired session/);
  assert.equal(record.status, "needs_reauth");
  assert.equal(manager.runtimes.get("x").retryTimer, null);
  await manager.shutdown();
});

test("account settings validate values and persist independently", async () => {
  const records = new Map([
    ["a", { id: "a", label: "A", enabled: true }],
    ["b", { id: "b", label: "B", enabled: true }],
  ]);
  const configs = new Map([["a", {}], ["b", {}]]);
  const store = {
    async list() { return [...records.values()]; },
    async save(record) { records.set(record.id, { ...record }); },
    async get(id) { return records.get(id) || null; },
    async getSession() { return sampleSession; },
    async getConfig(id) { return { ...(configs.get(id) || {}) }; },
    async setConfig(id, config) { configs.set(id, { ...config }); },
  };
  const manager = new MultiAccountManager({
    store,
    connector: async () => { throw new Error("not used"); },
    onMessage: async () => {},
    logger: { error() {}, warn() {} },
  });

  await manager.setConfig("a", { automationEnabled: false, trafficLimitPerMinute: 12 });
  assert.deepEqual((await manager.getConfig("a")).config, {
    automationEnabled: false,
    trafficLimitPerMinute: 12,
  });
  assert.deepEqual((await manager.getConfig("b")).config, {});
  await assert.rejects(manager.setConfig("a", { trafficLimitPerMinute: 121 }), /integer from 1 to 120/);
  await manager.setConfig("a", { antiSpamEnabled: true, moderationEnabled: false, adminUserIds: ["123456"], banatLines: ["line one"] });
  assert.deepEqual((await manager.getConfig("a")).config, {
    automationEnabled: false,
    trafficLimitPerMinute: 12,
    antiSpamEnabled: true,
    moderationEnabled: false,
    adminUserIds: ["123456"],
    banatLines: ["line one"],
  });
  await assert.rejects(manager.setConfig("a", { adminUserIds: ["bad-id"] }), /numeric Messenger IDs/);
  await assert.rejects(manager.setConfig("a", { unknownSetting: false }), /Unsupported account setting/);
  await assert.rejects(manager.setConfig("missing", { automationEnabled: true }), /not found/i);
  await manager.shutdown();
});

test("early session rejection clears the connecting latch", async () => {
  const record = { id: "early", label: "Early", enabled: true, status: "saved" };
  const store = {
    async save() {}, async list() { return [record]; }, async get() { return record; },
    async getSession() { return sampleSession; }, async setStatus(_id, status) { record.status = status; },
  };
  const manager = new MultiAccountManager({
    store,
    logger: { error() {}, warn() {} },
    connector: async ({ onState }) => {
      onState("session_rejected", Object.assign(new Error("expired"), { code: "SESSION_REJECTED" }));
      return { api: {}, close: async () => {} };
    },
    onMessage: async () => {},
  });
  const result = await manager.connect("early");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result.status, "superseded");
  assert.equal(manager.runtimes.get("early").connecting, false);
  assert.equal(record.status, "needs_reauth");
  await assert.rejects(manager.connect("early"), (error) => error.code === "SESSION_REJECTED");
  await manager.shutdown();
});

test("early disconnect cannot be overwritten by a late connector result", async () => {
  const record = { id: "disconnect-race", label: "Race", enabled: true, status: "saved" };
  const store = {
    async save() {}, async list() { return [record]; }, async get() { return record; },
    async getSession() { return sampleSession; }, async setStatus(_id, status) { record.status = status; },
  };
  const manager = new MultiAccountManager({
    store,
    logger: { error() {}, warn() {} },
    connector: async ({ onState }) => {
      onState("disconnected", new Error("socket closed during connect"));
      return { api: { accountId: "late-api" }, close: async () => {} };
    },
    onMessage: async () => {},
  });
  const result = await manager.connect("disconnect-race");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result.status, "superseded");
  assert.equal(manager.getApi("disconnect-race"), null);
  assert.equal(manager.runtimes.get("disconnect-race").connecting, false);
  assert.equal(record.status, "disconnected");
  await manager.shutdown();
});



test("explicitly skipped account events are not counted as handled", async () => {
  const record = { id: "skipped", label: "Skipped", enabled: true, status: "saved" };
  let emitEvent;
  const store = {
    async save() {}, async list() { return [record]; }, async get() { return record; },
    async getSession() { return sampleSession; }, async setStatus(_id, status) { record.status = status; },
  };
  const manager = new MultiAccountManager({
    store,
    logger: { error() {}, warn() {} },
    connector: async ({ onEvent }) => {
      emitEvent = onEvent;
      return { api: { accountId: "skipped-api" }, close: async () => {} };
    },
    onMessage: async () => false,
  });
  await manager.connect("skipped");
  emitEvent({ type: "message", threadID: "123456789" });
  await new Promise((resolve) => setImmediate(resolve));
  const runtime = manager.runtimes.get("skipped");
  assert.equal(runtime.eventsReceived, 1);
  assert.equal(runtime.messagesHandled, 0);
  assert.equal(runtime.handlerErrors, 0);
  await manager.shutdown();
});


test("buffered account events that are explicitly skipped are not counted as handled", async () => {
  const record = { id: "buffered-skip", label: "Buffered", enabled: true, status: "saved" };
  const store = {
    async save() {}, async list() { return [record]; }, async get() { return record; },
    async getSession() { return sampleSession; }, async setStatus(_id, status) { record.status = status; },
  };
  const manager = new MultiAccountManager({
    store,
    logger: { error() {}, warn() {} },
    connector: async ({ onEvent }) => {
      onEvent({ type: "message", threadID: "123456789", senderID: "333333" });
      return { api: { accountId: "buffered-skip" }, close: async () => {} };
    },
    onMessage: async () => false,
  });
  await manager.connect("buffered-skip");
  await new Promise(resolve => setImmediate(resolve));
  const runtime = manager.runtimes.get("buffered-skip");
  assert.equal(runtime.eventsReceived, 1);
  assert.equal(runtime.messagesHandled, 0);
  assert.equal(runtime.handlerErrors, 0);
  await manager.shutdown();
});
