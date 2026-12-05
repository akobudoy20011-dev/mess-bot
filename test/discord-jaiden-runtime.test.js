"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createDiscordJaidenRuntime } = require("../discordJaidenRuntime");

function makeDb(seedQueue = []) {
  const targets = new Map();
  const enabled = new Map();
  const members = [];
  const queue = seedQueue.map((item, index) => ({ id: index + 1, attempts: 0, interval_ms: 0, ...item }));
  let nextQueueId = queue.length + 1;
  const db = {
    async connect() {},
    async getBanatThreadTarget(threadId) { return targets.get(threadId) || null; },
    async setBanatThreadTarget(threadId, userId, setBy, _bang, name) {
      const row = {
        thread_id: threadId, target_user_id: userId, target_name: name,
        set_by: setBy, jaiden_interval_seconds: 3, jaiden_cooldown_mode: "queue",
        jaiden_reply_mode: "always", jaiden_typing_enabled: true,
      };
      targets.set(threadId, row);
      return row;
    },
    async clearBanatThreadTarget(threadId) { targets.delete(threadId); },
    async getJaidenTargetCountdownSettings() {
      return { personalityEnabled: true, openingTauntEnabled: true, interleavedTauntsEnabled: true, newBanatEnabled: true };
    },
    async saveJaidenTargetCountdownState() {},
    async getJaidenTargetCountdownState() { return null; },
    async listJaidenTargetCountdownStates() { return []; },
    async deleteJaidenTargetCountdownState() {},
    async query(sql, params = []) {
      const q = String(sql).replace(/\s+/g, " ").trim();
      if (q.startsWith("CREATE ") || q.startsWith("ALTER ")) return { rows: [], rowCount: 0 };
      if (q.startsWith("UPDATE eclipse_discord_jaiden_queue SET status='unknown'")) {
        let count = 0;
        for (const item of queue) if (item.status === "sending") {
          item.status = "unknown"; item.last_error = "recovered as unknown"; count++;
        }
        return { rows: [], rowCount: count };
      }
      if (q.startsWith("INSERT INTO eclipse_discord_jaiden_settings")) {
        enabled.set(params[0], params[1]); return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("SELECT enabled FROM eclipse_discord_jaiden_settings")) {
        return { rows: enabled.has(params[0]) ? [{ enabled: enabled.get(params[0]) }] : [], rowCount: enabled.has(params[0]) ? 1 : 0 };
      }
      if (q.startsWith("INSERT INTO eclipse_discord_jaiden_roster")) {
        const existing = members.find(x => x.thread_id === params[0] && x.user_id === params[1]);
        if (existing) existing.display_name = params[2];
        else members.push({ thread_id: params[0], user_id: params[1], display_name: params[2], added_at: params[3], last_targeted_at: 0, id: members.length + 1 });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("SELECT user_id,display_name,last_targeted_at FROM eclipse_discord_jaiden_roster")) {
        return { rows: members.filter(x => x.thread_id === params[0]).sort((a,b)=>a.id-b.id), rowCount: 0 };
      }
      if (q.startsWith("DELETE FROM eclipse_discord_jaiden_roster")) {
        const before = members.length;
        for (let i = members.length - 1; i >= 0; i--) if (members[i].thread_id === params[0] && members[i].user_id === params[1]) members.splice(i,1);
        return { rows: [], rowCount: before - members.length };
      }
      if (q.startsWith("SELECT user_id,display_name FROM eclipse_discord_jaiden_roster") && q.includes("user_id<>$2")) {
        const rows = members.filter(x => x.thread_id === params[0] && x.user_id !== params[1]).sort((a,b)=>a.last_targeted_at-b.last_targeted_at || a.added_at-b.added_at || a.id-b.id);
        return { rows: rows.slice(0,1), rowCount: 0 };
      }
      if (q.startsWith("SELECT user_id,display_name FROM eclipse_discord_jaiden_roster")) {
        const rows = members.filter(x => x.thread_id === params[0]).sort((a,b)=>a.last_targeted_at-b.last_targeted_at || a.added_at-b.added_at || a.id-b.id);
        return { rows: rows.slice(0,1), rowCount: 0 };
      }
      if (q.startsWith("UPDATE eclipse_discord_jaiden_roster SET last_targeted_at")) {
        const item = members.find(x => x.thread_id === params[0] && x.user_id === params[1]);
        if (item) item.last_targeted_at = params[2];
        return { rows: [], rowCount: item ? 1 : 0 };
      }
      if (q.startsWith("INSERT INTO eclipse_discord_jaiden_queue")) {
        queue.push({ id: nextQueueId++, thread_id: params[0], target_id: params[1], channel_id: params[2], message: params[3], interval_ms: params[4], available_at: params[5], typing_enabled: params[6], status: "pending", attempts: 0 });
        return { rows: [], rowCount: 1 };
      }
      if (q.startsWith("SELECT id,target_id,channel_id,message,interval_ms,available_at,typing_enabled,attempts FROM eclipse_discord_jaiden_queue")) {
        const rows = queue.filter(x => x.thread_id === params[0] && x.status === "pending").sort((a,b)=>a.id-b.id);
        return { rows: rows.slice(0,1), rowCount: 0 };
      }
      if (q.startsWith("UPDATE eclipse_discord_jaiden_queue SET status='sending'")) {
        const item = queue.find(x => x.id === params[0] && x.status === "pending");
        if (item) { item.status = "sending"; item.attempts++; }
        return { rows: item ? [{ id: item.id }] : [], rowCount: item ? 1 : 0 };
      }
      if (q.startsWith("DELETE FROM eclipse_discord_jaiden_queue") && q.includes("WHERE thread_id=$1")) {
        const before = queue.length;
        for (let i=queue.length-1;i>=0;i--) if (queue[i].thread_id===params[0] && queue[i].status==="pending" && (!params[1] || queue[i].target_id===params[1])) queue.splice(i,1);
        return { rows: [], rowCount: before-queue.length };
      }
      if (q.startsWith("DELETE FROM eclipse_discord_jaiden_queue WHERE id=")) {
        const before=queue.length;
        for(let i=queue.length-1;i>=0;i--) if(queue[i].id===params[0]) queue.splice(i,1);
        return { rows: [], rowCount: before-queue.length };
      }
      if (q.startsWith("UPDATE eclipse_discord_jaiden_queue SET status='cancelled'")) {
        const item=queue.find(x=>x.id===params[0]); if(item)item.status="cancelled";
        return { rows: [], rowCount: item?1:0 };
      }
      if (q.startsWith("UPDATE eclipse_discord_jaiden_queue SET status='failed'")) {
        const item=queue.find(x=>x.id===params[0]); if(item)item.status="failed";
        return { rows: [], rowCount: item?1:0 };
      }
      if (q.startsWith("UPDATE eclipse_discord_jaiden_queue SET status='pending'")) {
        const item=queue.find(x=>x.id===params[0]); if(item)item.status="pending";
        return { rows: [], rowCount: item?1:0 };
      }
      if (q.startsWith("SELECT COUNT(*)::int AS n FROM eclipse_discord_jaiden_queue")) {
        return { rows: [{ n: queue.filter(x=>x.thread_id===params[0] && x.status==="pending").length }], rowCount: 1 };
      }
      if (q.startsWith("SELECT DISTINCT thread_id FROM eclipse_discord_jaiden_queue")) {
        return { rows: [...new Set(queue.filter(x=>x.status==="pending").map(x=>({thread_id:x.thread_id})))], rowCount: 0 };
      }
      if (q.startsWith("SELECT 1 FROM eclipse_discord_jaiden_queue")) {
        return { rows: queue.some(x=>x.thread_id===params[0] && x.status==="pending") ? [{ "?column?": 1 }] : [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  return { db, targets, enabled, members, queue };
}

async function command(runtime, action, extra = {}) {
  let response;
  await runtime.handleCommand({
    guild_id: "77", channel_id: "88", user_id: "99",
    request_id: action, action, ...extra,
  }, payload => { response = payload; });
  return response;
}

test("Discord Jaiden maintains a channel roster and rotates after the active target is removed", async () => {
  const { db, targets, enabled } = makeDb();
  const sent = [];
  const runtime = createDiscordJaidenRuntime({
    db,
    pickLine: () => "Jaiden test line",
    send: async payload => { sent.push(payload.message); return { sent: true }; },
    logger: { info() {}, warn() {}, error() {} },
  });
  const thread = "discord:guild:77:channel:88";
  let result = await command(runtime, "add", { target_id: "111111111111111111", target_name: "Alpha" });
  assert.equal(result.ok, true);
  assert.equal(targets.get(thread).target_name, "Alpha");
  await command(runtime, "add", { target_id: "222222222222222222", target_name: "Beta" });
  assert.equal(targets.get(thread).target_name, "Alpha", "adding a roster member must not steal the active target");
  await command(runtime, "enable");
  assert.equal(enabled.get(thread), true);
  result = await command(runtime, "remove", { target_id: "111111111111111111" });
  assert.equal(result.ok, true);
  assert.equal(targets.get(thread).target_name, "Beta", "removing the active target rotates to the next roster member");
  result = await command(runtime, "status");
  assert.match(result.message, /Jaiden Target: ON/);
  assert.match(result.message, /Active target: Beta/);
  await command(runtime, "line", { context: "laugh" });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(sent, ["Jaiden test line"]);
  runtime.stop();
});

test("Discord Jaiden resumes persisted pending queue items and never replays an ambiguous in-flight send", async () => {
  const thread = "discord:guild:77:channel:88";
  const { db, targets, queue } = makeDb([
    { thread_id: thread, target_id: "discord:111111111111111111", channel_id: "88", message: "pending reply", status: "pending" },
    { thread_id: thread, target_id: "discord:111111111111111111", channel_id: "88", message: "ambiguous reply", status: "sending" },
  ]);
  await db.setBanatThreadTarget(thread, "discord:111111111111111111", "test", null, "Alpha");
  const sent = [];
  const runtime = createDiscordJaidenRuntime({
    db,
    pickLine: () => "unused",
    send: async payload => { sent.push(payload.message); return { sent: true }; },
    logger: { info() {}, warn() {}, error() {} },
  });
  await runtime.start();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(sent, ["pending reply"]);
  assert.ok(queue.some(item => item.message === "ambiguous reply" && item.status === "unknown"));
  assert.ok(!queue.some(item => item.message === "pending reply"));
  runtime.stop();
});
