"use strict";

/*
 * ECLIPSE STARTUP BOOTSTRAP
 * -------------------------
 * Database initialization is intentionally independent of Facebook login.
 * The dashboard, health endpoints, and background services must not depend
 * on a successful Messenger session.
 */

const db = require("./db");

async function boot() {
  try {
    await db.connect();
    console.log("[BOOT] Neon database connected before ECLIPSE runtime.");
  } catch (error) {
    console.error("[BOOT] Database initialization failed:", String(error?.code || error?.name || "DB_INIT_FAILED"));
    process.exitCode = 1;
    return;
  }

  // Optional observer-only subsystem. A simulation failure must never block
  // the primary Messenger runtime from starting.
  try {
    require("./core/simulation").initialize();
  } catch (error) {
    console.error("[BOOT] Simulation subsystem soft-failed:", String(error?.code || error?.name || "SIMULATION_INIT_FAILED"));
  }

  try {
    require("./index");
  } catch (error) {
    console.error("[BOOT] ECLIPSE runtime failed to start:", String(error?.code || error?.name || "RUNTIME_START_FAILED"));
    process.exitCode = 1;
  }
}

void boot();
