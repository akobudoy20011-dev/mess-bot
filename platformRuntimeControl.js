"use strict";

const { createPlatformRuntimeSupervisor } = require("./platformRuntimeSupervisor");
const { createDiscordRuntimeAdapter } = require("./discordRuntimeAdapter");
const { createManualRateLimitGuard } = require("./discordRateLimitGuard");

const discordRateLimitGuard = createManualRateLimitGuard();
let control = null;
let healthMonitorTimer = null;
let restartTimer = null;
let restartPromise = null;
let restartInFlight = false;
let restartHistory = [];
let healthySince = null;
let unhealthySince = null;
let messengerAdapter = null;

function startDiscordHealthMonitor(logger) {
  if (healthMonitorTimer) return;
  const check = async () => {
    if (!control || restartInFlight || restartTimer) return;
    let status;
    try { status = await control.supervisor.getStatus("discord"); }
    catch (error) { logger.warn?.("[ECLIPSE] Discord health check failed:", error?.message || error); return; }

    const now = Date.now();
    if (status.state === "RUNNING" && status.healthy) {
      healthySince = healthySince || now;
      unhealthySince = null;
      if (now - healthySince >= 120_000) restartHistory = [];
      return;
    }
    healthySince = null;
    if (status.desiredEnabled !== true) {
      unhealthySince = null;
      return;
    }

    // Once a global 429 has tripped the circuit breaker, no health-monitor
    // state change may silently re-enable automatic Discord login attempts.
    if (discordRateLimitGuard.isBlocked()) return;

    const rateLimited = /\b429\b|global rate limit|blocked from accessing our api/i
      .test(String(status.lastError || ""));
    if (rateLimited) {
      if (!discordRateLimitGuard.isBlocked()) {
        discordRateLimitGuard.block();
        logger.error?.("[ECLIPSE] Discord API is globally rate-limited; automatic restarts are disabled until an owner manually retries Discord after the rate limit clears.");
      }
      return;
    }

    if (status.state === "DISCONNECTED") {
      unhealthySince = unhealthySince || now;
      if (now - unhealthySince < 90_000) return;
    } else if (status.state === "FAILED") {
      unhealthySince = null;
    } else {
      unhealthySince = null;
      return;
    }

    restartHistory = restartHistory.filter(timestamp => now - timestamp < 15 * 60_000);
    if (restartHistory.length >= 3) {
      logger.error?.("[ECLIPSE] Discord remains unhealthy after 3 recovery attempts; automatic recovery is paused for manual review.");
      return;
    }
    const backoff = [15_000, 60_000, 5 * 60_000][restartHistory.length];
    restartHistory.push(now);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      restartInFlight = true;
      restartPromise = (async () => {
        try { await control.supervisor.disable("discord", "health-recovery"); }
        catch (error) { logger.warn?.("[ECLIPSE] Discord recovery stop failed:", error?.message || error); }
        try { await control.supervisor.enable("discord", "health-recovery"); }
        catch (error) { logger.error?.("[ECLIPSE] Discord recovery start failed:", error?.message || error); }
      })().finally(() => {
        restartInFlight = false;
        restartPromise = null;
      });
      void restartPromise;
    }, backoff);
    restartTimer.unref?.();
  };
  healthMonitorTimer = setInterval(() => { void check(); }, 20_000);
  healthMonitorTimer.unref?.();
  void check();
}

async function initializePlatformRuntimeControl({ db, logger = console, adapterOptions = {} } = {}) {
  if (control) return control;
  if (!db || typeof db.getPlatformRuntimeStore !== "function") {
    throw new TypeError("The ECLIPSE database layer is required for platform runtime control.");
  }

  const store = await db.getPlatformRuntimeStore();
  const discordAdapter = createDiscordRuntimeAdapter(adapterOptions);
  const supervisor = createPlatformRuntimeSupervisor({
    store,
    adapters: { discord: discordAdapter },
    logger,
  });

  control = Object.freeze({ store, supervisor, discordAdapter });
  startDiscordHealthMonitor(logger);

  // Messenger is intentionally not restored through this supervisor until
  // every Messenger-owned timer/listener has a proven lifecycle disposer.
  const savedDiscord = await store.getState("discord");
  if (savedDiscord?.enabled === true) {
    try {
      await supervisor.enable("discord", "startup-restore");
      logger.info?.("[ECLIPSE] Discord runtime restored from its saved enabled state.");
    } catch (error) {
      logger.error?.("[ECLIPSE] Discord restore failed; Messenger startup will continue:", error?.message || error);
    }
  }

  return control;
}

