"use strict";

const { createPlatformRuntimeSupervisor } = require("./platformRuntimeSupervisor");
const { createDiscordRuntimeAdapter } = require("./discordRuntimeAdapter");

let control = null;
let healthMonitorTimer = null;
let restartTimer = null;
let restartPromise = null;
let restartInFlight = false;
let restartHistory = [];
let healthySince = null;

function startDiscordHealthMonitor(logger) {
  if (healthMonitorTimer) return;
  const check = async () => {
    if (!control || restartInFlight || restartTimer) return;
    let status;
    try { status = await control.supervisor.getStatus("discord"); }
    catch (error) { logger.warn?.("[ECLIPSE] Discord health check failed:", error?.message || error); return; }

    const now = Date.now();
    if (status.state === "RUNNING" && status.healthy) {
      if (!healthySince) healthySince = now;
      if (now - healthySince >= 120_000) restartHistory = [];
      return;
    }
    healthySince = null;
    if (status.desiredEnabled !== true || !["RUNNING", "FAILED"].includes(status.state)) return;

    restartHistory = restartHistory.filter(timestamp => now - timestamp < 15 * 60_000);
    if (restartHistory.length >= 3) {
      logger.error?.("[ECLIPSE] Discord remains unhealthy after 3 recovery attempts; manual review is required.");
      return;
    }
    const backoff = [1_000, 5_000, 15_000][restartHistory.length];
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
  await control.discordAdapter.stop();
}

async function getPlatformRuntimeStatus() {
  if (!control) throw new Error("Platform runtime control is not initialized.");
  const discord = await control.supervisor.getStatus("discord");
  return {
    messenger: {
      platform: "messenger",
      state: "LEGACY_MANAGED",
      enabled: true,
      healthy: null,
      can_toggle: false,
      note: "Messenger still uses its legacy lifecycle; independent OFF is not exposed until resource ownership is complete.",
    },
    discord: {
      ...discord,
      can_toggle: true,
    },
  };
}

async function setPlatformRuntimeEnabled(platform, enabled, updatedBy = "dashboard") {
  const key = String(platform || "").trim().toLowerCase();
  if (key !== "discord") {
    throw new Error("Messenger platform controls are not available until its full lifecycle adapter is verified.");
  }
  if (typeof enabled !== "boolean") throw new TypeError("enabled must be a boolean.");
  if (!control) throw new Error("Platform runtime control is not initialized.");
  return enabled
    ? control.supervisor.enable(key, updatedBy)
    : control.supervisor.disable(key, updatedBy);
}

module.exports = {
  initializePlatformRuntimeControl,
  getPlatformRuntimeSupervisor,
  stopDiscordRuntimeForHostShutdown,
  getPlatformRuntimeStatus,
  setPlatformRuntimeEnabled,
};
