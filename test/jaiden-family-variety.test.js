"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const pool = require("../banat-jaiden");

test("Jaiden pool classifies different reply structures into separate families", () => {
  assert.notEqual(pool.getTemplateFamily("bro, ikaw talaga: loading screen; pero ikaw pa ang confident."), pool.getTemplateFamily("kung usapan ay loading screen, ikaw ang example: may volume pero walang laman ang argumento."));
  assert.notEqual(pool.getTemplateFamily("imagine being loading screen; may volume pero walang laman ang argumento. bro, ikaw talaga."), pool.getTemplateFamily("moka ka talangka"));
  assert.equal(pool.getTemplateFamily(pool.renderBanatJaidenTemplate("Jaiden, ikaw na naman.", "Target Member")), "jaiden-callout");
});

test("Jaiden replies rotate away from the recent structural families", () => {
  const threadID = "jaiden-family-rotation-test-" + process.pid;
  pool.clearBanatJaidenPool(threadID);
  const replies = [];
  for (let i = 0; i < 40; i += 1) {
    replies.push(pool.pickBanatJaidenReply(threadID, "Target"));
  }
  const families = replies.map(pool.getTemplateFamily);
  for (let i = 1; i < families.length; i += 1) {
    assert.notEqual(
      families[i],
      families[i - 1],
      "consecutive Jaiden replies should not use the same structural family"
    );
  }
  pool.clearBanatJaidenPool(threadID);
});
