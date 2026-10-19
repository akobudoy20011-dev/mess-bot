"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../banat-jaiden");

test("Jaiden insult catalog assigns unique internal IDs to every template", () => {
  assert.equal(pool.INSULTS.length, pool.TEMPLATES.length);
  assert.ok(pool.INSULTS.length > 1000, "catalog should retain the large reply pool");
  assert.equal(new Set(pool.INSULTS.map((item) => item.id)).size, pool.INSULTS.length);
  assert.equal(pool.INSULTS[0].id, "J0001");
  assert.equal(pool.INSULTS[0].text, pool.TEMPLATES[0]);
  assert.equal(pool.getInsultById("J0001").text, pool.TEMPLATES[0]);
  assert.equal(pool.getInsultById("not-a-real-id"), null);
});

test("Jaiden rotation consumes unique IDs and never exposes IDs in outgoing replies", () => {
  const threadID = "jaiden-id-rotation-test-" + process.pid;
  pool.clearBanatJaidenPool(threadID);
  const replies = [];
  for (let i = 0; i < 100; i += 1) {
    replies.push(pool.pickBanatJaidenReply(threadID, "Target Member"));
  }
  assert.ok(replies.every((reply) => typeof reply === "string" && reply.length > 0));
  assert.ok(replies.every((reply) => !/^J\d{4}:/.test(reply)));
  assert.equal(new Set(replies).size, replies.length, "the first 100 replies should not repeat");
  pool.clearBanatJaidenPool(threadID);
});
