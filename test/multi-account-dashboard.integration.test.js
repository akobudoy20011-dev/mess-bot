"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMultiAccountDashboard } = require("../multiAccountDashboard");

function createHarness(poolOverride = null) {
  const routes = new Map();
  const sessions = new Map();
  const configs = new Map();
  const groupSettings = new Map();
  const jobs = [];
  const bans = new Map();
  const tempAdmins = new Map();
  const calls = { a: [], b: [] };
  const apis = {};
  const app = {};
  for (const method of ["get", "post", "put", "delete"]) {
    app[method] = (path, ...handlers) => routes.set(method.toUpperCase() + " " + path, handlers[handlers.length - 1]);
  }
  const fakePool = {
    async query(sql, params = []) {
      const q = String(sql).replace(/\s+/g, " ").trim();
      if (/^(CREATE|ALTER|UPDATE eclipse_account_jobs SET status = 'pending'|CREATE INDEX)/i.test(q)) return { rows: [] };
      if (q.startsWith("INSERT INTO messenger_account_sessions")) {
        sessions.set(params[0], { id: params[0], label: params[1], enabled: params[2], status: params[3], envelope: JSON.parse(params[4]), createdAt: params[5] || new Date().toISOString() });
        return { rows: [] };
      }
      if (q.startsWith("SELECT id, label, enabled, status, created_at AS")) {
        if (q.includes("WHERE id = $1")) {
          const s = sessions.get(params[0]);
          return { rows: s ? [{ id:s.id,label:s.label,enabled:s.enabled,status:s.status,createdAt:s.createdAt }] : [] };
        }
        return { rows: [...sessions.values()].map(s=>({id:s.id,label:s.label,enabled:s.enabled,status:s.status,createdAt:s.createdAt})) };
      }
      if (q.startsWith("SELECT session_envelope")) {
        const s = sessions.get(params[0]); return { rows: s ? [{ session_envelope:s.envelope }] : [] };
      }
      if (q.startsWith("UPDATE messenger_account_sessions SET status")) {
        const s=sessions.get(params[0]); if(s) s.status=params[1]; return { rows:[] };
      }
      if (q.startsWith("INSERT INTO messenger_account_config")) { configs.set(params[0],JSON.parse(params[1])); return {rows:[]}; }
      if (q.startsWith("SELECT config FROM messenger_account_config")) return { rows: configs.has(params[0]) ? [{config:configs.get(params[0])}] : [] };
      if (q.startsWith("INSERT INTO eclipse_account_group_state")) {
        const key=params[0]+":"+params[1]; groupSettings.set(key,{...(groupSettings.get(key)||{}),...JSON.parse(params[2])});
        return {rows:[{settings:groupSettings.get(key),updated_at:new Date().toISOString()}]};
      }
      if (q.startsWith("SELECT settings, updated_at FROM eclipse_account_group_state")) {
        const row=groupSettings.get(params[0]+":"+params[1]); return {rows:row?[{settings:row,updated_at:new Date().toISOString()}]:[]};
      }
      if (q.startsWith("INSERT INTO eclipse_account_analytics")) return {rows:[]};
      if (q.startsWith("SELECT events_received")) return {rows:[]};
      if (q.startsWith("INSERT INTO eclipse_account_jobs")) {
        const scheduled = q.includes("'pending'") && q.includes("scheduled_at");
        const row={job_id:jobs.length+1,account_id:params[0],thread_id:params[1],target_user_id:params[2],action:"nickname",status:scheduled?"pending":"running",payload:params[3]?JSON.parse(params[3]):{},scheduled_at:scheduled?params[4]:null,attempts:0};
        jobs.push(row); return {rows:[{job_id:row.job_id,status:row.status,scheduled_at:row.scheduled_at}]};
      }
      if (q.startsWith("SELECT job_id, thread_id, target_user_id, action, status, detail, payload, scheduled_at, attempts, created_at, updated_at FROM eclipse_account_jobs")) return {rows:jobs.filter(j=>j.account_id===params[0]).map(j=>({...j,created_at:new Date().toISOString()}))};
      if (q.startsWith("UPDATE eclipse_account_jobs SET status = 'completed'")) { const j=jobs.find(x=>x.job_id===params[0]); if(j){j.status="completed";j.detail=params[1];} return {rows:[]}; }
      if (q.startsWith("UPDATE eclipse_account_jobs SET status = 'failed'")) { const j=jobs.find(x=>x.job_id===params[0]); if(j){j.status="failed";j.detail=params[1];} return {rows:[]}; }
      if (q.startsWith("UPDATE eclipse_account_jobs")) { const j=jobs.find(x=>x.job_id===params[0]); if(j){j.status=params[1];j.detail=params[2];} return {rows:[]}; }
      if (q.startsWith("INSERT INTO eclipse_account_bans")) { bans.set(params[0]+":"+params[1]+":"+params[2],{account_id:params[0],thread_id:params[1],user_id:params[2],reason:params[3]}); return {rows:[]}; }
      if (q.startsWith("SELECT thread_id, user_id, reason, created_at FROM eclipse_account_bans")) return {rows:[...bans.values()].filter(x=>x.account_id===params[0])};
      if (q.startsWith("DELETE FROM eclipse_account_bans")) { bans.delete(params[0]+":"+params[1]+":"+params[2]); return {rows:[]}; }
      if (q.startsWith("INSERT INTO eclipse_account_temp_admins")) { tempAdmins.set(params[0]+":"+params[1]+":"+params[2],{account_id:params[0],thread_id:params[1],user_id:params[2],expires_at:params[3],status:"active"}); return {rows:[]}; }
      if (q.startsWith("SELECT thread_id, user_id, expires_at, status, created_at FROM eclipse_account_temp_admins")) return {rows:[...tempAdmins.values()].filter(x=>x.account_id===params[0])};
      if (q.startsWith("UPDATE eclipse_account_temp_admins")) { const x=tempAdmins.get(params[0]+":"+params[1]+":"+params[2]); if(x)x.status="revoked"; return {rows:[]}; }
      if (q.startsWith("DELETE FROM eclipse_account_group_state") || q.startsWith("DELETE FROM eclipse_account_analytics") || q.startsWith("DELETE FROM eclipse_account_jobs") || q.startsWith("DELETE FROM eclipse_account_temp_admins")) return {rows:[]};
      if (q.startsWith("DELETE FROM messenger_account_sessions")) { sessions.delete(params[0]); configs.delete(params[0]); return {rows:[]}; }
      throw new Error("Unexpected test SQL: " + q);
    }
  };
  const pool = poolOverride || fakePool;
  const connector = async ({account}) => {
    const id=String(account.label).endsWith("a") ? "a" : "b";
    const api = {
      accountId:id,
      getCurrentUserID:()=>id==="a"?"111111":"222222",
      getThreadList:(_limit,_timestamp,_tags,cb)=>cb(null,[{threadID:"123456789",name:id==="a"?"Group A":"Group B",isGroup:true,participantIDs:["333333"]}]),
      getThreadInfo:(threadID,cb)=>cb(null,{threadID,participantIDs:["333333",id==="a"?"111111":"222222"],adminIDs:[id==="a"?"111111":"222222"],name:"Group "+id}),
      sendMessage:(message,threadID,cb)=>{calls[id].push({type:"send",message,threadID});cb(null,{messageID:"sent"});},
      changeNickname:(nickname,threadID,userID,cb)=>{calls[id].push({type:"nickname",nickname,threadID,userID});cb(null,{});},
      removeUserFromGroup:(userID,threadID,cb)=>{calls[id].push({type:"remove",userID,threadID});cb(null,{});},
      setTitle:(title,threadID,cb)=>{calls[id].push({type:"title",title,threadID});cb(null,{});},
      changeAdminStatus:(threadID,userID,status,cb)=>{calls[id].push({type:"admin",threadID,userID,status});cb(null,{});}
    };
    apis[id]=api;
    return {api,close:async()=>{}};
  };
  const runtime=registerMultiAccountDashboard({app,auth:(_req,_res,next)=>next?.(),pool,onMessage:async()=>false,connector,logger:{info(){},warn(){},error(){}}});
  async function invoke(method,path,{params={},body={},query={}}={}) {
    const handler=routes.get(method+" "+path);
    assert.ok(handler,"Missing route "+method+" "+path);
    const res={statusCode:200,payload:null,status(code){this.statusCode=code;return this;},json(payload){this.payload=payload;return this;}};
    await handler({params,body,query},res);
    return res;
  }
  return {runtime,invoke,calls,apis,configs,groupSettings};
}