function registerMessengerRuntimeAdapter(adapter) {
  if (!control) throw new Error("Platform runtime control is not initialized.");
  if (messengerAdapter) throw new Error("Messenger runtime adapter is already registered.");
  control.supervisor.registerAdapter("messenger", adapter);
  messengerAdapter = adapter;
  return true;
}

async function restoreMessengerRuntimeState({ defaultEnabled = true } = {}) {
  if (!control || !messengerAdapter) {
    throw new Error("Messenger runtime adapter is not registered.");
  }
  const saved = await control.store.getState("messenger");
  if (saved?.updated_at == null) {
    if (defaultEnabled) {
      return control.supervisor.enable("messenger", "startup-default");
    }
    return control.supervisor.getStatus("messenger");
  }
  if (saved.enabled === true) {
    return control.supervisor.enable("messenger", "startup-restore");
  }
  return control.supervisor.getStatus("messenger");
}

function getPlatformRuntimeSupervisor() {
  return control?.supervisor || null;
}

async function stopDiscordRuntimeForHostShutdown() {
  if (healthMonitorTimer) clearInterval(healthMonitorTimer);
  healthMonitorTimer = null;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  if (restartPromise) await restartPromise.catch(() => {});
  if (!control) return;
  if (messengerAdapter) {
    try {
      await control.supervisor.stopForHostShutdown("messenger");
    } catch (error) {
      console.warn("[ECLIPSE] Supervised Messenger shutdown failed:", error?.message || error);
    }
    // Also stop an adapter that was started in legacy-safe fallback mode
    // before the supervisor could persist or restore its desired state.
    try { await messengerAdapter.stop(); }
    catch (error) { console.warn("[ECLIPSE] Messenger shutdown cleanup failed:", error?.message || error); }
  }
  try {
    await control.supervisor.stopForHostShutdown("discord");
  } catch (error) {
    console.warn("[ECLIPSE] Supervised Discord shutdown failed:", error?.message || error);
    await control.discordAdapter.stop();
  }
}

async function getPlatformRuntimeStatus() {
  if (!control) throw new Error("Platform runtime control is not initialized.");
  const discord = await control.supervisor.getStatus("discord");
  const messenger = messengerAdapter
    ? { ...(await control.supervisor.getStatus("messenger")), can_toggle: true }
    : {
        platform: "messenger",
        state: "LEGACY_MANAGED",
        enabled: true,
        desiredEnabled: true,
        healthy: null,
        can_toggle: false,
        note: "Messenger resource ownership is not yet registered with the platform supervisor.",
      };
  return {
    messenger,
    discord: {
      ...discord,
      can_toggle: true,
      metrics: typeof control.discordAdapter.getMetrics === "function"
        ? control.discordAdapter.getMetrics()
        : { available: false, stale: true, observed_at: null },
    },
  };
}

async function setPlatformRuntimeEnabled(platform, enabled, updatedBy = "dashboard") {
  const key = String(platform || "").trim().toLowerCase();
  if (key !== "discord" && key !== "messenger") {
    throw new Error("Unsupported platform runtime.");
  }
  if (key === "messenger" && !messengerAdapter) {
    throw new Error("Messenger platform controls are not available until its lifecycle adapter is registered.");
  }
  if (typeof enabled !== "boolean") throw new TypeError("enabled must be a boolean.");
  if (!control) throw new Error("Platform runtime control is not initialized.");
  if (!enabled) return control.supervisor.disable(key, updatedBy);
  if (key === "discord") {
    // An explicit dashboard/owner enable is the only action that clears the
    // global-429 circuit breaker. Health recovery never clears it.
    discordRateLimitGuard.resetForManualRetry();
    return control.supervisor.requestEnable(key, updatedBy);
  }
  return control.supervisor.enable(key, updatedBy);
}

module.exports = {
  initializePlatformRuntimeControl,
  registerMessengerRuntimeAdapter,
  restoreMessengerRuntimeState,
  getPlatformRuntimeSupervisor,
  stopDiscordRuntimeForHostShutdown,
  getPlatformRuntimeStatus,
  setPlatformRuntimeEnabled,
};
