"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const randomizer = require("../banat-randomizer");

const source = fs.readFileSync(path.join(__dirname, "..", "triggers.js"), "utf8");

test("explicit Jaiden trigger uses the durable per-thread no-repeat shuffle bag", () => {
  assert.match(source, /getNextReply\(group, threadId\)/);
  assert.match(source, /function getNextReply\(group, threadId = "global"\)/);
  assert.match(source, /pickFromBag\(\s*String\(threadId \|\| "global"\),\s*"explicit-jaiden-replies",\s*group\.replies\s*\)/);
  assert.doesNotMatch(source, /group\.replyBag/);
});

test("Jaiden reply bag exhausts distinct replies before refilling", () => {
  const scope = "jaiden-explicit-rotation-test";
  const replies = ["insult one", "insult two", "insult three", "insult four"];
  randomizer.clear(scope);
  const firstCycle = replies.map(() => randomizer.pickFromBag(scope, "explicit-jaiden-replies", replies, { random: () => 0.31 }));
  assert.equal(new Set(firstCycle).size, replies.length);
  const next = randomizer.pickFromBag(scope, "explicit-jaiden-replies", replies, { random: () => 0.31 });
  assert.notEqual(next, firstCycle[firstCycle.length - 1], "the next cycle must not repeat the previous cycle's last reply");
  randomizer.clear(scope);
});
