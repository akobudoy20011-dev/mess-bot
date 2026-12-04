"use strict";
const DEFAULT_STORY = Object.freeze({
  siteTitle:"ZENITH — For Baby",brand:"ZENITH",recipient:"baby",monthsaryLabel:"Ten months of us · Chapter X",
  gateEyebrow:"A private little universe",gateMessage:"Before you explore this little world, there's just one thing I want you to know…",
  heroEyebrow:"A universe, made for one",heroTitle:"For",heroAccent:"baby.",heroCopy:"Somewhere in this enormous universe, two lives found a way to become a story. This little world is a celebration of ours.",
  introEyebrow:"A note before you wander",introTitle:"Of all the places in this universe, I'd still find you.",introCopy:"Happy 10th monthsary, baby. I made this little universe for you — a place for the memories we keep, the words I want you to remember, and all the beautiful things still waiting for us.",
  portalHeading:"Explore our world.",portalSubtitle:"Every corner holds something. Take your time, baby. This place is yours.",
  portals:[
    {number:"01",title:"Memory Lane",description:"Little moments worth keeping forever.",target:"#gallery"},
    {number:"02",title:"Ten Chapters",description:"Ten months, ten spaces in our story.",target:"#chapters"},
    {number:"03",title:"Words for You",description:"A letter for the days you need a reminder.",target:"#letter"},
    {number:"04",title:"Our Constellation",description:"Tap the stars to discover little notes.",target:"#stars"},
    {number:"05",title:"Little Reasons",description:"Ten reasons, and still not nearly enough.",target:"#reasons"},
    {number:"06",title:"A Secret",description:"One last thing, hidden just for you.",target:"#secret"},
    {number:"07",title:"Open When",description:"Little letters for the days you need them.",target:"#openWhen"}
  ],
  galleryHeading:"A thousand moments. One favorite story.",gallerySubtitle:"Your photo collection is ready to be filled with the moments that feel most like you two.",
  memories:[
    {title:"The beginning",caption:"Photo memory one",date:"",imageUrl:"",audioUrl:""},{title:"Your smile",caption:"Photo memory two",date:"",imageUrl:"",audioUrl:""},
    {title:"That day",caption:"Photo memory three",date:"",imageUrl:"",audioUrl:""},{title:"Us, always",caption:"Photo memory four",date:"",imageUrl:"",audioUrl:""},
    {title:"Little things",caption:"Photo memory five",date:"",imageUrl:"",audioUrl:""},{title:"My favorite view",caption:"Photo memory six",date:"",imageUrl:"",audioUrl:""}
  ],
  timelineHeading:"Ten months. Ten chapters.",timelineSubtitle:"No need to know every date. Add a memory to each chapter whenever you want.",
  chapters:Array.from({length:10},(_,i)=>({number:String(i+1).padStart(2,"0"),title:"Chapter "+(i+1),description:i===9?"Here we are, baby. Happy us.":"A little piece of our story, waiting for your memory.",date:""})),
  letterEyebrow:"04 — A letter from me to you",letterHeading:"Words I'll leave for you.",letterTo:"My dearest baby,",letterBody:"This is your space. When you're ready, write the words you want baby to keep — the memories, the promises, and all the things only you can say.",letterClosing:"Yours, with love ♡",
  constellationHeading:"Every star has a little meaning.",constellationSubtitle:"Tap a star to reveal its note.",
  stars:[
    {x:18,y:35,label:"Our beginning",title:"The beginning",message:"The first page of a story I am so glad we're writing."},
    {x:44,y:18,label:"Your smile",title:"Your smile",message:"A little reminder that your happiness matters to me."},
    {x:72,y:39,label:"Little things",title:"Little things",message:"The ordinary moments become special when they're shared with you."},
    {x:34,y:70,label:"Ten months",title:"Ten months",message:"Ten months of us. A milestone worth holding close."},
    {x:80,y:76,label:"Our future",title:"What's ahead",message:"So many memories and dreams still waiting for us."}
  ],
  reasonsHeading:"Why it's you.",reasons:["Your smile can soften even the longest day.","Your voice feels familiar in the best way.","You make ordinary moments mean more.","Your little habits — all the things that make you you.","You inspire me to keep growing.","I can miss you even moments after goodbye.","Your laugh is a sound I want more of.","We get to make a world that is ours.","I want to understand every version of you.","Because you are you. And I adore that."],
  secretEyebrow:"07 — A little secret",secretHeading:"Something I saved just for you.",secretSubtitle:"Tap the seal to open your surprise.",
  secretMessage:"Baby, if you ever forget how special you are to me, come back to this little universe. Out of all the stars, you're the one I keep looking for. Happy 10th monthsary. ♡",
  endingEyebrow:"The next chapter is unwritten",endingTitle:"Still you.",endingAccent:"Always you.",
  endingCopy:"Ten months down, and so much life left to discover. Thank you for being my favorite part of this story, baby.",
  openWhenHeading:"Open when you need a little love.",openWhenSubtitle:"Choose the letter that feels right for today.",
  openWhenLetters:[
    {title:"Open when you miss me",prompt:"For the days the distance feels a little bigger.",message:"Close your eyes for a second and remember that you are loved, even from far away. I am cheering for you, thinking of you, and looking forward to the next time we get to be together."},
    {title:"Open when you feel low",prompt:"A gentle reminder for a difficult day.",message:"You do not have to have everything figured out today. Take a breath, be kind to yourself, and remember that one hard day does not define you. I believe in you."},
    {title:"Open when you need a smile",prompt:"A small pocket of sunshine.",message:"Here is your reminder to smile at least once today. Somewhere, someone is grateful that you exist — and that someone is me."}
  ],
  scratchHeading:"A little something hidden for you",scratchSubtitle:"Tap to uncover the message underneath.",scratchReveal:"Surprise, baby. You are one of my favorite things in this whole universe. ♡",
  surpriseHeading:"Let the universe pick a surprise",surpriseButtonLabel:"Surprise me",surprises:["You are loved more than this page could ever fit.","I hope something makes you smile today. If not, let this be that something.","You are my favorite notification.","I would still choose you in every version of this universe."],
  countdownHeading:"Counting down to our next chapter",countdownDate:"",
  revealMode:"guided",revealEffect:"fade",revealItems:true,revealDuration:700,revealDelay:0,
  sceneOrder:["hero","intro","world","gallery","chapters","letter","stars","openWhen","surprise","reasons","secret","ending","footer"],hiddenScenes:[],
  endingQuestion:"Will you keep choosing this story with me?",endingVoiceUrl:"",
  endingChoices:[{label:"Always",message:"In every version of this universe, I would still choose you."},{label:"A thousand times",message:"Then let's keep writing our story, one chapter at a time."}],
  footer:"ZENITH · A universe made for baby · 10 months of us",backgroundMusicUrl:"",
  theme:{bg:"#18070e",wine:"#421629",gold:"#d9b98e",cream:"#f4e9df",rose:"#d7a8b3"}
});
const TEXT_LIMITS={siteTitle:100,brand:40,recipient:80,monthsaryLabel:120,gateEyebrow:100,gateMessage:500,heroEyebrow:100,heroTitle:80,heroAccent:80,heroCopy:1200,introEyebrow:100,introTitle:300,introCopy:2000,portalHeading:160,portalSubtitle:500,galleryHeading:200,gallerySubtitle:700,timelineHeading:160,timelineSubtitle:700,letterEyebrow:120,letterHeading:160,letterTo:160,letterBody:5000,letterClosing:200,constellationHeading:160,constellationSubtitle:500,reasonsHeading:160,secretEyebrow:120,secretHeading:160,secretSubtitle:500,secretMessage:3000,endingEyebrow:120,endingTitle:100,endingAccent:100,endingCopy:1500,footer:200,backgroundMusicUrl:500,openWhenHeading:160,openWhenSubtitle:500,scratchHeading:160,scratchSubtitle:300,scratchReveal:1000,surpriseHeading:160,surpriseButtonLabel:60,countdownHeading:160,countdownDate:80,endingQuestion:300,endingVoiceUrl:1000};
function cleanText(value,fallback,max){if(typeof value!=="string")return fallback;return value.trim().slice(0,max);}
function safeHttpsUrl(value){const text=typeof value==="string"?value.trim():"";if(!text)return"";try{const u=new URL(text);return u.protocol==="https:"?u.toString().slice(0,1000):"";}catch{return"";}}
function safeMediaUrl(value){const text=typeof value==="string"?value.trim():"";if(!text)return"";if(/^\/api\/zenith\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text))return text;return safeHttpsUrl(text);}
function normalizeStory(input={}){
 if(!input||typeof input!=="object"||Array.isArray(input))throw new TypeError("Story must be a JSON object.");
 const story={};
 for(const [key,max] of Object.entries(TEXT_LIMITS))story[key]=key==="backgroundMusicUrl"?safeMediaUrl(input[key]):cleanText(input[key],DEFAULT_STORY[key],max);
 const rows=(key,defaults,fields,maxRows)=>{const list=Array.isArray(input[key])?input[key]:defaults;if(list.length>maxRows)throw new RangeError(key+" can contain at most "+maxRows+" items.");return list.map((item,i)=>{if((key==="reasons"||key==="surprises")&&typeof item==="string")return item.trim().slice(0,500);if(!item||typeof item!=="object"||Array.isArray(item))throw new TypeError(key+" item "+(i+1)+" must be an object.");const out={};for(const [field,max] of Object.entries(fields)){if(field==="imageUrl"||field==="audioUrl")out[field]=safeMediaUrl(item[field]);else if(field==="target"){const v=typeof item[field]==="string"?item[field].trim():"";out[field]=/^#[a-z][a-z0-9_-]{0,40}$/i.test(v)?v:(defaults[i]?.[field]||"#gallery");}else if(field==="x"||field==="y"){const n=Number(item[field]);out[field]=Number.isFinite(n)?Math.max(3,Math.min(97,n)):(defaults[i]?.[field]||50);}else out[field]=cleanText(item[field],defaults[i]?.[field]||"",max);}return out;});};
 story.portals=rows("portals",DEFAULT_STORY.portals,{number:8,title:100,description:400,target:50},12);
 story.memories=rows("memories",DEFAULT_STORY.memories,{title:100,caption:200,date:40,imageUrl:1000,audioUrl:1000},24);
 story.chapters=rows("chapters",DEFAULT_STORY.chapters,{number:8,title:100,description:700,date:40,audioUrl:1000},24);
 story.stars=rows("stars",DEFAULT_STORY.stars,{x:0,y:0,label:100,title:100,message:700},24);
 story.openWhenLetters=rows("openWhenLetters",DEFAULT_STORY.openWhenLetters,{title:100,prompt:300,message:1200},12);
 story.reasons=rows("reasons",DEFAULT_STORY.reasons,{},30);
 story.surprises=rows("surprises",DEFAULT_STORY.surprises,{},20);
 story.endingChoices=rows("endingChoices",DEFAULT_STORY.endingChoices,{label:100,message:700},6);
 const allowedScenes=DEFAULT_STORY.sceneOrder;
 story.revealMode=["guided","tap","hold","choice"].includes(input.revealMode)?input.revealMode:"guided";
 story.revealEffect=["fade","rise","zoom","blur"].includes(input.revealEffect)?input.revealEffect:"fade";
 story.revealItems=input.revealItems!==false;
 story.revealDuration=Math.max(250,Math.min(1800,Number(input.revealDuration)||700));
 story.revealDelay=Math.max(0,Math.min(800,Number(input.revealDelay)||0));
 story.sceneOrder=Array.isArray(input.sceneOrder)?[...new Set(input.sceneOrder.filter(v=>allowedScenes.includes(v))),...allowedScenes.filter(v=>!input.sceneOrder.includes(v))]:[...allowedScenes];
 story.hiddenScenes=Array.isArray(input.hiddenScenes)?[...new Set(input.hiddenScenes.filter(v=>allowedScenes.includes(v)))]:[];
 story.endingVoiceUrl=safeMediaUrl(input.endingVoiceUrl);
 story.theme={};for(const key of ["bg","wine","gold","cream","rose"]){const color=input.theme&&typeof input.theme[key]==="string"?input.theme[key].trim():"";story.theme[key]=/^#[0-9a-f]{6}$/i.test(color)?color:DEFAULT_STORY.theme[key];}
 return story;
}
function registerZenithStoryRoutes({app,db,auth}={}){
 if(!app||!db||typeof db.query!=="function"||typeof auth!=="function")throw new TypeError("Express app, database, and dashboard authorization are required.");
 let schemaPromise;
 async function ensureSchema(){if(!schemaPromise){schemaPromise=(async()=>{await db.connect?.();await db.query("CREATE TABLE IF NOT EXISTS eclipse_zenith_story (id SMALLINT PRIMARY KEY CHECK (id = 1), draft_data JSONB NOT NULL, published_data JSONB, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), published_at TIMESTAMPTZ)");await db.query("CREATE TABLE IF NOT EXISTS eclipse_zenith_story_versions (id BIGSERIAL PRIMARY KEY, story_data JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");})().catch(e=>{schemaPromise=null;throw e;});}return schemaPromise;}
 const fail=(res,error,message)=>{console.error("[ZENITH] "+message,error?.message||error);return res.status(500).json({ok:false,error:message});};
 app.get("/api/zenith/story",async(_req,res)=>{try{await ensureSchema();const {rows}=await db.query("SELECT published_data,published_at FROM eclipse_zenith_story WHERE id=1 LIMIT 1");res.setHeader("Cache-Control","no-store");return res.json({ok:true,published:Boolean(rows[0]?.published_data),story:rows[0]?.published_data||DEFAULT_STORY,publishedAt:rows[0]?.published_at||null});}catch(e){return fail(res,e,"Could not load the published Love Story.");}});
 app.get("/api/dashboard/zenith/story",auth,async(_req,res)=>{try{await ensureSchema();const {rows}=await db.query("SELECT draft_data,published_data,updated_at,published_at FROM eclipse_zenith_story WHERE id=1 LIMIT 1");const row=rows[0]||{};res.setHeader("Cache-Control","no-store");return res.json({ok:true,story:normalizeStory(row.draft_data||row.published_data||DEFAULT_STORY),published:Boolean(row.published_data),updatedAt:row.updated_at||null,publishedAt:row.published_at||null});}catch(e){return fail(res,e,"Could not load the Love Story draft.");}});
 app.get("/api/dashboard/zenith/story/versions",auth,async(_req,res)=>{try{await ensureSchema();const {rows}=await db.query("SELECT id,created_at FROM eclipse_zenith_story_versions ORDER BY created_at DESC,id DESC LIMIT 30");return res.json({ok:true,versions:rows});}catch(e){return fail(res,e,"Could not load story versions.");}});
 app.post("/api/dashboard/zenith/story/versions/:id/restore",auth,async(req,res)=>{try{const id=Number(req.params?.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({ok:false,error:"Invalid version id."});await ensureSchema();const found=await db.query("SELECT story_data FROM eclipse_zenith_story_versions WHERE id=$1 LIMIT 1",[id]);if(!found.rows[0])return res.status(404).json({ok:false,error:"Story version not found."});const story=normalizeStory(found.rows[0].story_data);const json=JSON.stringify(story);const {rows}=await db.query("INSERT INTO eclipse_zenith_story (id,draft_data) VALUES (1,$1::jsonb) ON CONFLICT (id) DO UPDATE SET draft_data=EXCLUDED.draft_data,updated_at=NOW() RETURNING updated_at,published_at",[json]);return res.json({ok:true,restored:true,story,updatedAt:rows[0]?.updated_at||null,publishedAt:rows[0]?.published_at||null});}catch(e){if(e instanceof TypeError||e instanceof RangeError)return res.status(400).json({ok:false,error:e.message});return fail(res,e,"Could not restore story version.");}});
 app.put("/api/dashboard/zenith/story",auth,async(req,res)=>{try{const story=normalizeStory(req.body?.story);const json=JSON.stringify(story);if(Buffer.byteLength(json,"utf8")>28*1024)return res.status(413).json({ok:false,error:"Story content is too large. Keep it under 28 KB and use HTTPS image URLs instead of embedded images."});await ensureSchema();await db.query("INSERT INTO eclipse_zenith_story_versions (story_data) SELECT draft_data FROM eclipse_zenith_story WHERE id=1 AND draft_data IS DISTINCT FROM $1::jsonb",[json]);await db.query("DELETE FROM eclipse_zenith_story_versions WHERE id NOT IN (SELECT id FROM eclipse_zenith_story_versions ORDER BY created_at DESC,id DESC LIMIT 30)");const {rows}=await db.query("INSERT INTO eclipse_zenith_story (id,draft_data) VALUES (1,$1::jsonb) ON CONFLICT (id) DO UPDATE SET draft_data=EXCLUDED.draft_data,updated_at=NOW() RETURNING updated_at,published_at",[json]);return res.json({ok:true,saved:true,updatedAt:rows[0]?.updated_at||null,publishedAt:rows[0]?.published_at||null});}catch(e){if(e instanceof TypeError||e instanceof RangeError)return res.status(400).json({ok:false,error:e.message});return fail(res,e,"Could not save the Love Story draft.");}});
 app.post("/api/dashboard/zenith/story/publish",auth,async(_req,res)=>{try{await ensureSchema();const {rows}=await db.query("UPDATE eclipse_zenith_story SET published_data=draft_data,published_at=NOW() WHERE id=1 RETURNING published_at,updated_at");if(!rows[0])return res.status(404).json({ok:false,error:"Save a draft before publishing."});return res.json({ok:true,published:true,publishedAt:rows[0]?.published_at||null,updatedAt:rows[0]?.updated_at||null});}catch(e){return fail(res,e,"Could not publish the Love Story.");}});
 return{ensureSchema,normalizeStory};
}
module.exports={DEFAULT_STORY,normalizeStory,registerZenithStoryRoutes};
