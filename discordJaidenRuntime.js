"use strict";

const { createJaidenTargetCountdown } = require("./jaiden-target-countdown");
const jaidenTargetRecords = require("./jaidenTargetRecords");
const QUEUE = "eclipse_discord_jaiden_queue";
const SETTINGS = "eclipse_discord_jaiden_settings";
const ROSTER = "eclipse_discord_jaiden_roster";

function channelFromThread(threadId) {
  const match = /^discord:guild:\d+:channel:(\d+)$/.exec(String(threadId || ""));
  return match ? match[1] : null;
}

function createDiscordJaidenRuntime({ db, pickLine, send, logger = console } = {}) {
  if (!db?.query || !db?.getBanatThreadTarget || !db?.setBanatThreadTarget || !db?.clearBanatThreadTarget) {
    throw new TypeError("Discord Jaiden requires ECLIPSE database target APIs.");
  }
  if (typeof pickLine !== "function" || typeof send !== "function") {
    throw new TypeError("Discord Jaiden requires personality and Discord send adapters.");
  }
  let schema = null;
  let stopped = false;
  const workers = new Map();

  async function ensureSchema() {
    if (!schema) {
      schema = (async () => {
        if (db.connect) await db.connect();
        await db.query("CREATE TABLE IF NOT EXISTS eclipse_discord_jaiden_settings (thread_id TEXT PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT FALSE, updated_at BIGINT NOT NULL)");
        await db.query("CREATE TABLE IF NOT EXISTS eclipse_discord_jaiden_roster (id BIGSERIAL PRIMARY KEY, thread_id TEXT NOT NULL, user_id TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '', added_at BIGINT NOT NULL, last_targeted_at BIGINT NOT NULL DEFAULT 0, UNIQUE(thread_id,user_id))");
        await db.query("CREATE INDEX IF NOT EXISTS eclipse_discord_jaiden_roster_rotation ON eclipse_discord_jaiden_roster(thread_id,last_targeted_at,id)");
        await db.query("CREATE TABLE IF NOT EXISTS eclipse_discord_jaiden_queue (id BIGSERIAL PRIMARY KEY, thread_id TEXT NOT NULL, target_id TEXT NOT NULL, channel_id TEXT NOT NULL, message TEXT NOT NULL, interval_ms INTEGER NOT NULL DEFAULT 3000, available_at BIGINT NOT NULL DEFAULT 0, typing_enabled BOOLEAN NOT NULL DEFAULT TRUE, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '', created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL)");
        await db.query("ALTER TABLE eclipse_discord_jaiden_queue ADD COLUMN IF NOT EXISTS available_at BIGINT NOT NULL DEFAULT 0");
        await db.query("ALTER TABLE eclipse_discord_jaiden_queue ADD COLUMN IF NOT EXISTS typing_enabled BOOLEAN NOT NULL DEFAULT TRUE");
        await db.query("CREATE INDEX IF NOT EXISTS eclipse_discord_jaiden_queue_pending ON eclipse_discord_jaiden_queue(thread_id,status,id)");
        // Never replay a send whose Discord acknowledgement was lost on process death.
        await db.query("UPDATE eclipse_discord_jaiden_queue SET status='unknown',last_error='Process stopped during send; not replayed to avoid duplicates.',updated_at=$1 WHERE status='sending'", [Date.now()]);
      })().catch(error => { schema = null; throw error; });
    }
    await schema;
  }

  async function enabled(threadId) {
    await ensureSchema();
    const r = await db.query("SELECT enabled FROM eclipse_discord_jaiden_settings WHERE thread_id=$1", [threadId]);
    return r.rows?.[0]?.enabled === true;
  }

  async function setEnabled(threadId, value) {
    await ensureSchema();
    await db.query("INSERT INTO eclipse_discord_jaiden_settings(thread_id,enabled,updated_at) VALUES($1,$2,$3) ON CONFLICT(thread_id) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=EXCLUDED.updated_at", [threadId, Boolean(value), Date.now()]);
  }

  async function getTarget(threadId) { return db.getBanatThreadTarget(threadId); }

  async function roster(threadId) {
    await ensureSchema();
    const r = await db.query("SELECT user_id,display_name,last_targeted_at FROM eclipse_discord_jaiden_roster WHERE thread_id=$1 ORDER BY id", [threadId]);
    return r.rows || [];
  }

  async function clearQueue(threadId, targetId = null) {
    await ensureSchema();
    if (targetId) return db.query("DELETE FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND target_id=$2 AND status='pending'", [threadId, targetId]);
    return db.query("DELETE FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND status='pending'", [threadId]);
  }

  async function enqueue(threadId, targetId, message, intervalMs = 3000, availableAt = Date.now(), typingEnabled = true) {
    await ensureSchema();
    const channelId = channelFromThread(threadId);
    if (stopped || !channelId || !targetId || !String(message || "").trim()) return false;
    await db.query("INSERT INTO eclipse_discord_jaiden_queue(thread_id,target_id,channel_id,message,interval_ms,available_at,typing_enabled,status,attempts,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'pending',0,$8,$8)", [
      threadId, targetId, channelId, String(message).slice(0, 1800),
      Math.max(0, Math.min(120000, Number(intervalMs) || 0)),
      Math.max(0, Number(availableAt) || 0), typingEnabled !== false, Date.now(),
    ]);
    void runWorker(threadId);
    return true;
  }

  const sleep = ms => new Promise(resolve => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    timer.unref?.();
  });

  async function runWorker(threadId) {
    if (stopped || workers.has(threadId)) return;
    const worker = { cancelled: false };
    workers.set(threadId, worker);
    try {
      while (!stopped && !worker.cancelled) {
        const selected = await db.query("SELECT id,target_id,channel_id,message,interval_ms,available_at,typing_enabled,attempts FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND status='pending' ORDER BY id LIMIT 1", [threadId]);
        const row = selected.rows?.[0];
        if (!row) break;
        const waitUntil = Math.max(0, Number(row.available_at || 0) - Date.now());
        if (waitUntil > 0) {
          await sleep(Math.min(waitUntil, 120000));
          continue;
        }
        const claim = await db.query("UPDATE eclipse_discord_jaiden_queue SET status='sending',attempts=attempts+1,updated_at=$2 WHERE id=$1 AND status='pending' RETURNING id", [row.id, Date.now()]);
        if (!claim.rowCount) continue;
        const target = await getTarget(threadId).catch(() => null);
        if (worker.cancelled || stopped) break;
        if (String(target?.target_user_id || "") !== String(row.target_id)) {
          await db.query("UPDATE eclipse_discord_jaiden_queue SET status='cancelled',updated_at=$2 WHERE id=$1", [row.id, Date.now()]);
          continue;
        }
        let result;
        try {
          result = await send({ channelId: String(row.channel_id), message: String(row.message), typing: row.typing_enabled === true, shouldSend: () => !stopped && !worker.cancelled });
        } catch (error) {
          result = { sent: false, retryable: false, message: error?.message || String(error) };
        }
        if (result?.sent === true) {
          await db.query("DELETE FROM eclipse_discord_jaiden_queue WHERE id=$1", [row.id]);
        } else if (result?.retryable === true && Number(row.attempts || 0) < 2 && !stopped && !worker.cancelled) {
          await db.query("UPDATE eclipse_discord_jaiden_queue SET status='pending',last_error=$2,updated_at=$3 WHERE id=$1", [row.id, String(result.message || "Temporary Discord error").slice(0, 400), Date.now()]);
          await sleep(Number(row.attempts || 0) === 0 ? 1500 : 4000);
        } else {
          await db.query("UPDATE eclipse_discord_jaiden_queue SET status='failed',last_error=$2,updated_at=$3 WHERE id=$1", [row.id, String(result?.message || "Send failed; not retried").slice(0, 400), Date.now()]);
          logger.warn?.("[DISCORD JAIDEN] Queue item " + row.id + " failed.");
        }
        if (!stopped && !worker.cancelled && Number(row.interval_ms) > 0) await sleep(Number(row.interval_ms));
      }
    } catch (error) {
      logger.error?.("[DISCORD JAIDEN] Queue worker failed:", error?.message || error);
    } finally {
      if (workers.get(threadId) === worker) workers.delete(threadId);
      if (!stopped) {
        db.query("SELECT 1 FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND status='pending' LIMIT 1", [threadId])
          .then(r => { if (r.rows?.length) void runWorker(threadId); })
          .catch(error => logger.warn?.("[DISCORD JAIDEN] Queue restart check failed:", error?.message || error));
      }
    }
  }

  function clearCooldown(threadId) {
    const worker = workers.get(threadId);
    if (worker) worker.cancelled = true;
    void clearQueue(threadId).catch(error => logger.warn?.("[DISCORD JAIDEN] Queue clear failed:", error?.message || error));
  }

  async function queueTargetReply(threadId, targetId, message, settings = {}) {
    if (stopped || !(await enabled(threadId))) return false;
    const current = await getTarget(threadId);
    if (String(current?.target_user_id || "") !== String(targetId || "")) return false;
    const interval = Math.max(3, Math.min(120, Number(settings.interval_seconds) || 3));
    return enqueue(threadId, targetId, message, interval * 1000, Date.now(), settings.typing_enabled !== false);
  }

  async function schedulePersonality({ threadId, targetId, targetName, context, shouldSend }) {
    if (shouldSend && !shouldSend()) return false;
    const settings = await db.getJaidenTargetCountdownSettings();
    if (!settings.personalityEnabled ||
        (context === "general" && !settings.openingTauntEnabled) ||
        (context !== "general" && !settings.interleavedTauntsEnabled)) return false;
    const current = await getTarget(threadId);
    if (String(current?.target_user_id || "") !== String(targetId)) return false;
    const message = pickLine({ threadId, targetName, context, fallbackName: "target", useCustomPools: settings.newBanatEnabled === true });
    const interval = Math.max(3, Math.min(120, Number(current.jaiden_interval_seconds) || 3));
    const mode = ["extend", "queue", "ignore"].includes(current.jaiden_cooldown_mode) ? current.jaiden_cooldown_mode : "extend";
    const job = { targetId, message };
    if (mode === "queue") return enqueue(threadId, targetId, message, interval * 1000, Date.now());
    if (mode === "ignore") {
      const pending = await db.query(
        "SELECT id FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND target_id=$2 AND status IN ('pending','sending') LIMIT 1",
        [threadId, targetId],
      );
      if (pending.rows?.length) return true;
    } else {
      await db.query(
        "DELETE FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND target_id=$2 AND status='pending'",
        [threadId, targetId],
      );
    }
    return enqueue(threadId, targetId, message, 0, Date.now() + interval * 1000);
  }

  async function rotate(threadId, previousId) {
    await ensureSchema();
    let r = await db.query("SELECT user_id,display_name FROM eclipse_discord_jaiden_roster WHERE thread_id=$1 AND user_id<>$2 ORDER BY last_targeted_at,added_at,id LIMIT 1", [threadId, String(previousId || "")]);
    let next = r.rows?.[0];
    if (!next) {
      r = await db.query("SELECT user_id,display_name FROM eclipse_discord_jaiden_roster WHERE thread_id=$1 ORDER BY last_targeted_at,added_at,id LIMIT 1", [threadId]);
      next = r.rows?.[0];
    }
    if (!next) return null;
    await db.query("UPDATE eclipse_discord_jaiden_roster SET last_targeted_at=$3 WHERE thread_id=$1 AND user_id=$2", [threadId, next.user_id, Date.now()]);
    await db.setBanatThreadTarget(threadId, next.user_id, "discord-jaiden-rotation", null, next.display_name);
    return next;
  }

  const countdown = createJaidenTargetCountdown({
    getTarget: getTarget,
    persistState: state => db.saveJaidenTargetCountdownState(state),
    loadState: threadId => db.getJaidenTargetCountdownState(threadId),
    loadAllStates: async () => {
      const r = await db.listJaidenTargetCountdownStates();
      const rows = (r || []).filter(item => String(item.threadId || "").startsWith("discord:guild:"));
      const flags = await Promise.all(rows.map(item => enabled(item.threadId)));
      return rows.filter((_item, index) => flags[index]);
    },
    deleteState: (threadId, targetId) => db.deleteJaidenTargetCountdownState(threadId, targetId),
    getResultsSettings: () => db.getJaidenTargetCountdownSettings(),
    getTargetName: async ({ savedName }) => String(savedName || ""),
    onPersonalityLine: schedulePersonality,
    onCancel: record => jaidenTargetRecords.recordEncounter(db, { ...record, threadName: "Discord " + record.threadId }),
    onComplete: async record => {
      await jaidenTargetRecords.recordEncounter(db, { ...record, threadName: "Discord " + record.threadId });
      const current = await getTarget(record.threadId);
      if (String(current?.target_user_id || "") !== String(record.targetId || "")) return;
      clearCooldown(record.threadId);
      await db.clearBanatThreadTarget(record.threadId);
      if (await enabled(record.threadId)) {
        const next = await rotate(record.threadId, record.targetId);
        if (next) logger.info?.("[DISCORD JAIDEN] Rotated to " + next.display_name + " in " + record.threadId);
      }
    },
    send: async (_api, message, threadId, shouldSend) => {
      if (shouldSend && !shouldSend()) return { sent: false };
      const channelId = channelFromThread(threadId);
      if (!channelId) return { sent: false, message: "Invalid Discord channel." };
      return send({ channelId, message: String(message), typing: false, shouldSend });
    },
  });

  async function add(threadId, userId, displayName, setBy, makeActive = false) {
    await ensureSchema();
    const id = String(userId || "").trim();
    const name = String(displayName || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!/^\d{6,32}$/.test(id) || !name) throw new Error("Choose a valid Discord member.");
    const namespaced = "discord:" + id;
    await db.query("INSERT INTO eclipse_discord_jaiden_roster(thread_id,user_id,display_name,added_at,last_targeted_at) VALUES($1,$2,$3,$4,0) ON CONFLICT(thread_id,user_id) DO UPDATE SET display_name=EXCLUDED.display_name", [threadId, namespaced, name, Date.now()]);
    const current = await getTarget(threadId);
    if (makeActive || !current?.target_user_id) {
      countdown.cancel(threadId);
      clearCooldown(threadId);
      await db.setBanatThreadTarget(threadId, namespaced, setBy, null, name);
    }
    return { user_id: namespaced, display_name: name };
  }

  async function remove(threadId, userId) {
    const namespaced = "discord:" + String(userId || "").trim();
    const current = await getTarget(threadId);
    await db.query("DELETE FROM eclipse_discord_jaiden_roster WHERE thread_id=$1 AND user_id=$2", [threadId, namespaced]);
    if (String(current?.target_user_id || "") === namespaced) {
      countdown.cancel(threadId);
      clearCooldown(threadId);
      await db.clearBanatThreadTarget(threadId);
      if (await enabled(threadId)) return rotate(threadId, namespaced);
    }
    return null;
  }

  async function handleCommand(event, sendToChild) {
    await ensureSchema();
    const requestId = String(event.request_id || "");
    const threadId = "discord:guild:" + String(event.guild_id || "") + ":channel:" + String(event.channel_id || "");
    const action = String(event.action || "line").toLowerCase();
    const reply = payload => sendToChild({ type: "jaiden_response", request_id: requestId, ...payload });
    if (!channelFromThread(threadId)) { await reply({ ok: false, error: "Jaiden Target requires a server text channel." }); return true; }
    try {
      if (action === "set" || action === "add") {
        if (!event.target_id || !event.target_name) throw new Error("Select a server member.");
        const result = await add(threadId, event.target_id, event.target_name, "discord:" + event.user_id, action === "set");
        await reply({ ok: true, message: action === "set" ? "Target set to " + result.display_name + "." : "Added " + result.display_name + " to the rotation roster." });
        return true;
      }
      if (action === "remove") {
        if (!event.target_id) throw new Error("Select the member to remove.");
        const next = await remove(threadId, event.target_id);
        await reply({ ok: true, message: next ? "Removed member. Next target: " + next.display_name + "." : "Member removed from the roster." });
        return true;
      }
      if (action === "list") {
        const [items, current] = await Promise.all([roster(threadId), getTarget(threadId)]);
        const lines = items.map((item, i) => (current?.target_user_id === item.user_id ? "▶ " : "") + (i + 1) + ". " + item.display_name);
        await reply({ ok: true, message: lines.length ? "Jaiden rotation roster:\n" + lines.join("\n") : "The Jaiden roster is empty." });
        return true;
      }
      if (action === "enable") {
        await setEnabled(threadId, true);
        const current = await getTarget(threadId);
        if (!current?.target_user_id) await rotate(threadId, "");
        await reply({ ok: true, message: "Jaiden Target enabled. The selected target's next message starts the inactivity timer." });
        return true;
      }
      if (action === "disable") {
        await setEnabled(threadId, false);
        countdown.cancel(threadId);
        clearCooldown(threadId);
        await reply({ ok: true, message: "Jaiden Target disabled; target and roster preserved." });
        return true;
      }
      if (action === "status") {
        const [isOn, current, items, queued] = await Promise.all([
          enabled(threadId), getTarget(threadId), roster(threadId),
          db.query("SELECT COUNT(*)::int AS n FROM eclipse_discord_jaiden_queue WHERE thread_id=$1 AND status='pending'", [threadId]),
        ]);
        const state = countdown.getStatus(threadId);
        await reply({ ok: true, message: [
          "Jaiden Target: " + (isOn ? "ON" : "OFF"),
          "Active target: " + String(current?.target_name || "none"),
          "Rotation roster: " + items.length + " member(s)",
          "Countdown: " + (state.active ? state.status + " " + state.completedCount + "/100" : "waiting for target activity"),
          "Queued personality replies: " + Number(queued.rows?.[0]?.n || 0),
        ].join("\n") });
        return true;
      }
      if (action === "force-start") {
        if (!(await enabled(threadId))) throw new Error("Enable Jaiden Target first.");
        const result = await countdown.forceStart(threadId, {});
        if (!result.started) throw new Error(result.reason === "NO_TARGET" ? "Set a target first." : "Could not start: " + result.reason);
        await reply({ ok: true, message: "Forced countdown started." });
        return true;
      }
      if (action === "stop") {
        const cancelled = countdown.cancel(threadId);
        if (cancelled) await db.deleteJaidenTargetCountdownState(threadId);
        clearCooldown(threadId);
        await reply({ ok: true, message: cancelled ? "Countdown cancelled; target and roster preserved. A fresh target message will start a new inactivity cycle." : "No active countdown." });
        return true;
      }
      if (action === "line") {
        const current = await getTarget(threadId);
        if (!current?.target_user_id) throw new Error("Set a target first.");
        await schedulePersonality({ threadId, targetId: current.target_user_id, targetName: current.target_name || "target", context: String(event.context || "general") });
        await reply({ ok: true, message: "Personality reply queued with this channel's cooldown settings." });
        return true;
      }
      throw new Error("Choose a valid Jaiden action.");
    } catch (error) {
      await reply({ ok: false, error: String(error?.message || "Jaiden action failed.").slice(0, 400) });
      return true;
    }
  }

  async function onMessage(event) {
    if (stopped) return false;
    const threadId = "discord:guild:" + String(event.guild_id || "") + ":channel:" + String(event.channel_id || "");
    if (!channelFromThread(threadId) || !(await enabled(threadId))) return false;
    const senderId = "discord:" + String(event.user_id || "");
    if (!/^discord:\d{6,32}$/.test(senderId)) return false;
    await countdown.onMessage({ api: {}, threadId, senderId, messageBody: String(event.message || "").slice(0, 2000) });
    return true;
  }

  async function start() {
    stopped = false;
    await ensureSchema();
    const result = await countdown.start({});
    const pending = await db.query("SELECT DISTINCT thread_id FROM eclipse_discord_jaiden_queue WHERE status='pending' AND thread_id LIKE 'discord:guild:%'");
    for (const row of pending.rows || []) void runWorker(String(row.thread_id));
    return result;
  }

  function stop() {
    stopped = true;
    countdown.stop();
    for (const worker of workers.values()) worker.cancelled = true;
    workers.clear();
  }

  return Object.freeze({ handleCommand, onMessage, start, stop, clearCooldown, isEnabled: enabled, queueTargetReply });
}

module.exports = { createDiscordJaidenRuntime, channelFromThread };
