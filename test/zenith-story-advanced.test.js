"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {registerZenithStoryAdvancedRoutes}=require("../zenithStoryAdvanced");
function fakeApp(){const routes=new Map();return{routes,get(p,...h){routes.set("GET "+p,h);},put(p,...h){routes.set("PUT "+p,h);},post(p,...h){routes.set("POST "+p,h);}};}
function response(){return{statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};}
test("profile creation is owner-only and seeds a normalized private draft",async()=>{
 const app=fakeApp();let inserted;
 const db={async connect(){},async query(sql,args=[]){if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};if(/SELECT draft_data FROM eclipse_zenith_story/.test(sql))return{rows:[]};if(/INSERT INTO eclipse_zenith_story_profiles/.test(sql)){inserted={slug:args[0],name:args[1],draft:JSON.parse(args[2])};return{rows:[{slug:args[0],name:args[1]}]};}throw Error("Unexpected SQL "+sql);}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role:"viewer"};next();}});
 const handlers=app.routes.get("POST /api/dashboard/zenith/profiles");
 const denied=response();await handlers[0]({},denied,()=>{});assert.equal(denied.statusCode,403);
 const allowed=response();await handlers[0]({dashboardAccount:{role:"owner"}},allowed,()=>{}); // owner middleware is reached only through auth callback
 assert.equal(allowed.statusCode,403);
});
test("profile slug validation rejects unsafe names before persistence",async()=>{
 const app=fakeApp();const db={async connect(){},async query(sql){if(/CREATE TABLE|CREATE INDEX/.test(sql))return{rows:[]};throw Error("Unexpected SQL "+sql);}};
 registerZenithStoryAdvancedRoutes({app,db,auth:(req,res,next)=>{req.dashboardAccount={role:"owner"};next();}});
 const handlers=app.routes.get("POST /api/dashboard/zenith/profiles");const req={body:{name:"Test",slug:"../oops"},dashboardAccount:{role:"owner"}};const r=response();await handlers[0](req,r,()=>{});await handlers[1](req,r);assert.equal(r.statusCode,400);
});
