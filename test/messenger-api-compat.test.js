"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  sendGroupMessage,
  editMessage,
  setMessageReaction,
  setMessageReactionMqtt,
  setGroupTitle,
  changeNickname,
  changeGroupImage,
  canChangeGroupImage,
  changeGroupMember,
  changeGroupAdminStatus,
} = require("../messengerApiCompat");

function trafficProxy(methods) {
  return new Proxy({ __eclipseTrafficProxy: true, ...methods }, {
    get(target, property) {
      if (property === "__eclipseTrafficProxy") return true;
      return target[property];
    },
  });
}

test("raw ws3-fca 3.5.2 group send uses Promise signature and isSingleUser=false", async () => {
  let args;
  const api = { sendMessage: (...values) => { args = values; return Promise.resolve({ messageID: "m1" }); } };
  const result = await sendGroupMessage(api, "hello", "123456789");
  assert.deepEqual(args, ["hello", "123456789", undefined, false]);
  assert.equal(result.messageID, "m1");
});

test("Traffic Governor send uses its callback bridge and preserves reply ID", async () => {
  let args;
  const api = trafficProxy({
    sendMessage: (...values) => {
      args = values;
      values[2](null, { messageID: "m2" });
      return true;
    },
  });
  const result = await sendGroupMessage(api, "reply", "123456789", { replyToMessageID: "parent" });
  assert.equal(args[2] instanceof Function, true);
  assert.equal(args[3], "parent");
  assert.equal(args[4], true);
  assert.equal(result.messageID, "m2");
});

test("callback and Promise double settlement is ignored", async () => {
  const api = trafficProxy({
    editMessage: (_text, _id, callback) => {
      callback(null, { ok: true });
      return Promise.resolve({ ok: false });
    },
  });
  const result = await editMessage(api, "edited", "m3");
  assert.deepEqual(result, { ok: true });
});

test("raw reaction methods use 3.5.2 Promise signatures", async () => {
  const calls = [];
  const api = {
    setMessageReaction: (...args) => { calls.push(["standard", ...args]); return Promise.resolve(true); },
    setMessageReactionMqtt: (...args) => { calls.push(["mqtt", ...args]); return Promise.resolve(true); },
  };
  await setMessageReaction(api, "😂", "m4");
  const published = await setMessageReactionMqtt(api, "😂", "m5", "thread5");
  assert.deepEqual(calls, [
    ["standard", "😂", "m4"],
    ["mqtt", "😂", "m5", "thread5"],
  ]);
  assert.deepEqual(published, { published: true, acknowledged: false, transport: "mqtt" });
});

test("raw Promise rejection is propagated", async () => {
  const api = { sendMessage: () => Promise.reject(new Error("send failed")) };
  await assert.rejects(sendGroupMessage(api, "hello", "123456789"), /send failed/);
});

test("ws3-fca 3.5.2 group-name and nickname aliases are used", async () => {
  const calls = [];
  const api = {
    gcname: async (title, threadID) => { calls.push(["gcname", title, threadID]); },
    nickname: async (nickname, threadID, participantID) => { calls.push(["nickname", nickname, threadID, participantID]); },
  };
  await setGroupTitle(api, "Locked name", "thread-1");
  await changeNickname(api, "Locked nickname", "thread-1", "user-1");
  assert.deepEqual(calls, [
    ["gcname", "Locked name", "thread-1"],
    ["nickname", "Locked nickname", "thread-1", "user-1"],
  ]);
});

test("group photo compatibility uploads then applies the returned image ID", async () => {
  const calls = [];
  const api = {
    ctx: { jar: {}, userID: "bot-1" },
    defaultFuncs: {
      async postFormData(url, jar, form, query, ctx) {
        calls.push({ kind: "upload", url, jar, form, query, ctx });
        return { statusCode: 200, body: { payload: { metadata: [{ image_id: "image-77" }] } } };
      },
      async post(url, jar, form, ctx) {
        calls.push({ kind: "apply", url, jar, form, ctx });
        return { statusCode: 200, body: { payload: { ok: true } } };
      },
    },
  };
  const { Readable } = require("node:stream");
  assert.equal(canChangeGroupImage(api), true);
  const result = await changeGroupImage(api, Readable.from(Buffer.from("image")), "thread-9");
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://upload.facebook.com/ajax/mercury/upload.php");
  assert.equal(calls[0].form.images_only, "true");
  assert.equal(calls[1].url, "https://www.facebook.com/messaging/set_thread_image/");
  assert.deepEqual(calls[1].form, { thread_image_id: "image-77", thread_id: "thread-9" });
});

