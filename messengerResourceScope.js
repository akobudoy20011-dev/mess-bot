"use strict";

/**
 * Owns cleanup callbacks for one Messenger runtime generation.
 *
 * This module deliberately has no process, timer, database, or Messenger imports.
 * Callers register a disposer immediately after acquiring a Messenger-owned
 * resource. Shared dashboard/database resources must never be registered here.
 */
function createMessengerResourceScope() {
  let state = "active";
  let nextId = 1;
  const resources = new Map();

  function register(dispose, options = {}) {
    if (state !== "active") {
      throw new Error("Messenger resource scope is not active");
    }
    if (typeof dispose !== "function") {
      throw new TypeError("Messenger resource disposer must be a function");
    }

    const id = nextId++;
    const entry = {
      dispose,
      label: String(options.label || "unnamed").slice(0, 100),
    };
    resources.set(id, entry);

    let registered = true;
    return function unregister() {
      if (!registered) return false;
      registered = false;
      return resources.delete(id);
    };
  }

  async function disposeAll() {
    if (state === "disposed") return [];
    if (state === "disposing") {
      throw new Error("Messenger resource scope disposal is already in progress");
    }

    state = "disposing";
    const pending = Array.from(resources.entries()).reverse();
    resources.clear();
    const errors = [];

    for (const [id, entry] of pending) {
      try {
        await entry.dispose();
      } catch (error) {
        errors.push({
          id,
          label: entry.label,
          error,
        });
      }
    }

    state = "disposed";
    return errors;
  }

  function reset() {
    if (state !== "disposed" || resources.size !== 0) {
      throw new Error("Messenger resource scope can only reset after disposal");
    }
    state = "active";
  }

  function getStatus() {
    return {
      state,
      resourceCount: resources.size,
      resources: Array.from(resources.values(), entry => entry.label),
    };
  }

  return Object.freeze({
    register,
    disposeAll,
    reset,
    getStatus,
  });
}

module.exports = { createMessengerResourceScope };
