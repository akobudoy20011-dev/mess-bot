"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {registerZenithStoryAdvancedRoutes}=require("../zenithStoryAdvanced");
function fakeApp(){const routes=new Map();return{routes,get(p,...h){routes.set("GET "+p,h);},put(p,...h){routes.set("PUT "+p,h);},post(p,...h){routes.set("POST "+p,h);}};}
function response(){return{statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;},send(v){this.body=v;return this;},end(){this.ended=true;return this;}};}
async function invoke(handlers,req){const res=response();await handlers[0](req,res,()=>handlers[1](req,res));return res;}
test("profile creation is owner-only and seeds a normalized private draft",async()=>{
 const app=fakeApp();let role="viewer",inserted;
 const db={async connect(){},async query(sql,args=[]){if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};if(/SELECT draft_data FROM eclipse_zenith_story/.test(sql))return{rows:[]};if(/INSERT INTO eclipse_zenith_story_profiles/.test(sql)){inserted={slug:args[0],name:args[1],draft:JSON.parse(args[2])};return{rows:[{slug:args[0],name:args[1]}]};}throw Error("Unexpected SQL "+sql);}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role};return next();}});
 const handlers=app.routes.get("POST /api/dashboard/zenith/profiles");
 const denied=await invoke(handlers,{body:{name:"A story",slug:"a-story"}});assert.equal(denied.statusCode,403);assert.equal(inserted,undefined);
 role="owner";const allowed=await invoke(handlers,{body:{name:"A story",slug:"a-story"}});assert.equal(allowed.statusCode,201);assert.equal(inserted.slug,"a-story");assert.equal(inserted.draft.portals.length,7);
});
test("profile slug validation rejects unsafe names before persistence",async()=>{
 const app=fakeApp();const db={async connect(){},async query(){throw Error("Invalid slug must not reach the database");}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role:"owner"};return next();}});
 const r=await invoke(app.routes.get("POST /api/dashboard/zenith/profiles"),{body:{name:"Test",slug:"../oops"}});
 assert.equal(r.statusCode,400);assert.match(r.body.error,/URL-safe slug/);
});
test("scheduled publication rejects past times and permits cancellation",async()=>{
 const app=fakeApp();let saved;
 const db={async connect(){},async query(sql,args=[]){if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};if(/UPDATE eclipse_zenith_story_profiles SET scheduled_publish_at/.test(sql)){saved=args[1];return{rows:[{scheduled_publish_at:args[1]}]};}throw Error("Unexpected SQL "+sql);}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role:"owner"};return next();}});
 const handler=app.routes.get("PUT /api/dashboard/zenith/profiles/:slug/schedule");
 const invalid=await invoke(handler,{params:{slug:"a-story"},body:{publishAt:"2020-01-01T00:00:00.000Z"}});assert.equal(invalid.statusCode,400);
 const cancelled=await invoke(handler,{params:{slug:"a-story"},body:{publishAt:null}});assert.equal(cancelled.body.ok,true);assert.equal(saved,null);
});

test("ZENITH media uploads persist bytes in Neon without external storage credentials",async()=>{
 const app=fakeApp();let stored;
 const db={async connect(){},async query(sql,args=[]){
  if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};
  if(/INSERT INTO eclipse_zenith_story_media/.test(sql)){stored={id:args[0],mime:args[1],name:args[2],size:args[3],hash:args[4],data:args[5]};return{rows:[]};}
  throw Error("Unexpected SQL "+sql);
 }};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role:"owner"};return next();}});
 const handlers=app.routes.get("POST /api/dashboard/zenith/media");
 const req={headers:{"content-type":"image/png"},body:Buffer.from("image-bytes")};
 const res=response();
 await handlers[0](req,res,()=>handlers[2](req,res));
 assert.equal(res.statusCode,201);assert.equal(res.body.ok,true);
 assert.equal(stored.mime,"image/png");assert.deepEqual(stored.data,req.body);assert.equal(stored.size,req.body.length);
 assert.equal(res.body.url,"/api/zenith/media/"+stored.id);
});
test("ZENITH media download serves stored bytes with safe content headers",async()=>{
 const app=fakeApp();const bytes=Buffer.from("audio-bytes");
 const db={async connect(){},async query(sql){if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};if(/SELECT mime_type,file_name,byte_size,data FROM eclipse_zenith_story_media/.test(sql))return{rows:[{mime_type:"audio/mpeg",file_name:"song.mp3",byte_size:bytes.length,data:bytes}]};throw Error("Unexpected SQL "+sql);}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>next()});
 const res=await invoke(app.routes.get("GET /api/zenith/media/:id"),{params:{id:"123e4567-e89b-42d3-a456-426614174000"}});
 assert.deepEqual(res.body,bytes);assert.equal(res.headers["Content-Type"],"audio/mpeg");assert.equal(res.headers["X-Content-Type-Options"],"nosniff");
});
