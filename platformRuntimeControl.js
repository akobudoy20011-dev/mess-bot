"use strict";

const { createPlatformRuntimeSupervisor } = require("./platformRuntimeSupervisor");
const { createDiscordRuntimeAdapter } = require("./discordRuntimeAdapter");

let control = null;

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
