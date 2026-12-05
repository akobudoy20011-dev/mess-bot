"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDiscordRpgBridge } = require("../discordRpgBridge");
const { handleRpgCommand } = require("../rpg");
const { scoreBanatAddressContext } = require("../triggers");

const defaultHandlers = {
  handleRpgCommand: async () => false,
  handleRpgCharacterMessage: async () => false,
  matchesRpgCharacterCommand: () => false,
  handleLoveQuestCommand: async () => false,
  isSpecialPlayer: () => false,
  isEclipseAdmin: () => false,
  discoverLoveQuest: async () => false,
};

test("Discord RPG bridge reuses the Messenger router with isolated Discord IDs", async () => {
  let call;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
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
    ok: true, handled: true, ephemeral: false, messages: ["RPG result"],
  });
});

test("Discord RPG bridge rejects empty commands and never calls the RPG router", async () => {
  let invoked = false;
  let response;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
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

test("Discord Jaiden bridge routes target management to the lifecycle runtime", async () => {
  let command;
  const runtime = {
    async handleCommand(event, sendToChild) {
      command = event;
      sendToChild({ type: "jaiden_response", request_id: event.request_id, ok: true, message: "Target added." });
      return true;
    },
    async onMessage(event) { command = event; return true; },
    async start() { command = { type: "start" }; },
    stop() { command = { type: "stop" }; },
  };
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    jaidenRuntime: runtime,
    logger: { warn() {}, error() {} },
  });
  let response;
  const event = {
    type: "jaiden_command", request_id: "jaiden-1",
    guild_id: "77", channel_id: "88", user_id: "99",
    target_id: "111111111111111111", target_name: "Target One",
    action: "add", context: "insult",
  };
  await bridge(event, payload => { response = payload; });
  assert.deepEqual(command, event);
  assert.equal(response.message, "Target added.");
  await bridge({ type: "jaiden_message", guild_id: "77", channel_id: "88", user_id: "11", message: "hello" }, () => {});
  assert.equal(command.type, "jaiden_message");
  await bridge({ type: "ready" }, () => {});
  assert.equal(command.type, "start");
  await bridge({ type: "shutdown" }, () => {});
  assert.equal(command.type, "stop");
});

test("Discord active AI sessions answer ordinary authorized channel messages", async () => {
  let call;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    getTriggerReply: async () => null,
    handleAiMessage: async (api, event, text) => {
      call = { threadID: event.threadID, senderID: event.senderID, text };
      await api.sendMessage("Active AI conversation reply.", event.threadID, () => {});
      return true;
    },
    logger: { warn() {}, error() {} },
  });
  let response;
  await bridge({
    type: "banat_incoming_message", request_id: "ai-message-1",
    guild_id: "77", channel_id: "88", user_id: "11",
    display_name: "Test Player", message: "hello again",
  }, payload => { response = payload; });
  assert.deepEqual(call, {
    threadID: "discord:guild:77:channel:88",
    senderID: "discord:11",
    text: "hello again",
  });
  assert.equal(response.message, "Active AI conversation reply.");
});


test("Discord Jaiden target mode ignores non-target speakers while enabled", async () => {
  let triggerCalled = false;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: {
      async setUserDisplayName() {},
      async getBanatThreadTarget() {
        return { target_user_id: "discord:11", target_name: "Target One" };
      },
    },
    getTriggerReply: async () => { triggerCalled = true; return "should not send"; },
    scoreBanatAddressContext: () => { throw new Error("ambient scorer must not run"); },
    getBanatConversationReply: async () => "should not run",
    jaidenRuntime: {
      async isEnabled() { return true; },
      async handleCommand() { return true; },
      async onMessage() { return true; },
      async start() {},
      stop() {},
    },
    logger: { warn() {}, error() {} },
  });
  let response;
  await bridge({
    type: "banat_incoming_message", request_id: "non-target-message",
    guild_id: "77", channel_id: "88", user_id: "22",
    display_name: "Other Member", message: "hello",
  }, payload => { response = payload; });
  assert.equal(triggerCalled, false);
  assert.equal(response.message, "");
});


