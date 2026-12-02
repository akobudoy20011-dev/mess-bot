"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { connectWithRetry, isTransientDatabaseStartupError } = require("../startup-retry");

test("retries transient Neon connection failures and returns on recovery", async () => {
  let calls = 0;
  const waits = [];
  const result = await connectWithRetry(async () => {
    calls += 1;
    if (calls < 3) {
      const error = new Error("connection terminated unexpectedly");
      error.code = "ECONNRESET";
      throw error;
    }
    return "connected";
  }, {
    delays: [10, 20],
    sleep: async ms => waits.push(ms)
  });

  assert.equal(result, "connected");
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10, 20]);
});

test("stops after the configured bounded number of attempts", async () => {
  let calls = 0;
  const error = Object.assign(new Error("connection timeout"), { code: "ETIMEDOUT" });

  await assert.rejects(
    connectWithRetry(async () => {
      calls += 1;
      throw error;
    }, { maxAttempts: 3, delays: [0], sleep: async () => {} }),
    error
  );
  assert.equal(calls, 3);
});

test("does not retry missing configuration, authentication, or schema errors", async () => {
  for (const error of [
    new Error("DATABASE_URL is not set"),
    Object.assign(new Error("password authentication failed"), { code: "28P01" }),
    Object.assign(new Error("relation does not exist"), { code: "42P01" })
  ]) {
    let calls = 0;
    await assert.rejects(
      connectWithRetry(async () => {
        calls += 1;
        throw error;
      }, { sleep: async () => { throw new Error("must not sleep"); } }),
      error
    );
    assert.equal(calls, 1);
  }
});

test("classifies known transient connection codes but not permanent SQL errors", () => {
  assert.equal(isTransientDatabaseStartupError({ code: "08006" }), true);
  assert.equal(isTransientDatabaseStartupError({ code: "EAI_AGAIN" }), true);
  assert.equal(isTransientDatabaseStartupError({ code: "28P01" }), false);
  assert.equal(isTransientDatabaseStartupError({ code: "42P01" }), false);
});