test("group photo compatibility rejects failed upload responses", async () => {
  const api = {
    ctx: { jar: {}, userID: "bot-1" },
    defaultFuncs: {
      async postFormData() { return { statusCode: 200, body: { error: 1357001 } }; },
      async post() { throw new Error("must not update after failed upload"); },
    },
  };
  const { Readable } = require("node:stream");
  await assert.rejects(
    changeGroupImage(api, Readable.from(Buffer.from("image")), "thread-9"),
    /Group photo upload rejected by Messenger/
  );
});


test("raw ws3-fca 3.5.2 MQTT reaction is treated as synchronous publish, not callback completion", async () => {
  let args;
  const api = {
    setMessageReactionMqtt: (...values) => { args = values; }
  };
  const result = await setMessageReactionMqtt(api, "❤️", "message-1", "thread-1");
  assert.deepEqual(args, ["❤️", "message-1", "thread-1"]);
  assert.deepEqual(result, { published: true, acknowledged: false, transport: "mqtt" });
});

test("raw MQTT reaction publish errors are propagated", async () => {
  const api = {
    setMessageReactionMqtt: () => { throw new Error("Not connected to MQTT"); }
  };
  await assert.rejects(
    setMessageReactionMqtt(api, "😂", "message-2", "thread-2"),
    /Not connected to MQTT/
  );
});


test("ws3-fca 3.5.2 gcmember adapter adds and removes members using the current signature", async () => {
  const calls = [];
  const api = {
    gcmember: async (...args) => {
      calls.push(args);
      return { type: "gc_member_update", action: args[0], threadID: args[2] };
    }
  };
  await changeGroupMember(api, "add", "user-1", "thread-1");
  await changeGroupMember(api, "remove", "user-2", "thread-1");
  assert.deepEqual(calls, [
    ["add", "user-1", "thread-1"],
    ["remove", "user-2", "thread-1"]
  ]);
});

test("ws3-fca gcmember adapter turns error_gc result objects into actionable failures", async () => {
  const api = {
    gcmember: async () => ({ type: "error_gc", error: "Not connected to MQTT" })
  };
  await assert.rejects(
    changeGroupMember(api, "remove", "user-1", "thread-1"),
    /Not connected to MQTT/
  );
});


test("gcmember adapter times out when Messenger never settles the request", async () => {
  const api = { gcmember: () => new Promise(() => {}) };
  await assert.rejects(
    changeGroupMember(api, "remove", "user-3", "thread-3", { timeoutMs: 5 }),
    /group membership request timed out/
  );
});


test("gcrule adapter verifies demotion and promotion against fresh group info", async () => {
  const admins = new Set(["admin-1", "admin-2"]);
  const calls = [];
  const api = {
    gcrule: async (action, userID, threadID) => {
      calls.push([action, userID, threadID]);
      if (action === "admin") admins.add(userID);
      else admins.delete(userID);
      return { type: "gc_rule_update", action };
    },
    getThreadInfo: (_threadID, callback) => callback(null, {
      isGroup: true, adminIDs: [...admins].map(id => ({ id })),
    }),
  };
  const demoted = await changeGroupAdminStatus(api, "demote", "admin-2", "group-1", { intervalMs: 0 });
  const promoted = await changeGroupAdminStatus(api, "promote", "member-3", "group-1", { intervalMs: 0 });
  assert.equal(demoted.verified, true);
  assert.equal(promoted.verified, true);
  assert.deepEqual(calls, [["unadmin", "admin-2", "group-1"], ["admin", "member-3", "group-1"]]);
});

test("gcrule adapter rejects error_gc_rule payloads", async () => {
  const api = {
    gcrule: async () => ({ type: "error_gc_rule", error: "User is not an admin." }),
    getThreadInfo: (_id, callback) => callback(null, { adminIDs: [] }),
  };
  await assert.rejects(changeGroupAdminStatus(api, "demote", "member-1", "group-1"), /User is not an admin/);
});

test("gcrule adapter refuses success when fresh adminIDs never confirm the change", async () => {
  const api = {
    gcrule: async () => ({ type: "gc_rule_update" }),
    getThreadInfo: (_id, callback) => callback(null, { adminIDs: [{ id: "admin-1" }] }),
  };
  await assert.rejects(
    changeGroupAdminStatus(api, "demote", "admin-1", "group-1", { attempts: 2, intervalMs: 0 }),
    /did not confirm admin demotion/
  );
});

