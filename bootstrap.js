"use strict";

/*
 * ECLIPSE STARTUP BOOTSTRAP
 * -------------------------
 * Database initialization is intentionally independent of Facebook login.
 * Apply narrowly-scoped compatibility fixes before loading the Messenger API.
 */

const fs = require("fs");
const path = require("path");
const db = require("./db");

function patchWs3FcaCompatibility() {
  let packageRoot;
  try {
    packageRoot = path.dirname(require.resolve("ws3-fca"));
  } catch (error) {
    console.error("[WS3-FCA-HOTFIX] Could not resolve ws3-fca:", error.message);
    return;
  }

  // ws3-fca 2.0.1 calls utils.CustomError in getThreadList, but some published
  // builds omit that export. Add the missing compatible constructor before
  // index.js loads ws3-fca and captures the shared utils object.
  try {
    const utilsPath = path.join(packageRoot, "utils.js");
    const utils = require(utilsPath);
    if (typeof utils.CustomError !== "function") {
      utils.CustomError = class CustomError extends Error {
        constructor(details = {}) {
          const source = details && typeof details === "object" ? details : { error: details };
          const message = String(source.message || source.errorDescription || source.error || source.errorSummary || "Messenger API error");
          super(message);
          this.name = "CustomError";
          Object.assign(this, source);
          if (!this.message || this.message === "[object Object]") this.message = message;
          Error.captureStackTrace?.(this, this.constructor);
        }
      };
      console.warn("[WS3-FCA-HOTFIX] Added missing utils.CustomError compatibility export.");
    }
  } catch (error) {
    console.error("[WS3-FCA-HOTFIX] CustomError compatibility patch failed:", error.message);
  }

  // The bundled listener previously requested a sequence refresh AND called
  // relogin for the same MQTT error, creating competing recovery paths. Keep
  // one recovery path when autoReconnect is enabled; only report stop_listen
  // when automatic recovery is disabled.
  try {
    const listenerPath = path.join(packageRoot, "src", "listenMqtt.js");
    if (fs.existsSync(listenerPath)) {
      const source = fs.readFileSync(listenerPath, "utf8");
      const patchedMarker = "[WS3-FCA-HOTFIX:single-recovery-path]";
      if (!source.includes(patchedMarker)) {
        const errorHandler = /  mqttClient\.on\(['"]error['"], function\(err\) \{[\s\S]*?\n  \}\);(?=\n\s*mqttClient\.on\(['"]connect['"])/;
        if (errorHandler.test(source)) {
          const replacement = `  mqttClient.on('error', function(err) {
    stopListening();
    console.error("[WS3-FCA-HOTFIX:single-recovery-path] MQTT listener error:", err && (err.message || err));
    if (ctx.globalOptions.autoReconnect) {
      getSeqID();
      return;
    }
    globalCallback({ type: "stop_listen", error: "Connection refused: Server unavailable", detail: err }, null);
  });`;
          fs.writeFileSync(listenerPath, source.replace(errorHandler, replacement), "utf8");
          console.warn("[WS3-FCA-HOTFIX] Applied single-path MQTT recovery guard.");
        } else {
          console.warn("[WS3-FCA-HOTFIX] Listener error handler did not match expected ws3-fca source; left unchanged.");
        }
      }
    }
  } catch (error) {
    console.error("[WS3-FCA-HOTFIX] Listener recovery patch failed:", error.message);
  }
}

async function boot() {
  patchWs3FcaCompatibility();

  try {
    await db.connect();
    console.log("[BOOT] Neon database connected before ECLIPSE runtime.");
  } catch (error) {
    console.error("[BOOT] Database initialization failed:", String(error?.code || error?.name || "DB_INIT_FAILED"));
    process.exitCode = 1;
    return;
  }

  try {
    require("./index");
  } catch (error) {
    console.error("[BOOT] ECLIPSE runtime failed to start:", String(error?.code || error?.name || "RUNTIME_START_FAILED"));
    process.exitCode = 1;
  }
}

void boot();
