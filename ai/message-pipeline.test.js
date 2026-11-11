"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createMessageDebouncer } = require("./message-debounce");
const { correctTypos, findSingleEditCorrection } = require("./typo-correction");

test("debouncer combines rapid messages in order and uses the latest event", async () => {
  const debouncer = createMessageDebouncer({ delayMs: 15, maxWaitMs: 100, maxChars: 1000 });
  const result = new Promise(resolve => {
    debouncer.enqueue("thread:user", {
      text: "hello", originalText: "hello",
      event: { messageID: "m1" }, messageID: "m1",
    }, resolve);
    debouncer.enqueue("thread:user", {
      text: "are you there?", originalText: "are you there?",
      event: { messageID: "m2" }, messageID: "m2",
    }, resolve);
  });
  const batch = await result;
  assert.equal(batch.originalText, "hello\nare you there?");
  assert.equal(batch.messageCount, 2);
  assert.equal(batch.event.messageID, "m2");
});

test("debouncer keeps different sender/thread keys isolated", async () => {
  const debouncer = createMessageDebouncer({ delayMs: 10, maxWaitMs: 100 });
  const received = [];
  const done = new Promise(resolve => {
    const onFlush = batch => {
      received.push(batch.key);
      if (received.length === 2) resolve();
    };
    debouncer.enqueue("t1:u1", { text: "one", event: {} }, onFlush);
    debouncer.enqueue("t2:u1", { text: "two", event: {} }, onFlush);
  });
  await done;
  assert.deepEqual(received.sort(), ["t1:u1", "t2:u1"]);
});

test("debouncer ignores duplicate message IDs", async () => {
  const debouncer = createMessageDebouncer({ delayMs: 10, maxWaitMs: 100 });
  const batchPromise = new Promise(resolve => {
    debouncer.enqueue("t:u", { text: "hello", event: {}, messageID: "same" }, resolve);
    debouncer.enqueue("t:u", { text: "hello duplicate", event: {}, messageID: "same" }, resolve);
  });
  const batch = await batchPromise;
  assert.equal(batch.messageCount, 1);
  assert.equal(batch.originalText, "hello");
});

test("typo correction handles common swaps and nearby keyboard errors", () => {
  assert.equal(correctTypos("i recieved it").text, "i received it");
  assert.equal(correctTypos("becuase").text, "because");
  assert.equal(findSingleEditCorrection("goimg"), "going");
});

test("typo correction handles short common mistakes and does not invent distant-key corrections", () => {
  assert.equal(correctTypos("teh").text, "the");
  assert.equal(correctTypos("ea").text, "ea");
  assert.equal(correctTypos("https://example.com/becuase").text, "https://example.com/becuase");
});

test("typo correction fixes several clear mistakes in one message", () => {
  const result = correctTypos("becasue i remeber somthing from tommorow", { maxCorrections: 3 });
  assert.equal(result.text, "because i remember something from tomorrow");
  assert.equal(result.corrections.length, 3);
});

test("typo correction preserves common Taglish, slang, and chat shorthand", () => {
  const source = "bro, wala na, sana ok ka tho gonna be there";
  assert.equal(correctTypos(source).text, source);
});

test("debouncer serializes successive turns for the same conversation", async () => {
  const debouncer = createMessageDebouncer({ delayMs: 10, maxWaitMs: 100 });
  let releaseFirst;
  const firstStarted = new Promise(resolve => {
    debouncer.enqueue("thread:user", { text: "first", event: {}, messageID: "a" }, async () => {
      resolve();
      await new Promise(done => { releaseFirst = done; });
    });
  });
  await firstStarted;

  let secondFlushed = false;
  debouncer.enqueue("thread:user", { text: "second", event: {}, messageID: "b" }, () => {
    secondFlushed = true;
  });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(secondFlushed, false);
  releaseFirst();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(secondFlushed, true);
});