test("gcrule adapter reports a missing role API explicitly", async () => {
  await assert.rejects(changeGroupAdminStatus({}, "demote", "admin-1", "group-1"), /gcrule group-admin API/);
});


test("legacy adapter maps old group membership and admin APIs to current helpers", async () => {
  const { createWs3FcaLegacyApiAdapter } = require("../ws3FcaLegacyApiAdapter");
  const calls = [];
  const admins = new Set();
  const api = createWs3FcaLegacyApiAdapter({
    sendMessage: () => Promise.resolve({ ok: true }),
    addUserToGroup: async (id, threadID) => { calls.push(["add", id, threadID]); },
    removeUserFromGroup: async (id, threadID) => { calls.push(["remove", id, threadID]); },
    changeAdminStatus: async (threadID, ids, status) => {
      calls.push(["admin", threadID, ids, status]);
      for (const id of ids) status ? admins.add(id) : admins.delete(id);
    },
    getThreadInfo: async threadID => ({ threadID, adminIDs: Array.from(admins).map(id => ({ id })) }),
  });

  const added = await changeGroupMember(api, "add", ["u1", "u2"], "g1");
  const removed = await changeGroupMember(api, "remove", ["u1", "u2"], "g1");
  const promoted = await changeGroupAdminStatus(api, "promote", "u3", "g1", { attempts: 1, intervalMs: 0 });
  const demoted = await changeGroupAdminStatus(api, "demote", "u3", "g1", { attempts: 1, intervalMs: 0 });

  assert.deepEqual(added.userIDs, ["u1", "u2"]);
  assert.deepEqual(removed.userIDs, ["u1", "u2"]);
  assert.equal(promoted.verified, true);
  assert.equal(demoted.verified, true);
  assert.deepEqual(calls, [
    ["add", "u1", "g1"],
    ["add", "u2", "g1"],
    ["remove", "u1", "g1"],
    ["remove", "u2", "g1"],
    ["admin", "g1", ["u3"], true],
    ["admin", "g1", ["u3"], false],
  ]);
});


test("legacy 2.0.1 API adapter maps current send signature to legacy isGroup semantics", async () => {
  const { createWs3FcaLegacyApiAdapter } = require("../ws3FcaLegacyApiAdapter");
  const calls = [];
  const raw = {
    sendMessage: (...args) => {
      calls.push(args);
      return Promise.resolve({ messageID: "legacy-send" });
    },
    getThreadInfo() { return this === raw ? "bound" : "unbound"; },
  };
  const api = createWs3FcaLegacyApiAdapter(raw);
  const group = await api.sendMessage("hello group", "group-1", "reply-1", false);
  const direct = await api.sendMessage("hello user", "user-1", undefined, true);
  assert.equal(api.__eclipseFcaEngineVersion, "2.0.1");
  assert.deepEqual(group, { messageID: "legacy-send" });
  assert.deepEqual(direct, { messageID: "legacy-send" });
  assert.deepEqual(calls, [
    ["hello group", "group-1", undefined, "reply-1", true],
    ["hello user", "user-1", undefined, undefined, false],
  ]);
  assert.equal(api.getThreadInfo(), "bound");
});

test("legacy HTTP title and nickname APIs do not require an MQTT listener", async () => {
  const { createWs3FcaLegacyApiAdapter } = require("../ws3FcaLegacyApiAdapter");
  const api = createWs3FcaLegacyApiAdapter({
    sendMessage: () => Promise.resolve(true),
    setTitle: async (title, threadID) => ({ title, threadID }),
    changeNickname: async (nickname, threadID, participantID) => ({ nickname, threadID, participantID }),
  });
  await setGroupTitle(api, "Legacy title", "group-2");
  await changeNickname(api, "Legacy nick", "group-2", "user-2");
});


