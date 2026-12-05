"use strict";

/*
 * ECLIPSE STARTUP BOOTSTRAP
 * -------------------------
 * Database initialization is intentionally independent of Facebook login.
 * The dashboard, health endpoints, and background services must not depend
 * on a successful Messenger session.
 */

const db = require("./db");
const { connectWithRetry } = require("./startup-retry");

async function boot() {
  try {
    await connectWithRetry(() => db.connect(), {
      maxAttempts: 3,
      delays: [1_000, 3_000],
      log: ({ attempt, nextAttempt, maxAttempts, delayMs, code }) => {
        console.warn("[BOOT] Transient Neon connection failure; retrying startup:", {
          attempt, nextAttempt, maxAttempts, delay_ms: delayMs, code
        });
      }
    });
    console.log("[BOOT] Neon database connected before ECLIPSE runtime.");
  } catch (error) {
    console.error("[BOOT] Database initialization failed:", String(error?.code || error?.name || "DB_INIT_FAILED"));
    process.exitCode = 1;
    return;
  }

  let licenseClient = null;
  if (/^(1|true|yes|on)$/i.test(process.env.ECLIPSE_LICENSE_ENFORCEMENT || "")) {
    try {
      const { createLicenseClient } = require("./eclipse-license-client");
      licenseClient = createLicenseClient();
      const authorized = await licenseClient.initialize();
      const status = licenseClient.getStatus();
      console.log("[ECLIPSE LICENSE] Client status:", JSON.stringify({
        app: status.app,
        installation_id: status.installation_id,
        status: status.status,
        offline_grace_until: status.offline_grace_until
      }));
      if (!authorized) {
        console.error("[ECLIPSE LICENSE] Startup blocked:", status.last_error);
        licenseClient.stop();
        process.exitCode = 1;
        return;
      }
      licenseClient.startHeartbeat(reason => {
        console.error("[ECLIPSE LICENSE] Authorization revoked; stopping bot:", reason);
        licenseClient.stop();
        process.exit(1);
      });
    } catch (error) {
      console.error("[ECLIPSE LICENSE] Client initialization failed:", String(error?.message || error).slice(0, 300));
      process.exitCode = 1;
      return;
    }
  } else {
    console.warn("[ECLIPSE LICENSE] Enforcement is disabled. Set ECLIPSE_LICENSE_ENFORCEMENT=true to require owner approval.");
  }

  try {
    const { initializePlatformRuntimeControl } = require("./platformRuntimeControl");
    try {
      const { handleRpgCommand } = require("./rpg");
      const { handleAiMessage } = require("./ai");
      const { getTriggerReply, getBanatConversationReply, scoreBanatAddressContext } = require("./triggers");
      const { pickJaidenAutoTargetLine } = require("./jaiden-auto-target-personality");
      const normalSpamLines = require("./normalSpamBanats");
      const dogmodeLines = require("./dogmodeBanats");
      const { handleRpgCharacterMessage, matchesRpgCharacterCommand } = require("./rpg/character-ai");
      const {
        isSpecialPlayer,
        isEclipseAdmin,
        discover: discoverLoveQuest,
        handleLoveQuestCommand,
      } = require("./rpg/love-quest");
      const { createDiscordRpgBridge } = require("./discordRpgBridge");
      const onEvent = createDiscordRpgBridge({
        handleRpgCommand,
        handleAiMessage,
        getTriggerReply,
        getBanatConversationReply,
        scoreBanatAddressContext,
        pickJaidenAutoTargetLine,
        normalSpamLines,
        dogmodeLines,
        handleRpgCharacterMessage,
        matchesRpgCharacterCommand,
        handleLoveQuestCommand,
        isSpecialPlayer,
        isEclipseAdmin,
        discoverLoveQuest,
        db,
        logger: console,
      });
      await initializePlatformRuntimeControl({
        db,
        logger: console,
        adapterOptions: { onEvent },
      });
    } catch (error) {
      console.error("[BOOT] Platform runtime control initialization failed; legacy Messenger startup will continue:", String(error?.message || error).slice(0, 300));
    }
    require("./index");
  } catch (error) {
    licenseClient?.stop();
    console.error("[BOOT] ECLIPSE runtime failed to start:", String(error?.code || error?.name || "RUNTIME_START_FAILED"));
    process.exitCode = 1;
  }
}

void boot();
