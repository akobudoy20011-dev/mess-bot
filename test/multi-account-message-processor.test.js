"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createAccountMessageProcessor } = require("../multiAccountMessageProcessor");

function harness(configs) {
  const writes = [];
  const warnings = new Map();
  const groupSettings = new Map();
  const bans = new Set();
  const pool = {
    async query(sql, params) {
      if (sql.startsWith("SELECT config")) return { rows: configs.has(params[0]) ? [{ config: configs.get(params[0]) }] : [] };
      if (sql.startsWith("INSERT INTO messenger_account_config")) {
        const config = JSON.parse(params[1]);
        configs.set(params[0], config);
        writes.push([params[0], config]);
        return { rows: [] };
      }
      if (sql.startsWith("SELECT 1 FROM eclipse_account_bans")) {
        return { rows: bans.has(params.join(":")) ? [{ one: 1 }] : [] };
      }
      if (sql.startsWith("SELECT settings FROM eclipse_account_group_state")) {
        const row = groupSettings.get(params[0] + ":" + params[1]);
        return { rows: row ? [{ settings: row }] : [] };
      }
      if (sql.startsWith("SELECT warned_at, count FROM eclipse_account_spam_warnings")) {
        const row = warnings.get(params.join(":"));
        return { rows: row ? [{ warned_at: row.warned_at, count: row.count }] : [] };
      }
      if (sql.startsWith("INSERT INTO eclipse_account_spam_warnings")) {
        const key = params.join(":");
        const row = warnings.get(key) || { count: 0 };
        row.count += 1; row.warned_at = new Date();
        warnings.set(key, row);
        return { rows: [] };
      }
      return { rows: [] };
    }
  };
  const manager = {
    async sendMessage(_accountId, api, text, threadID) {
      await new Promise((resolve, reject) => api.sendMessage(text, threadID, error => error ? reject(error) : resolve()));
    },
    async removeMember(_accountId, api, userID, threadID) {
      await new Promise((resolve, reject) => api.removeUserFromGroup(userID, threadID, error => error ? reject(error) : resolve()));
    }
  };
  return { processor: createAccountMessageProcessor({ manager, pool, logger: { warn() {} } }), writes, groupSettings, warnings, bans };
}

test("Bot B automation uses only its account config and its own API", async () => {
  const configs = new Map([
    ["a", { automationEnabled: false, banatLines: ["A only"] }],
    ["b", { automationEnabled: true, adminUserIds: [], banatLines: ["B only"] }]
  ]);
  const { processor } = harness(configs);
  const sentA = [], sentB = [];
  const apiA = { getCurrentUserID: () => "111111", sendMessage: (text, thread, cb) => { sentA.push([text, thread]); cb(null, {}); } };
  const apiB = { getCurrentUserID: () => "222222", sendMessage: (text, thread, cb) => { sentB.push([text, thread]); cb(null, {}); } };
  const event = { type: "message", threadID: "123456789", senderID: "333333", body: "hello", messageID: "m1" };
  assert.equal(await processor.handle({ accountId: "a", api: apiA, event }), false);
  assert.equal(await processor.handle({ accountId: "b", api: apiB, event }), true);
  assert.deepEqual(sentA, []);
  assert.deepEqual(sentB, [["B only", "123456789"]]);
});

test("Bot B admin commands only modify the addressed account settings", async () => {
  const configs = new Map([
    ["a", { automationEnabled: false, adminUserIds: ["333333"] }],
    ["b", { automationEnabled: false, adminUserIds: [] }]
  ]);
  const { processor, writes } = harness(configs);
  const sent = [];
  const api = { getCurrentUserID: () => "999999", sendMessage: (text, thread, cb) => { sent.push(text); cb(null, {}); } };
  const handled = await processor.handle({
    accountId: "a", api,
    event: { type: "message", threadID: "123456789", senderID: "333333", body: "/eclipse automation on", messageID: "m2" }
  });
  assert.equal(handled, true);
  assert.equal(configs.get("a").automationEnabled, true);
  assert.equal(configs.get("b").automationEnabled, false);
  assert.deepEqual(writes.map(item => item[0]), ["a"]);
  assert.match(sent[0], /enabled/);
});

test("Bot B ignores duplicate message IDs and never replies without explicit configuration", async () => {
  const configs = new Map([["b", { automationEnabled: true }]]);
  const { processor } = harness(configs);
  let sent = 0;
  const api = { getCurrentUserID: () => "999999", sendMessage: (_text, _thread, cb) => { sent++; cb(null, {}); } };
  const event = { type: "message", threadID: "123456789", senderID: "333333", body: "hello", messageID: "duplicate" };
  assert.equal(await processor.handle({ accountId: "b", api, event }), false);
  assert.equal(await processor.handle({ accountId: "b", api, event }), false);
  assert.equal(sent, 0);
});