test("legacy ws3-fca 2.0.1 callback APIs settle group add, kick, promote and demote", async () => {
  const { createWs3FcaLegacyApiAdapter } = require("../ws3FcaLegacyApiAdapter");
  const calls = [];
  const admins = new Set(["admin-1"]);
  const api = createWs3FcaLegacyApiAdapter({
    sendMessage: () => Promise.resolve({ ok: true }),
    addUserToGroup: (id, threadID, callback) => {
      calls.push(["add", id, threadID]);
      setImmediate(() => callback(null, { ok: true }));
    },
    removeUserFromGroup: (id, threadID, callback) => {
      calls.push(["remove", id, threadID]);
      setImmediate(() => callback(null, { ok: true }));
    },
    changeAdminStatus: (threadID, ids, status, callback) => {
      calls.push(["admin", threadID, ids, status]);
      for (const id of ids) status ? admins.add(id) : admins.delete(id);
      setImmediate(() => callback(null, { ok: true }));
    },
    getThreadInfo: async threadID => ({
      threadID, adminIDs: [...admins].map(id => ({ id })),
    }),
  });

  await changeGroupMember(api, "add", ["u1", "u2"], "g1");
  await changeGroupMember(api, "remove", ["u1", "u2"], "g1");
  const promoted = await changeGroupAdminStatus(api, "promote", "u3", "g1", { attempts: 1, intervalMs: 0 });
  const demoted = await changeGroupAdminStatus(api, "demote", "u3", "g1", { attempts: 1, intervalMs: 0 });

  assert.equal(promoted.verified, true);
  assert.equal(demoted.verified, true);
  assert.deepEqual(calls, [
    ["add", "u1", "g1"],
    ["add", "u2", "g1"],
    ["remove", "u1", "g1"],
    ["remove", "u2", "g1"],
    ["admin", "g1", ["u3"], true],
    ["admin", "g1", ["u3"], false],
  ]);
});

test("legacy ws3-fca 2.0.1 reaction callbacks work with shared reaction helpers", async () => {
  const { createWs3FcaLegacyApiAdapter } = require("../ws3FcaLegacyApiAdapter");
  const calls = [];
  const api = createWs3FcaLegacyApiAdapter({
    sendMessage: () => Promise.resolve(true),
    setMessageReaction: (reaction, messageID, callback) => {
      calls.push(["reaction", reaction, messageID]);
      setImmediate(() => callback(null, { ok: true }));
    },
    setMessageReactionMqtt: (reaction, messageID, threadID, callback) => {
      calls.push(["mqtt", reaction, messageID, threadID]);
      setImmediate(() => callback(null, { ok: true }));
    },
  });

  await setMessageReaction(api, "😂", "message-1");
  const mqtt = await setMessageReactionMqtt(api, "😂", "message-2", "group-1");
  assert.equal(mqtt.acknowledged, true);
  assert.deepEqual(calls, [
    ["reaction", "😂", "message-1"],
    ["mqtt", "😂", "message-2", "group-1"],
  ]);
});


test("legacy callback adapter waits for callbacks even when the API uses rest arguments", async () => {
  const { invokeLegacy } = require("../ws3FcaLegacyApiAdapter");
  let callbackCompleted = false;
  const api = {
    callbackOnly: (...args) => {
      const callback = args[args.length - 1];
      setTimeout(() => {
        callbackCompleted = true;
        callback(null, { ok: true });
      }, 15);
    },
  };
  const result = await invokeLegacy(api, "callbackOnly", [], 250);
  assert.equal(callbackCompleted, true);
  assert.deepEqual(result, { ok: true });
});

test("legacy callback adapter times out instead of falsely succeeding when callback never arrives", async () => {
  const { invokeLegacy } = require("../ws3FcaLegacyApiAdapter");
  const api = { callbackOnly: (..._args) => undefined };
  await assert.rejects(
    invokeLegacy(api, "callbackOnly", [], 10),
    /ws3-fca@2.0.1 API timed out: callbackOnly/
  );
});

test("legacy callback adapter propagates callback errors", async () => {
  const { invokeLegacy } = require("../ws3FcaLegacyApiAdapter");
  const api = {
    callbackOnly: (...args) => args[args.length - 1](new Error("Messenger rejected operation")),
  };
  await assert.rejects(
    invokeLegacy(api, "callbackOnly", [], 100),
    /Messenger rejected operation/
  );
});


test("legacy ws3-fca 2.0.1 typing indicator callbacks expose a Promise contract", async () => {
  const { createWs3FcaLegacyApiAdapter } = require("../ws3FcaLegacyApiAdapter");
  const calls = [];
  const api = createWs3FcaLegacyApiAdapter({
    sendMessage: () => Promise.resolve(true),
    sendTypingIndicator: (active, threadID, callback) => {
      calls.push([active, threadID]);
      setImmediate(() => callback(null, { ok: true }));
    },
  });
  const result = await api.sendTypingIndicator(true, "group-typing");
  assert.deepEqual(result, { ok: true });
  await new Promise((resolve, reject) => {
    api.sendTypingIndicator(false, "group-typing", error => error ? reject(error) : resolve());
  });
  assert.deepEqual(calls, [[true, "group-typing"], [false, "group-typing"]]);
});
