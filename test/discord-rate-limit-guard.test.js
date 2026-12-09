"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createManualRateLimitGuard } = require("../discordRateLimitGuard");

test("Discord global rate-limit guard remains blocked until an explicit manual retry", () => {
  const guard = createManualRateLimitGuard();
  assert.equal(guard.isBlocked(), false);
  guard.block();
  assert.equal(guard.isBlocked(), true);
  // There is intentionally no time-based expiry: a global API block must not
  // trigger another automated login attempt after an arbitrary cooldown.
  assert.equal(guard.isBlocked(), true);
  guard.resetForManualRetry();
  assert.equal(guard.isBlocked(), false);
});