test("account routes isolate group discovery, broadcast, nickname, moderation, and settings", async () => {
  const previous=process.env.MULTI_ACCOUNT_ENCRYPTION_KEY;
  process.env.MULTI_ACCOUNT_ENCRYPTION_KEY="ab".repeat(32);
  const h=createHarness();
  try {
    await h.runtime.initialize();
    for (const id of ["a","b"]) {
      const added=await h.invoke("POST","/api/dashboard/accounts",{body:{label:"Account "+id,appState:[{key:"c_user",value:id,domain:".facebook.com"}]}});
      assert.equal(added.statusCode,201);
      const accountId=added.payload.account.id;
      // Stable test IDs keep the two account runtimes easy to address.
      if (id==="a") h.aId=accountId; else h.bId=accountId;
      const connected=await h.invoke("POST","/api/dashboard/accounts/:id/connect",{params:{id:accountId}});
      assert.equal(connected.statusCode,202);
    }
    const bGroups=await h.invoke("GET","/api/dashboard/accounts/:id/groups",{params:{id:h.bId}});
    assert.equal(bGroups.payload.groups[0].name,"Group B");
    const sent=await h.invoke("POST","/api/dashboard/accounts/:id/broadcast",{params:{id:h.bId},body:{threadIDs:["123456789"],message:"only Bot B"}});
    assert.equal(sent.payload.sent,1);
    assert.deepEqual(h.calls.a,[]);
    assert.equal(h.calls.b[0].message,"only Bot B");

    await h.invoke("PUT","/api/dashboard/accounts/:id/settings",{params:{id:h.bId},body:{settings:{moderationEnabled:true,adminUserIds:["333333"],automationEnabled:false,banatLines:["B only"]}}});
    const aConfig=await h.invoke("GET","/api/dashboard/accounts/:id/config",{params:{id:h.aId}});
    const bConfig=await h.invoke("GET","/api/dashboard/accounts/:id/config",{params:{id:h.bId}});
    assert.deepEqual(aConfig.payload.config,{});
    assert.equal(bConfig.payload.config.moderationEnabled,true);
    assert.deepEqual(bConfig.payload.config.adminUserIds,["333333"]);
    await h.invoke("POST","/api/dashboard/accounts/:id/groups/:threadID/title",{params:{id:h.bId,threadID:"123456789"},body:{title:"B renamed"}});
    assert.equal(h.calls.b.some(x=>x.type==="title"&&x.title==="B renamed"),true);
    const memberRemoval=await h.invoke("POST","/api/dashboard/accounts/:id/groups/:threadID/members/:userID/remove",{params:{id:h.bId,threadID:"123456789",userID:"333333"}});
    assert.equal(memberRemoval.payload.removedUserID,"333333");
    assert.equal(h.calls.a.length,0);
    await h.invoke("POST","/api/dashboard/accounts/:id/nickname-jobs",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",nickname:"Scoped"}});
    assert.equal(h.calls.b.some(x=>x.type==="nickname"&&x.nickname==="Scoped"),true);
    const scheduled=await h.invoke("POST","/api/dashboard/accounts/:id/nickname-jobs",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",nickname:"Later",scheduledAt:new Date(Date.now()+60000).toISOString()}});
    assert.equal(scheduled.statusCode,202);
    assert.equal(scheduled.payload.scheduled,true);
    assert.equal(h.calls.a.length,0);

    const ban=await h.invoke("POST","/api/dashboard/accounts/:id/moderation/ban",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",reason:"test"}});
    assert.equal(ban.payload.banned,true);
    assert.equal(h.calls.b.some(x=>x.type==="remove"&&x.userID==="333333"),true);
    assert.equal(h.calls.a.length,0);

    const grant=await h.invoke("POST","/api/dashboard/accounts/:id/temporary-admins",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",durationMinutes:30}});
    assert.equal(grant.statusCode,201);
    assert.equal(h.calls.b.some(x=>x.type==="admin"&&x.status===true),true);
    const revoke=await h.invoke("DELETE","/api/dashboard/accounts/:id/temporary-admins/:threadID/:userID",{params:{id:h.bId,threadID:"123456789",userID:"333333"}});
    assert.equal(revoke.payload.revoked,true);
    assert.equal(h.calls.b.some(x=>x.type==="admin"&&x.status===false),true);
    assert.equal(h.calls.a.length,0);

    await h.invoke("POST","/api/dashboard/accounts/:id/livechat/:threadID/open",{params:{id:h.bId,threadID:"123456789"}});
    const chatSend=await h.invoke("POST","/api/dashboard/accounts/:id/livechat/:threadID/send",{params:{id:h.bId,threadID:"123456789"},body:{message:"live chat B"}});
    assert.equal(chatSend.payload.sent,true);
    const chatPoll=await h.invoke("GET","/api/dashboard/accounts/:id/livechat/:threadID",{params:{id:h.bId,threadID:"123456789"},query:{after:"0"}});
    assert.equal(chatPoll.payload.messages.some(m=>m.text==="live chat B"),true);
    assert.equal(h.calls.a.length,0);

    await h.invoke("PUT","/api/dashboard/accounts/:id/groups/:threadID/settings",{params:{id:h.bId,threadID:"123456789"},body:{settings:{notes:"private B"}}});
    const aGroup=await h.invoke("GET","/api/dashboard/accounts/:id/groups/:threadID",{params:{id:h.aId,threadID:"123456789"}});
    const bGroup=await h.invoke("GET","/api/dashboard/accounts/:id/groups/:threadID",{params:{id:h.bId,threadID:"123456789"}});
    assert.deepEqual(aGroup.payload.settings,{});
    assert.equal(bGroup.payload.settings.notes,"private B");

    await h.invoke("POST","/api/dashboard/accounts/:id/disconnect",{params:{id:h.bId}});
    const disconnectedSend=await h.invoke("POST","/api/dashboard/accounts/:id/send",{params:{id:h.bId},body:{threadID:"123456789",message:"must not fall back"}});
    assert.equal(disconnectedSend.statusCode,409);
    assert.equal(h.calls.a.length,0);
  } finally {
    await h.runtime.shutdown();
    if(previous===undefined) delete process.env.MULTI_ACCOUNT_ENCRYPTION_KEY; else process.env.MULTI_ACCOUNT_ENCRYPTION_KEY=previous;
  }
});


if (process.env.TEST_DATABASE_URL) {
  test("real PostgreSQL integration: Bot B operations remain isolated from Bot A", async () => {
    const { Pool } = require("pg");
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 3 });
    const previous=process.env.MULTI_ACCOUNT_ENCRYPTION_KEY;
    process.env.MULTI_ACCOUNT_ENCRYPTION_KEY="cd".repeat(32);
    const h=createHarness(pool);
    let restarted = null;
    try {
      await h.runtime.initialize();
      await pool.query("TRUNCATE TABLE messenger_account_sessions CASCADE");
      await pool.query("TRUNCATE TABLE eclipse_account_group_state, eclipse_account_analytics, eclipse_account_jobs, eclipse_account_bans, eclipse_account_temp_admins, eclipse_account_spam_warnings RESTART IDENTITY");
      for (const id of ["a","b"]) {
        const added=await h.invoke("POST","/api/dashboard/accounts",{body:{label:"Account "+id,appState:[{key:"c_user",value:id,domain:".facebook.com"}]}});
        assert.equal(added.statusCode,201);
        const accountId=added.payload.account.id;
        if (id==="a") h.aId=accountId; else h.bId=accountId;
        const connected=await h.invoke("POST","/api/dashboard/accounts/:id/connect",{params:{id:accountId}});
        assert.equal(connected.statusCode,202);
      }
      await h.invoke("PUT","/api/dashboard/accounts/:id/settings",{params:{id:h.bId},body:{settings:{moderationEnabled:true,adminUserIds:["333333"],automationEnabled:false,banatLines:["B only"]}}});
      const title=await h.invoke("POST","/api/dashboard/accounts/:id/groups/:threadID/title",{params:{id:h.bId,threadID:"123456789"},body:{title:"Real DB B"}});
      assert.equal(title.payload.title,"Real DB B");
      const nickname=await h.invoke("POST","/api/dashboard/accounts/:id/nickname-jobs",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",nickname:"Real DB nickname"}});
      assert.equal(nickname.payload.status,"completed");
      const scheduled=await h.invoke("POST","/api/dashboard/accounts/:id/nickname-jobs",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",nickname:"Later DB",scheduledAt:new Date(Date.now()+60000).toISOString()}});
      assert.equal(scheduled.statusCode,202);
      const ban=await h.invoke("POST","/api/dashboard/accounts/:id/moderation/ban",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",reason:"integration"}});
      assert.equal(ban.payload.banned,true);
      const grant=await h.invoke("POST","/api/dashboard/accounts/:id/temporary-admins",{params:{id:h.bId},body:{threadID:"123456789",userID:"333333",durationMinutes:30}});
      assert.equal(grant.statusCode,201);
      const broadcast=await h.invoke("POST","/api/dashboard/accounts/:id/broadcast",{params:{id:h.bId},body:{threadIDs:["123456789"],message:"database isolated"}});
      assert.equal(broadcast.payload.sent,1);
      await h.invoke("PUT","/api/dashboard/accounts/:id/groups/:threadID/settings",{params:{id:h.bId,threadID:"123456789"},body:{settings:{notes:"persisted B",archived:true}}});
      const rows=await pool.query("SELECT account_id, thread_id, settings FROM eclipse_account_group_state ORDER BY account_id");
      assert.equal(rows.rows.length,1);
      assert.equal(rows.rows[0].account_id,h.bId);
      assert.equal(rows.rows[0].settings.notes,"persisted B");
      assert.deepEqual(h.calls.a,[]);
      assert.equal(h.calls.b.some(x=>x.type==="send"&&x.message==="database isolated"),true);

      // Simulate a crash after the scheduler claimed a due job. A fresh
      // runtime must requeue the persisted running row and resume it.
      await pool.query("UPDATE eclipse_account_jobs SET status = 'running', scheduled_at = NOW() - INTERVAL '1 second' WHERE job_id = $1 AND account_id = $2", [scheduled.payload.job_id, h.bId]);
      await h.runtime.shutdown();
      restarted=createHarness(pool);
      await restarted.runtime.initialize();
      const reconnected=await restarted.invoke("POST","/api/dashboard/accounts/:id/connect",{params:{id:h.bId}});
      assert.equal(reconnected.statusCode,202);
      await restarted.runtime.runDueJobs();
      const resumed=await pool.query("SELECT status, attempts FROM eclipse_account_jobs WHERE job_id = $1 AND account_id = $2", [scheduled.payload.job_id, h.bId]);
      assert.equal(resumed.rows[0].status,"completed");
      assert.equal(Number(resumed.rows[0].attempts),1);
      assert.equal(restarted.calls.b.some(x=>x.type==="nickname"&&x.nickname==="Later DB"),true);
      assert.deepEqual(restarted.calls.a,[]);
      await restarted.runtime.shutdown();
    } finally {
      await h.runtime.shutdown();
      if (restarted) await restarted.runtime.shutdown();
      await pool.end();
      if(previous===undefined) delete process.env.MULTI_ACCOUNT_ENCRYPTION_KEY; else process.env.MULTI_ACCOUNT_ENCRYPTION_KEY=previous;
    }
  });
}
