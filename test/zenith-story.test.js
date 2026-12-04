"use strict";
const test=require("node:test");const assert=require("node:assert/strict");
const {DEFAULT_STORY,normalizeStory,registerZenithStoryRoutes}=require("../zenithStory");
test("default ZENITH story retains its seven portals and ten chapters",()=>{assert.equal(DEFAULT_STORY.portals.length,7);assert.equal(DEFAULT_STORY.chapters.length,10);assert.equal(DEFAULT_STORY.reasons.length,10);});
test("story normalization limits text, rejects unsafe URLs and clamps stars",()=>{const s=normalizeStory({...DEFAULT_STORY,heroCopy:"x".repeat(5000),backgroundMusicUrl:"javascript:alert(1)",memories:[{title:"One",caption:"Two",imageUrl:"http://bad.test/a"}],stars:[{x:500,y:-4,label:"Star",title:"Title",message:"Note"}],theme:{bg:"red",wine:"#123456"}});assert.equal(s.heroCopy.length,1200);assert.equal(s.backgroundMusicUrl,"");assert.equal(s.memories[0].imageUrl,"");assert.equal(s.stars[0].x,97);assert.equal(s.stars[0].y,3);assert.equal(s.theme.bg,DEFAULT_STORY.theme.bg);assert.equal(s.theme.wine,"#123456");assert.equal(normalizeStory({...DEFAULT_STORY,letterClosing:""}).letterClosing,"");});
test("normalization rejects oversized collections and invalid entries",()=>{assert.throws(()=>normalizeStory({...DEFAULT_STORY,portals:Array(13).fill({title:"x"})}),/at most 12/);assert.throws(()=>normalizeStory({...DEFAULT_STORY,chapters:["bad"]}),/must be an object/);});
function fakeApp(){const routes=new Map();return{routes,get(p,...h){routes.set("GET "+p,h);},put(p,...h){routes.set("PUT "+p,h);},post(p,...h){routes.set("POST "+p,h);}};}
function res(){return{statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},status(n){this.statusCode=n;return this;},json(v){this.body=v;return this;}};}
test("version history endpoints require the dashboard auth middleware and return bounded snapshots",async()=>{const app=fakeApp();const db={async connect(){},async query(sql){if(/CREATE TABLE/.test(sql))return{rows:[]};if(/SELECT id,created_at FROM eclipse_zenith_story_versions/.test(sql))return{rows:[{id:3,created_at:"now"}]};if(/DELETE FROM eclipse_zenith_story_versions/.test(sql))return{rows:[]};throw Error("Unexpected SQL "+sql);}};registerZenithStoryRoutes({app,db,auth:(_q,_s,next)=>next()});const r=res();await app.routes.get("GET /api/dashboard/zenith/story/versions")[1]({},r);assert.equal(r.body.versions[0].id,3);});
test("draft stays private until explicit publish",async()=>{const app=fakeApp();let row=null;const db={async connect(){},async query(sql,args=[]){if(/CREATE TABLE/.test(sql))return{rows:[]};if(/INSERT INTO eclipse_zenith_story_versions/.test(sql))return{rows:[]};if(/DELETE FROM eclipse_zenith_story_versions/.test(sql))return{rows:[]};if(/SELECT id,created_at FROM eclipse_zenith_story_versions/.test(sql))return{rows:[]};if(/SELECT story_data FROM eclipse_zenith_story_versions/.test(sql))return{rows:[]};if(/SELECT published_data/.test(sql))return{rows:row?[{published_data:row.published_data,published_at:row.published_at}]:[]};if(/SELECT draft_data/.test(sql))return{rows:row?[row]:[]};if(/INSERT INTO eclipse_zenith_story/.test(sql)&&/VALUES \(1,\$1::jsonb\) ON CONFLICT/.test(sql)){row={...(row||{}),draft_data:JSON.parse(args[0]),updated_at:"now"};return{rows:[{updated_at:"now",published_at:row.published_at}]};}if(/UPDATE eclipse_zenith_story SET published_data=draft_data/.test(sql)){row={...row,published_data:row.draft_data,published_at:"now"};return{rows:[{updated_at:"now",published_at:"now"}]};}throw Error("Unexpected SQL "+sql);}};registerZenithStoryRoutes({app,db,auth:(_q,_s,next)=>next()});async function call(key,req={}){const hs=app.routes.get(key),r=res();let i=0;const next=async()=>{const h=hs[i++];if(h)return h(req,r,next);};await next();return r;}const before=await call("GET /api/zenith/story");assert.equal(before.body.published,false);const draft={...DEFAULT_STORY,heroCopy:"A new story"};assert.equal((await call("PUT /api/dashboard/zenith/story",{body:{story:draft}})).body.saved,true);assert.equal((await call("GET /api/zenith/story")).body.story.heroCopy,DEFAULT_STORY.heroCopy);await call("POST /api/dashboard/zenith/story/publish");assert.equal((await call("GET /api/zenith/story")).body.story.heroCopy,"A new story");});

