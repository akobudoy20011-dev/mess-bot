"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

function read(file) {
  return fs.readFileSync(path.join(root, file), "utf8");
}

test("slash Banat toggle is evaluated before automatic Banat", () => {
  const source = read("index.js");
  const toggle = source.indexOf("const banatControlMatch");
  const automatic = source.indexOf("const banatHandled = await handleAutomaticBanatMessage");

  assert.ok(toggle >= 0, "slash toggle must exist");
  assert.ok(automatic >= 0, "automatic Banat must exist");
  assert.ok(toggle < automatic, "slash toggle must run first");
});

test("slash Banat toggle exits before automatic Banat can process slash", () => {
  const source = read("index.js");
  const toggle = source.indexOf("const banatControlMatch");
  const automatic = source.indexOf("const banatHandled = await handleAutomaticBanatMessage");
  const toggleBlock = source.slice(toggle, automatic);

  assert.match(toggleBlock, /setBanatConversationMode\(threadId, enabled, senderId\)/);
  assert.match(toggleBlock, /await db\.setRoastEnabled\(threadId, enabled\)/);
  assert.match(toggleBlock, /if \(!enabled\)/);
  assert.ok(toggleBlock.includes("return;"), "toggle handler must return before automatic Banat");
});

test("automatic Banat passes sender identity into the roast selector", () => {
  const source = read("index.js");
  assert.match(
    source,
    /getRandomRoastReply\(threadID, body, senderId\)/
  );
});

test("automatic Banat restores persistent mode before targeting", () => {
  const source = read("index.js");
  const start = source.indexOf("async function handleAutomaticBanatMessage");
  const body = source.slice(start, start + 5000);

  assert.match(body, /await db\.isRoastEnabled\(threadId\)/);
  assert.match(body, /setBanatConversationMode\(threadId, false\)/);
  assert.match(body, /setBanatConversationMode\(threadId, true\)/);
  assert.ok(
    body.indexOf("setBanatConversationMode(threadId, true)") <
      body.indexOf("classifyBanatTarget")
  );
});

test("runtime hotfix files are no longer part of the source tree", () => {
  for (const file of [
    "repo-hotfix.js",
    "broadcast-runtime-fix.js",
    "rpg-help-preload.js",
    "banat-runtime-fix.js",
  ]) {
    assert.equal(
      fs.existsSync(path.join(root, file)),
      false,
      file + " should not exist"
    );
  }
});

test("unauthorized slash and backslash use separate rate-limited Banat replies", () => {
  const source = read("index.js");
  const toggle = source.indexOf("const banatControlMatch");
  const automatic = source.indexOf("const banatHandled = await handleAutomaticBanatMessage");
  const toggleBlock = source.slice(toggle, automatic);

  assert.match(toggleBlock, /pickUnauthorizedSlashBanat\(\)/);
  assert.match(toggleBlock, /UNAUTHORIZED_SLASH_MAX_REPLIES/);
  assert.match(toggleBlock, /pickUnauthorizedSlashBanat\(threadID, senderId\)/);
  assert.match(toggleBlock, /if \(state\.replies < 1\)/);
  assert.doesNotMatch(toggleBlock, /🔒 ADMIN ONLY/);
});

