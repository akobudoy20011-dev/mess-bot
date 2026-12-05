"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDiscordRpgBridge } = require("../discordRpgBridge");
const { handleRpgCommand } = require("../rpg");

test("Discord RPG bridge reuses the Messenger router with isolated Discord IDs", async () => {
  let call;
  const bridge = createDiscordRpgBridge({
    db: { async setUserDisplayName(threadID, userID, name) {
      assert.equal(threadID, "discord:guild:77");
      assert.equal(userID, "discord:11");
      assert.equal(name, "Test Player");
    } },
    handleRpgCommand: async (api, event, text, originalText) => {
      call = { event, text, originalText };
      await api.sendMessage("RPG result", event.threadID);
      return true;
    },
    logger: { error() {} },
  });
  let response;
  await bridge({
    type: "rpg_command", request_id: "req-1", guild_id: "77",
    channel_id: "88", user_id: "11", display_name: "Test Player",
    target_user_id: "22", command: "ambush",
  }, payload => { response = payload; });

  assert.equal(call.event.threadID, "discord:guild:77");
  assert.equal(call.event.senderID, "discord:11");
  assert.equal(call.event.messageReply.senderID, "discord:22");
  assert.deepEqual(Object.keys(call.event.mentions), ["discord:22"]);
  assert.equal(call.text, "!rpg ambush");
  assert.deepEqual(response, {
    type: "rpg_response", request_id: "req-1",
    ok: true, handled: true, messages: ["RPG result"],
  });
});

test("Discord RPG bridge rejects empty commands and never calls the RPG router", async () => {
  let invoked = false;
  let response;
  const bridge = createDiscordRpgBridge({
    db: { async setUserDisplayName() {} },
    handleRpgCommand: async () => { invoked = true; },
    logger: { error() {} },
  });
  await bridge({
    type: "rpg_command", request_id: "req-2", guild_id: "77",
    channel_id: "88", user_id: "11", command: " ",
  }, payload => { response = payload; });
  assert.equal(invoked, false);
  assert.equal(response.ok, false);
  assert.match(response.error, /Enter an RPG command/);
});

test("Discord RPG bridge ignores unrelated runtime events", async () => {
  const bridge = createDiscordRpgBridge({
    db: { async setUserDisplayName() {} },
    handleRpgCommand: async () => { throw new Error("must not run"); },
  });
  assert.equal(await bridge({ type: "heartbeat" }, () => {}), false);
});

test("Discord bridge executes the real Messenger RPG help and class-list routes", async () => {
  const bridge = createDiscordRpgBridge({
    db: { async setUserDisplayName() {} },
    handleRpgCommand,
    logger: { error() {} },
  });
  for (const command of ["help", "class", "!help", "!rpg help"]) {
    let response;
    await bridge({
      type: "rpg_command", request_id: "real-" + command,
      guild_id: "77", channel_id: "88", user_id: "11",
      display_name: "Test Player", command,
    }, payload => { response = payload; });
    assert.equal(response.ok, true);
    assert.equal(response.handled, true);
    assert.ok(response.messages.length > 0);
    assert.match(response.messages.join(" "), command.includes("class") ? /CLASSES/ : /ECLIPSE/);
  }
});