test("Discord selected Jaiden target uses the Messenger Jaiden pool and persisted reply queue", async () => {
  let triggerOptions;
  let queued;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: {
      async setUserDisplayName() {},
      async getBanatThreadTarget(threadId) {
        assert.equal(threadId, "discord:guild:77:channel:88");
        return {
          target_user_id: "discord:11",
          target_name: "Target One",
          jaiden_interval_seconds: 9,
          jaiden_typing_enabled: false,
          jaiden_reply_mode: "always",
        };
      },
    },
    getTriggerReply: async (...args) => {
      triggerOptions = args;
      return "Jaiden pool reply";
    },
    jaidenRuntime: {
      async isEnabled() { return true; },
      async queueTargetReply(...args) { queued = args; return true; },
      async handleCommand() { return true; },
      async onMessage() { return true; },
      async start() {},
      stop() {},
    },
    logger: { warn() {}, error() {} },
  });
  let response;
  await bridge({
    type: "banat_incoming_message", request_id: "target-message-1",
    guild_id: "77", channel_id: "88", user_id: "11",
    display_name: "Target One", message: "hello everyone",
  }, payload => { response = payload; });
  assert.equal(triggerOptions[5].forceJaidenTarget, true);
  assert.equal(triggerOptions[5].targetName, "Target One");
  assert.deepEqual(queued, [
    "discord:guild:77:channel:88",
    "discord:11",
    "Jaiden pool reply",
    { interval_seconds: 9, typing_enabled: false },
  ]);
  assert.equal(response.message, "");
});


test("Discord message trigger bridge evaluates explicit trigger pools without changing unrelated event routing", async () => {
  let input;
  const bridge = createDiscordRpgBridge({
    handleRpgCommand: async () => false,
    handleAiMessage: async () => false,
    getTriggerReply: async (text, senderId, threadId) => {
      input = { text, senderId, threadId };
      return "triggered reply";
    },
    normalSpamLines: [],
    dogmodeLines: [],
    handleRpgCharacterMessage: async () => false,
    matchesRpgCharacterCommand: () => false,
    handleLoveQuestCommand: async () => false,
    isSpecialPlayer: () => false,
    isEclipseAdmin: () => false,
    discoverLoveQuest: async () => false,
    db: { async setUserDisplayName() {} },
    logger: { warn() {}, error() {} },
  });
  let response;
  await bridge({
    type: "banat_incoming_message", request_id: "trigger-1",
    guild_id: "77", channel_id: "88", user_id: "11",
    message: "hello trigger",
  }, payload => { response = payload; });
  assert.deepEqual(input, {
    text: "hello trigger", senderId: "discord:11",
    threadId: "discord:guild:77:channel:88",
  });
  assert.equal(response.type, "banat_message_response");
  assert.equal(response.message, "triggered reply");
});


test("Messenger Banat scorer recognizes namespaced Discord replies to the bot", () => {
  const decision = scoreBanatAddressContext({
    rawText: "following up",
    senderId: "discord:111",
    threadId: "discord:guild:77:channel:88",
    botId: "discord:999",
    event: {
      messageReply: { senderID: "discord:999" },
      mentions: {},
    },
  });
  assert.equal(decision.shouldRespond, true);
  assert.equal(decision.direct, true);
  assert.equal(decision.reason, "reply-to-bot");
});