test("Bot B anti-spam warning state is account-scoped and persists across repeated events", async () => {
  const configs = new Map([["b", { automationEnabled: false, antiSpamEnabled: true, adminUserIds: [] }]]);
  const { processor } = harness(configs);
  const sent = [];
  const api = { getCurrentUserID: () => "999999", sendMessage: (text, thread, cb) => { sent.push([text,thread]); cb(null, {}); } };
  for (let i=0;i<12;i++) {
    await processor.handle({accountId:"b",api,event:{type:"message",threadID:"123456789",senderID:"333333",body:"spam "+i,messageID:"spam-"+i}});
  }
  assert.equal(sent.length,1);
  assert.match(sent[0][0],/slow down/i);
});


test("a persisted group-level automation disable overrides account-level enablement", async () => {
  const configs = new Map([["b", { automationEnabled: true, banatLines: ["must not send"] }]]);
  const { processor, groupSettings } = harness(configs);
  groupSettings.set("b:123456789", { automationEnabled: false });
  let sent = 0;
  const api = { getCurrentUserID: () => "999999", sendMessage: (_text, _thread, cb) => { sent++; cb(null, {}); } };
  const handled = await processor.handle({accountId:"b",api,event:{type:"message",threadID:"123456789",senderID:"333333",body:"hello",messageID:"group-disabled"}});
  assert.equal(handled,false);
  assert.equal(sent,0);
});


test("repeat spam removal is account-scoped and requires verified non-admin membership", async () => {
  const configs = new Map([["b", { automationEnabled: false, antiSpamEnabled: true, moderationEnabled: true, adminUserIds: [] }]]);
  const { processor, warnings } = harness(configs);
  warnings.set("b:123456789:333333", {count:1,warned_at:new Date(Date.now()-180000)});
  const removals = [];
  const sent = [];
  const api = {
    getCurrentUserID: () => "999999",
    getThreadInfo: (_thread, cb) => cb(null,{participantIDs:["333333"],adminIDs:["999999"]}),
    removeUserFromGroup: (userID,threadID,cb) => { removals.push([userID,threadID]); cb(null,{}); },
    sendMessage: (text,thread,cb) => { sent.push([text,thread]); cb(null,{}); }
  };
  for (let i=0;i<10;i++) {
    await processor.handle({accountId:"b",api,event:{type:"message",threadID:"123456789",senderID:"333333",body:"repeat "+i,messageID:"repeat-"+i}});
  }
  assert.deepEqual(removals,[["333333","123456789"]]);
  assert.equal(sent.length,0);
});


test("Bot B removes a locally banned user who rejoins, using only that account API", async () => {
  const configs = new Map([["b", { automationEnabled: false, adminUserIds: [] }]]);
  const { processor, bans } = harness(configs);
  bans.add("b:123456789:333333");
  const removed = [];
  const api = {
    getCurrentUserID: () => "999999",
    removeUserFromGroup: (userID,threadID,cb) => { removed.push([userID,threadID]); cb(null,{}); }
  };
  const handled = await processor.handle({
    accountId:"b", api,
    event:{type:"event",logMessageType:"log:subscribe",threadID:"123456789",logMessageData:{addedParticipants:[{userFbId:"333333"}]}}
  });
  assert.equal(handled,true);
  assert.deepEqual(removed,[["333333","123456789"]]);
});


test("Bot B repeat-spam escalation removes only a verified non-admin through the selected account API", async () => {
  const configs = new Map([["b", { automationEnabled: false, antiSpamEnabled: true, moderationEnabled: true, adminUserIds: [] }]]);
  const { processor, warnings } = harness(configs);
  warnings.set("b:123456789:333333", { count: 2, warned_at: new Date(Date.now() - 180000) });
  const removed = [];
  const api = {
    accountId: "b",
    getCurrentUserID: () => "222222",
    sendMessage: (_text, _thread, cb) => cb(null, {}),
    getThreadInfo: (_thread, cb) => cb(null, { participantIDs: ["333333", "222222"], adminIDs: ["222222"] }),
    removeUserFromGroup: (userID, threadID, cb) => { removed.push([userID, threadID]); cb(null, {}); }
  };
  for (let i = 0; i < 10; i++) {
    await processor.handle({ accountId: "b", api, event: { type: "message", threadID: "123456789", senderID: "333333", body: "spam " + i, messageID: "escalation-" + i } });
  }
  assert.deepEqual(removed, [["333333", "123456789"]]);
});

test("Bot B repeat-spam escalation fails closed when admin roles are unavailable", async () => {
  const configs = new Map([["b", { automationEnabled: false, antiSpamEnabled: true, moderationEnabled: true, adminUserIds: [] }]]);
  const { processor, warnings } = harness(configs);
  warnings.set("b:123456789:333333", { count: 2, warned_at: new Date(Date.now() - 180000) });
  let removed = 0;
  const api = {
    accountId: "b",
    getCurrentUserID: () => "222222",
    sendMessage: (_text, _thread, cb) => cb(null, {}),
    getThreadInfo: (_thread, cb) => cb(null, { participantIDs: ["333333"] }),
    removeUserFromGroup: (_userID, _thread, cb) => { removed++; cb(null, {}); }
  };
  for (let i = 0; i < 10; i++) {
    await processor.handle({ accountId: "b", api, event: { type: "message", threadID: "123456789", senderID: "333333", body: "spam " + i, messageID: "unsafe-escalation-" + i } });
  }
  assert.equal(removed, 0);
});