test("Banat burst replies are spaced 5 seconds apart and randomize one eligible sender", () => {
  const source = read("index.js");
  assert.match(
    source,
    /ECLIPSE_BANAT_MIN_INTER_REPLY_GAP_MS \|\| 5_000/
  );
  assert.match(
    source,
    /state\.queue\.findIndex\(\s*\(candidate\) =>\s*String\(candidate\.senderId \|\| ""\)\.trim\(\) === senderKey/
  );
  assert.match(
    source,
    /Math\.floor\(Math\.random\(\) \* pool\.length\)/
  );
});

test("Banat keeps burst state alive during the 5-second cooldown", () => {
  const source = read("index.js");
  assert.match(source, /cleanupTimer/);
  assert.match(
    source,
    /state\.cleanupTimer = setTimeout\(\(\) => \{/
  );
  assert.match(
    source,
    /}, BANAT_MIN_INTER_REPLY_GAP_MS\);/
  );
});


test("Banat is owner-only while ECLIPSE normal reactions remain separate", () => {
  const source = read("index.js");
  const start = source.indexOf("async function handleAutomaticBanatMessage");
  const end = source.indexOf("// ============================================================\n// HUMAN / BANAT WIRING", start);
  const body = source.slice(start, end);

  assert.match(
    body,
    /if \(!isPrimaryUser\(senderId\)\)\s*\{\s*return false;/
  );
  assert.match(
    body,
    /const triggerReply = null;/
  );
  assert.match(
    body,
    /getRandomRoastReply\(threadID, body, senderId\)/
  );
});

test("Banat reacts to bot and any configured admin messages without depending on roast toggle", () => {
  const index = read("index.js");
  const reactionStart = index.indexOf("// BANAT — REACT ONLY TO ECLIPSE AND CONFIGURED ADMINS");
  const reactionEnd = index.indexOf("// ECLIPSE's own outgoing messages must never enter", reactionStart);
  const reaction = index.slice(reactionStart, reactionEnd);
  const guardStart = index.indexOf("const validationSenderId");
  const guardEnd = index.indexOf("const originalText", guardStart);
  const earlyGuard = index.slice(guardStart, guardEnd);

  assert.match(reaction, /Boolean\(currentBotId && senderId === currentBotId\)\s*\|\|\s*isAdmin\(senderId\)/);
  assert.match(reaction, /api\.setMessageReaction\("😆", messageID, reactionCallback\)/);
  assert.doesNotMatch(reaction, /setMessageReaction\("😆", messageID, reactionCallback, true\)/);
  assert.match(reaction, /api\.setMessageReactionMqtt\("😆", messageID, reactionCallback\)/);
  assert.doesNotMatch(reaction, /isRoastEnabled|roastEnabled/);
  assert.match(earlyGuard, /canReactWithoutText/);
  assert.match(earlyGuard, /isAdmin\(validationSenderId\)/);
});
test("all Banat-selected text reaches the Banat human send layer", () => {
  const source = read("index.js");
  const start = source.indexOf("async function handleAutomaticBanatMessage");
  const end = source.indexOf("// ============================================================\n// HUMAN / BANAT WIRING", start);
  const body = source.slice(start, end);

  assert.match(body, /message:\s*triggerReply/);
  assert.match(body, /message:\s*randomRoastReply/);
  assert.match(source, /const prepared = prepareBanatReply\(/);
  assert.match(source, /humanize\(message/);
});

test("slash and backslash toggles use separate pools through the human send layer", () => {
  const source = read("index.js");
  const toggle = source.indexOf("const banatControlMatch");
  const automatic = source.indexOf("const banatHandled = await handleAutomaticBanatMessage");
  const block = source.slice(toggle, automatic);
  const normalSlashBlock = block.slice(0, block.indexOf("const backslashBanatMatch"));
  const backslashBlock = block.slice(block.indexOf("const backslashBanatMatch"));

  assert.match(normalSlashBlock, /require\("\.\/slash-banats"\)\(enabled \? "on" : "off"\)/);
  assert.match(normalSlashBlock, /pickUnauthorizedSlashBanat\(\)/);
  assert.match(backslashBlock, /require\("\.\/banat-slash-pool"\)\.getSlashPoolToggleReply\(enabled\)/);
  assert.match(backslashBlock, /pickUnauthorizedSlashBanat\(threadID, senderId\)/);
  assert.match(block, /sendBanatReplyWithTyping\(/);
});

test("backslash mode prioritizes the harsher pool over context-generated replies", () => {
  const source = read("index.js");
  const start = source.indexOf("async function handleAutomaticBanatMessage");
  const end = source.indexOf("// ============================================================\n// HUMAN / BANAT WIRING", start);
  const body = source.slice(start, end);

  assert.match(body, /if \(useConversationReply && !slashPoolEnabled\)/);
  assert.match(body, /if \(\s*slashPoolEnabled &&\s*!isAdmin\(senderId\) &&\s*!isPrimaryUser\(senderId\)/);
  assert.match(body, /pickSlashPoolInsult\(\s*threadID,\s*senderId\s*\)/);
});

test("Banat admin safety uses the centralized admin registry", () => {
  const source = read("triggers.js");
  assert.match(source, /const \{ isAdmin \} = require\("\.\/permissions"\)/);
  assert.match(source, /const adminSender = isAdmin\(senderId\)/);
});


test("normal slash Banat pool is separate from the harsher backslash pool", () => {
  const normalPool = read("slash-banats.js");
  const harsherPool = read("banat-slash-pool.js");
  assert.match(normalPool, /andito na boss mo tanga, supaen mo ttko/);
  assert.match(normalPool, /bounce na ako, di kaya kakunatan ko/);
  assert.match(normalPool, /bawal bobo/);
  assert.match(normalPool, /function pickSlashBanat\(mode = "on"\)/);
  assert.match(normalPool, /pickUnauthorizedSlashBanat/);
  assert.match(harsherPool, /function pickSlashPoolInsult\(threadId, senderId\)/);
  assert.match(harsherPool, /function getSlashPoolToggleReply\(enabled\)/);
});

test("normal slash toggle replies use the Banat human send layer", () => {
  const source = read("index.js");
  const toggle = source.indexOf("const banatControlMatch");
  const backslash = source.indexOf("const backslashBanatMatch", toggle);
  const block = source.slice(toggle, backslash);

  assert.match(block, /require\("\.\/slash-banats"\)\(enabled \? "on" : "off"\)/);
  assert.match(block, /pickUnauthorizedSlashBanat\(\)/);
  assert.match(block, /sendBanatReplyWithTyping\(/);
});


test("Banat randomizer selects randomly from eligible unused items", () => {
  const source = read("banat-randomizer.js");
  assert.match(source, /const selectedCandidate = weightedPick\(/);
  assert.match(source, /typeof options\.weight === "function"/);
  assert.match(source, /freshCandidates\.length \? freshCandidates : candidates/);
});

test("Banat natural selection uses incoming behavior and recent reply families", () => {
  const source = read("triggers.js");
  assert.match(source, /const \{ chooseSocialResponse \} = require\("\.\/banat-social"\)/);
  assert.match(source, /function banatContextWeight\(reply, incomingText, recentFamilies = \[\]\)/);
  assert.match(source, /weight: \(reply\) => banatContextWeight\(reply, incomingText, recentFamilies\)/);
  assert.match(source, /recentFamilies/);
});

test("Banat shorthand dictionary covers global chat and Filipino shorthand", () => {
  const source = read("banat-abbreviations.js");
  assert.match(source, /"what do you mean": \["wdym"\]/);
  assert.match(source, /"not gonna lie": \["ngl"\]/);
  assert.match(source, /"hindi": \["di"\]/);
  assert.match(source, /"ngayon": \["ngyn"\]/);
  assert.match(source, /"for real": \["fr", "frfr"\]/);
});

test("Banat human layer varies behavior by incoming energy and social type", () => {
  const source = read("banat-human.js");
  assert.match(source, /function incomingEnergy\(text\)/);
  assert.match(source, /chooseSocialResponse\(incomingText, String\(message \|\| ""\), context\)/);
  assert.match(source, /socialTimingMultiplier\(social\)/);
  assert.match(source, /BANAT_HESITATION_RATE/);
});