test("Discord Banat bridge reuses Messenger's contextual conversation scorer after explicit triggers", async () => {
  let scored;
  let generated;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {}, async getBanatThreadTarget() { return null; } },
    getTriggerReply: async () => null,
    scoreBanatAddressContext: input => {
      scored = input;
      return { shouldRespond: true, score: 0.78, reason: "reply-to-bot" };
    },
    getBanatConversationReply: async (...args) => {
      generated = args;
      return "Context-aware Messenger Banat reply.";
    },
    logger: { warn() {}, error() {} },
  });
  let response;
  await bridge({
    type: "banat_incoming_message", request_id: "conversation-1",
    guild_id: "77", channel_id: "88", user_id: "11",
    bot_user_id: "999", display_name: "Test Player",
    message: "that's what I meant", reply_user_id: "999",
    mentions: { "999": true },
  }, payload => { response = payload; });
  assert.equal(scored.senderId, "discord:11");
  assert.equal(scored.botId, "discord:999");
  assert.equal(scored.event.mentions["999"], true);
  assert.equal(generated[0], "that's what I meant");
  assert.equal(response.message, "Context-aware Messenger Banat reply.");
});


test("Discord Banat bridge preserves exact custom text and appends the Dogmode player suffix", async () => {
  const bridge = createDiscordRpgBridge({
    handleRpgCommand: async () => false,
    handleAiMessage: async () => false,
    normalSpamLines: ["normal line"],
    dogmodeLines: ["dog line"],
    handleRpgCharacterMessage: async () => false,
    matchesRpgCharacterCommand: () => false,
    handleLoveQuestCommand: async () => false,
    isSpecialPlayer: () => false,
    isEclipseAdmin: () => false,
    discoverLoveQuest: async () => false,
    db: { async setUserDisplayName() {} },
    logger: { error() {} },
  });
  const run = async (mode, text) => {
    let response;
    await bridge({
      type: "banat_command", request_id: "banat-" + mode, mode,
      text, display_name: "Player One",
    }, payload => { response = payload; });
    return response;
  };
  assert.deepEqual((await run("normal")).messages, ["normal line"]);
  assert.deepEqual((await run("dogmode")).messages, ["dog line -Player One"]);
  assert.deepEqual((await run("custom", "  exact custom  ")).messages, ["  exact custom  "]);
});


test("Discord AI bridge routes namespaced Discord identities through the Messenger AI handler privately", async () => {
  const calls = [];
  const bridge = createDiscordRpgBridge({
    handleRpgCommand: async () => false,
    handleAiMessage: async (api, event, text) => {
      calls.push({ event, text });
      await api.sendMessage(text === "!lucien" ? "Session greeting." : "Private AI reply.", event.threadID, () => {});
      return true;
    },
    handleRpgCharacterMessage: async () => false,
    matchesRpgCharacterCommand: () => false,
    handleLoveQuestCommand: async () => false,
    isSpecialPlayer: () => false,
    isEclipseAdmin: () => false,
    discoverLoveQuest: async () => false,
    db: { async setUserDisplayName() {} },
    logger: { error() {} },
  });
  let response;
  await bridge({
    type: "ai_command", request_id: "ai-1", guild_id: "77",
    channel_id: "88", user_id: "11", display_name: "Test Player",
    message: "hello",
  }, payload => { response = payload; });
  assert.deepEqual(calls.map(call => call.text), ["!lucien", "hello"]);
  assert.equal(calls[0].event.threadID, "discord:guild:77:channel:88");
  assert.equal(calls[0].event.senderID, "discord:11");
  assert.equal(calls[1].event.body, "hello");
  assert.deepEqual(response, {
    type: "ai_response", request_id: "ai-1", ok: true,
    handled: true, ephemeral: true, messages: ["Private AI reply."],
  });
});


test("Discord RPG bridge ignores unrelated runtime events", async () => {
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    handleRpgCommand: async () => { throw new Error("must not run"); },
  });
  assert.equal(await bridge({ type: "heartbeat" }, () => {}), false);
});

