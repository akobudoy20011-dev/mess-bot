"use strict";

const { SUPPORTED_PLATFORMS, normalizePlatform } = require("./platformRuntimeStore");

const RUNTIME_STATES = Object.freeze({
  STOPPED: "STOPPED",
  STARTING: "STARTING",
  RUNNING: "RUNNING",
  DISCONNECTED: "DISCONNECTED",
  STOPPING: "STOPPING",
  FAILED: "FAILED",
});

function createPlatformRuntimeSupervisor({ store, adapters, logger = console } = {}) {
  if (!store || typeof store.getState !== "function" || typeof store.setEnabled !== "function") {
    throw new TypeError("A platform runtime store is required.");
  }
  if (!adapters || typeof adapters !== "object") {
    throw new TypeError("Platform adapters are required.");
  }

  const runtimes = new Map(SUPPORTED_PLATFORMS.map(platform => [platform, {
    platform,
    state: RUNTIME_STATES.STOPPED,
    desiredEnabled: false,
    lastError: null,
    startedAt: null,
    handle: null,
    transition: Promise.resolve(),
  }]));

  function getAdapter(platform) {
    const adapter = adapters[platform];
    if (!adapter || typeof adapter.start !== "function") {
      throw new Error(`No start adapter configured for ${platform}.`);
    }
    if (typeof adapter.stop !== "function") {
      throw new Error(`A stop adapter is required for ${platform}; platform runtimes must be independently stoppable.`);
    }
    return adapter;
  }

  function snapshot(runtime) {
    return Object.freeze({
      platform: runtime.platform,
      state: runtime.state,
      desiredEnabled: runtime.desiredEnabled,
      healthy: runtime.state === RUNTIME_STATES.RUNNING,
      startedAt: runtime.startedAt,
      lastError: runtime.lastError,
    });
  }

  function enqueue(platform, operation) {
    const runtime = runtimes.get(normalizePlatform(platform));
    const next = runtime.transition.catch(() => {}).then(operation);
    runtime.transition = next.catch(() => {});
    return next;
  }

  async function startInternal(runtime) {
    if (runtime.state === RUNTIME_STATES.RUNNING) {
      let healthy = true;
      if (runtime.handle && typeof runtime.handle.health === "function") {
        try { healthy = (await runtime.handle.health()) !== false; }
        catch { healthy = false; }
      }
      if (healthy) return snapshot(runtime);
      logger.warn?.(`[ECLIPSE] ${runtime.platform} runtime lost health; replacing the disconnected child.`);
      await stopInternal(runtime);
    }
    const adapter = getAdapter(runtime.platform);
    // A failed stop retains its handle so a later enable can clean up the old
    // instance before creating another one. Never overwrite a live handle.
    if (runtime.state === RUNTIME_STATES.FAILED && runtime.handle) {
      await stopInternal(runtime);
    }
    runtime.state = RUNTIME_STATES.STARTING;
    runtime.lastError = null;
    try {
      const handle = await adapter.start();
      runtime.handle = handle || null;
      runtime.startedAt = new Date().toISOString();
      runtime.state = RUNTIME_STATES.RUNNING;
      return snapshot(runtime);
    } catch (error) {
      runtime.handle = null;
      runtime.startedAt = null;
      runtime.state = RUNTIME_STATES.FAILED;
      runtime.lastError = error?.message || String(error);
      logger.error?.(`[ECLIPSE] ${runtime.platform} runtime failed to start:`, runtime.lastError);
      throw error;
    }
  }

  async function stopInternal(runtime) {
    if (runtime.state === RUNTIME_STATES.STOPPED) return snapshot(runtime);
    runtime.state = RUNTIME_STATES.STOPPING;
    try {
      const adapter = getAdapter(runtime.platform);
      if (runtime.handle && typeof runtime.handle.stop === "function") {
        await runtime.handle.stop();
      } else if (typeof adapter.stop === "function") {
        await adapter.stop(runtime.handle);
      }
      runtime.handle = null;
      runtime.startedAt = null;
      runtime.state = RUNTIME_STATES.STOPPED;
      runtime.lastError = null;
      return snapshot(runtime);
    } catch (error) {
      runtime.state = RUNTIME_STATES.FAILED;
      runtime.lastError = error?.message || String(error);
      logger.error?.(`[ECLIPSE] ${runtime.platform} runtime failed to stop:`, runtime.lastError);
      throw error;
    }
  }

  async function enable(platform, updatedBy = null) {
    const key = normalizePlatform(platform);
    return enqueue(key, async () => {
      const runtime = runtimes.get(key);
      await store.setEnabled(key, true, updatedBy);
      runtime.desiredEnabled = true;
      return startInternal(runtime);
    });
  }

  async function disable(platform, updatedBy = null) {
    const key = normalizePlatform(platform);
    return enqueue(key, async () => {
      const runtime = runtimes.get(key);
      await store.setEnabled(key, false, updatedBy);
      runtime.desiredEnabled = false;
      return stopInternal(runtime);
    });
  }

  // Persist the desired state and queue startup without holding the HTTP
  // request open for the Discord gateway handshake (which can take 60s).
  async function requestEnable(platform, updatedBy = null) {
    const key = normalizePlatform(platform);
    const runtime = runtimes.get(key);
    if (runtime.desiredEnabled && runtime.state === RUNTIME_STATES.STARTING) {
      return snapshot(runtime);
    }
    if (runtime.desiredEnabled && runtime.state === RUNTIME_STATES.RUNNING &&
        (await getStatus(key)).healthy) {
      return snapshot(runtime);
    }
    const startTask = enqueue(key, async () => {
      await store.setEnabled(key, true, updatedBy);
      runtime.desiredEnabled = true;
      return startInternal(runtime);
    });
    // The queued task owns error/state reporting. Do not create an unhandled
    // rejection when the gateway fails after the caller received acceptance.
    startTask.catch(error => {
      logger.error?.(`[ECLIPSE] ${key} runtime background start failed:`, error?.message || error);
    });
    return Object.freeze({
      ...snapshot(runtime),
      state: RUNTIME_STATES.STARTING,
      desiredEnabled: true,
      healthy: false,
      accepted: true,
    });
  }

  async function stopForHostShutdown(platform) {
    const key = normalizePlatform(platform);
    return enqueue(key, async () => {
      const runtime = runtimes.get(key);
      return stopInternal(runtime);
    });
  }

  async function restoreDesiredStates() {
    const saved = typeof store.listStates === "function"
      ? await store.listStates()
      : await Promise.all(SUPPORTED_PLATFORMS.map(platform => store.getState(platform)));
    const results = [];
    for (const platform of SUPPORTED_PLATFORMS) {
      const row = saved.find(item => item.platform === platform);
      if (row?.enabled === true) {
        results.push(await enqueue(platform, async () => {
          const runtime = runtimes.get(platform);
          runtime.desiredEnabled = true;
          try {
            return await startInternal(runtime);
          } catch (error) {
            return snapshot(runtime);
          }
        }));
      } else {
        const runtime = runtimes.get(platform);
        runtime.desiredEnabled = false;
        results.push(snapshot(runtime));
      }
    }
    return results;
  }

  function registerAdapter(platform, adapter) {
    const key = normalizePlatform(platform);
    const runtime = runtimes.get(key);
    if (runtime.state !== RUNTIME_STATES.STOPPED) {
      throw new Error("A platform adapter can only be registered while its runtime is stopped.");
    }
    if (!adapter || typeof adapter.start !== "function" || typeof adapter.stop !== "function") {
      throw new TypeError("A platform adapter must provide start() and stop().");
    }
    adapters[key] = adapter;
    return true;
  }

  async function getStatus(platform) {
    const runtime = runtimes.get(normalizePlatform(platform));
    let healthy = runtime.state === RUNTIME_STATES.RUNNING;
    if (healthy && runtime.handle && typeof runtime.handle.health === "function") {
      try {
        healthy = (await runtime.handle.health()) !== false;
      } catch {
        healthy = false;
      }
    } else if (healthy && typeof adapters[runtime.platform]?.health === "function") {
      try {
        healthy = (await adapters[runtime.platform].health(runtime.handle)) !== false;
      } catch {
        healthy = false;
      }
    }
    const disconnected = runtime.state === RUNTIME_STATES.RUNNING && !healthy;
    const healthReason = disconnected && runtime.handle && typeof runtime.handle.healthReason === "function"
      ? runtime.handle.healthReason()
      : null;
    return {
      ...snapshot(runtime),
      state: disconnected ? RUNTIME_STATES.DISCONNECTED : runtime.state,
      healthy,
      lastError: disconnected ? (healthReason || "Discord gateway is not connected.") : runtime.lastError,
    };
  }

  async function getAllStatus() {
    return Promise.all(SUPPORTED_PLATFORMS.map(getStatus));
  }

  return Object.freeze({
    enable,
    requestEnable,
    disable,
    stopForHostShutdown,
    registerAdapter,
    restoreDesiredStates,
    getStatus,
    getAllStatus,
    states: RUNTIME_STATES,
  });
}

module.exports = { RUNTIME_STATES, createPlatformRuntimeSupervisor };
