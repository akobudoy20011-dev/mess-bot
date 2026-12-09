"use strict";

function createManualRateLimitGuard() {
  let blocked = false;
  return Object.freeze({
    isBlocked() {
      return blocked;
    },
    block() {
      blocked = true;
    },
    resetForManualRetry() {
      blocked = false;
    },
  });
}

module.exports = { createManualRateLimitGuard };