test("Discord bridge executes the real Messenger RPG help and class-list routes", async () => {
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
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

test("Discord RPG bridge dispatches character roleplay before normal RPG commands", async () => {
  let characterInput;
  let routed = false;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    handleRpgCharacterMessage: async (api, event, text) => {
      characterInput = { senderID: event.senderID, text };
      await api.sendMessage("Dorian replies.", event.threadID, () => {});
      return true;
    },
    handleRpgCommand: async () => { routed = true; return true; },
    logger: { error() {} },
  });
  let response;
  await bridge({
    type: "rpg_command", request_id: "character-1", guild_id: "77",
    channel_id: "88", user_id: "11", display_name: "Test Player",
    command: "!dorian hello",
  }, payload => { response = payload; });
  assert.deepEqual(characterInput, { senderID: "discord:11", text: "!dorian hello" });
  assert.equal(routed, false);
  assert.deepEqual(response.messages, ["Dorian replies."]);
  assert.equal(response.ephemeral, true);
});

test("Discord RPG bridge keeps Last Star private and routes it only for the configured player", async () => {
  let questArgs;
  let normalRouterCalled = false;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    isSpecialPlayer: id => id === "discord:11",
    handleLoveQuestCommand: async (api, threadID, playerID, args) => {
      questArgs = { threadID, playerID, args };
      await api.sendMessage("Private quest response.", threadID);
      return true;
    },
    handleRpgCommand: async () => { normalRouterCalled = true; return true; },
    logger: { error() {} },
  });
  let response;
  await bridge({
    type: "rpg_command", request_id: "quest-1", guild_id: "77",
    channel_id: "88", user_id: "11", display_name: "Test Player",
    command: "laststar continue",
  }, payload => { response = payload; });
  assert.deepEqual(questArgs, {
    threadID: "discord:guild:77", playerID: "discord:11", args: ["laststar", "continue"],
  });
  assert.equal(normalRouterCalled, false);
  assert.deepEqual(response.messages, ["Private quest response."]);
  assert.equal(response.ephemeral, true);
});

test("Discord RPG bridge does not invoke the private quest handler for other players", async () => {
  let questCalled = false;
  let routed = false;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    handleLoveQuestCommand: async () => { questCalled = true; return true; },
    handleRpgCommand: async () => { routed = true; return true; },
    logger: { error() {} },
  });
  await bridge({
    type: "rpg_command", request_id: "quest-2", guild_id: "77",
    channel_id: "88", user_id: "99", display_name: "Other Player",
    command: "laststar continue",
  }, () => {});
  assert.equal(questCalled, false);
  assert.equal(routed, true);
});

test("configured private player exploration triggers Last Star discovery ephemerally", async () => {
  let discovered = false;
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    isSpecialPlayer: id => id === "discord:11",
    handleRpgCommand: async (api, event) => {
      await api.sendMessage("Exploration result.", event.threadID);
      return true;
    },
    discoverLoveQuest: async (api, threadID, playerID) => {
      discovered = playerID === "discord:11" && threadID === "discord:guild:77";
      await api.sendMessage("Private discovery.", threadID);
      return true;
    },
    logger: { error() {} },
  });
  let response;
  await bridge({
    type: "rpg_command", request_id: "explore-1", guild_id: "77",
    channel_id: "88", user_id: "11", display_name: "Test Player",
    command: "explore",
  }, payload => { response = payload; });
  assert.equal(discovered, true);
  assert.equal(response.ephemeral, true);
  assert.deepEqual(response.messages, ["Exploration result.", "Private discovery."]);
});

test("Discord RPG visibility is classified before defer for characters and private quest users", async () => {
  const bridge = createDiscordRpgBridge({
    ...defaultHandlers,
    db: { async setUserDisplayName() {} },
    matchesRpgCharacterCommand: text => text.startsWith("!dorian"),
    isSpecialPlayer: id => id === "discord:11",
    logger: { error() {} },
  });
  const classify = async (user_id, command) => {
    let response;
    await bridge({
      type: "rpg_visibility", request_id: "visibility-" + user_id + command,
      user_id, command,
    }, payload => { response = payload; });
    return response;
  };
  assert.equal((await classify("22", "!dorian hello")).ephemeral, true);
  assert.equal((await classify("11", "profile")).ephemeral, true);
  assert.equal((await classify("22", "profile")).ephemeral, false);
});