test("story normalization accepts only canonical same-origin Neon media paths",()=>{
 const media="/api/zenith/media/123e4567-e89b-42d3-a456-426614174000";
 const story=normalizeStory({...DEFAULT_STORY,backgroundMusicUrl:media,memories:[{title:"Memory",caption:"Caption",imageUrl:media}],chapters:[{number:"01",title:"Chapter",description:"Audio",date:"",audioUrl:media}]});
 assert.equal(story.backgroundMusicUrl,media);assert.equal(story.memories[0].imageUrl,media);assert.equal(story.chapters[0].audioUrl,media);
 const rejected=normalizeStory({...DEFAULT_STORY,backgroundMusicUrl:"/private/file",memories:[{title:"Memory",caption:"Caption",imageUrl:"//evil.example/image"}]});
 assert.equal(rejected.backgroundMusicUrl,"");assert.equal(rejected.memories[0].imageUrl,"");
});

test("interactive Love Story content is normalized and safely bounded",()=>{
 const s=normalizeStory({...DEFAULT_STORY,openWhenLetters:[{title:"Miss me",prompt:"A note",message:"Hello"}],surprises:["A surprise"],countdownDate:"2027-01-01"});
 assert.equal(s.openWhenLetters[0].title,"Miss me");assert.equal(s.openWhenLetters[0].message,"Hello");assert.deepEqual(s.surprises,["A surprise"]);assert.equal(s.countdownDate,"2027-01-01");
 assert.throws(()=>normalizeStory({...DEFAULT_STORY,openWhenLetters:Array(13).fill({title:"x",prompt:"y",message:"z"})}),/at most 12/);
 assert.throws(()=>normalizeStory({...DEFAULT_STORY,surprises:Array(21).fill("x")}),/at most 20/);
});

test("ZENITH supports guided scene order, reveal modes, hidden scenes and choice endings",()=>{
 const s=normalizeStory({...DEFAULT_STORY,revealMode:"hold",revealEffect:"blur",revealItems:false,revealDuration:1900,revealDelay:900,sceneOrder:["ending","hero","ending","unknown"],hiddenScenes:["gallery","invalid"],endingQuestion:"A question?",endingVoiceUrl:"/api/zenith/media/123e4567-e89b-42d3-a456-426614174000",endingChoices:[{label:"Yes",message:"Always"}]});
 assert.equal(s.revealMode,"hold");assert.equal(s.revealEffect,"blur");assert.equal(s.revealItems,false);assert.equal(s.revealDuration,1800);assert.equal(s.revealDelay,800);
 assert.equal(s.sceneOrder[0],"ending");assert.equal(s.sceneOrder.length,13);assert.deepEqual(s.hiddenScenes,["gallery"]);
 assert.equal(s.endingQuestion,"A question?");assert.equal(s.endingVoiceUrl,"/api/zenith/media/123e4567-e89b-42d3-a456-426614174000");
 assert.deepEqual(s.endingChoices,[{label:"Yes",message:"Always"}]);
 const memory=normalizeStory({...DEFAULT_STORY,memories:[{title:"Memory",caption:"Caption",date:"2026-12-04",imageUrl:"",audioUrl:"/api/zenith/media/123e4567-e89b-42d3-a456-426614174000"}]});
 assert.equal(memory.memories[0].date,"2026-12-04");assert.equal(memory.memories[0].audioUrl,"/api/zenith/media/123e4567-e89b-42d3-a456-426614174000");
 const safe=normalizeStory({...DEFAULT_STORY,revealMode:"execute",revealEffect:"spin",revealDuration:0,revealDelay:-3,endingVoiceUrl:"javascript:alert(1)"});
 assert.equal(safe.revealMode,"guided");assert.equal(safe.revealEffect,"fade");assert.equal(safe.revealDuration,700);assert.equal(safe.revealDelay,0);assert.equal(safe.endingVoiceUrl,"");
});
