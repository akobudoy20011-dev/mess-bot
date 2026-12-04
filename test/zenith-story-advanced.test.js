"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {registerZenithStoryAdvancedRoutes}=require("../zenithStoryAdvanced");
function fakeApp(){const routes=new Map();return{routes,get(p,...h){routes.set("GET "+p,h);},put(p,...h){routes.set("PUT "+p,h);},post(p,...h){routes.set("POST "+p,h);}};}
function response(){return{statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};}
async function invoke(handlers,req){const res=response();await handlers[0](req,res,()=>handlers[1](req,res));return res;}
test("profile creation is owner-only and seeds a normalized private draft",async()=>{
 const app=fakeApp();let role="viewer",inserted;
 const db={async connect(){},async query(sql,args=[]){if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};if(/SELECT draft_data FROM eclipse_zenith_story/.test(sql))return{rows:[]};if(/INSERT INTO eclipse_zenith_story_profiles/.test(sql)){inserted={slug:args[0],name:args[1],draft:JSON.parse(args[2])};return{rows:[{slug:args[0],name:args[1]}]};}throw Error("Unexpected SQL "+sql);}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role};return next();}});
 const handlers=app.routes.get("POST /api/dashboard/zenith/profiles");
 const denied=await invoke(handlers,{body:{name:"A story",slug:"a-story"}});assert.equal(denied.statusCode,403);assert.equal(inserted,undefined);
 role="owner";const allowed=await invoke(handlers,{body:{name:"A story",slug:"a-story"}});assert.equal(allowed.statusCode,201);assert.equal(inserted.slug,"a-story");assert.equal(inserted.draft.portals.length,6);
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
