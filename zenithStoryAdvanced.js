"use strict";
const crypto = require("node:crypto");
const { DEFAULT_STORY, normalizeStory } = require("./zenithStory");

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
function hashToken(token) { return crypto.createHash("sha256").update(token).digest("hex"); }
function registerZenithStoryAdvancedRoutes({ app, db, auth } = {}) {
  if (!app || !db || typeof db.query !== "function" || typeof auth !== "function") throw new TypeError("Express app, database, and dashboard authorization are required.");
  let schemaPromise;
  async function ensureSchema() {
    if (!schemaPromise) schemaPromise = (async () => {
      await db.connect?.();
      await db.query(`CREATE TABLE IF NOT EXISTS eclipse_zenith_story_profiles (
        id BIGSERIAL PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
        draft_data JSONB NOT NULL, published_data JSONB,
        preview_token_hash TEXT, preview_expires_at TIMESTAMPTZ,
        scheduled_publish_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), published_at TIMESTAMPTZ
      )`);
      await db.query("CREATE INDEX IF NOT EXISTS eclipse_zenith_story_profiles_schedule_idx ON eclipse_zenith_story_profiles (scheduled_publish_at) WHERE scheduled_publish_at IS NOT NULL");
      await db.query("CREATE TABLE IF NOT EXISTS eclipse_zenith_story_profile_versions (id BIGSERIAL PRIMARY KEY, slug TEXT NOT NULL REFERENCES eclipse_zenith_story_profiles(slug) ON DELETE CASCADE, story_data JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
      await db.query("CREATE INDEX IF NOT EXISTS eclipse_zenith_story_profile_versions_lookup_idx ON eclipse_zenith_story_profile_versions (slug,created_at DESC,id DESC)");
      await db.query("CREATE TABLE IF NOT EXISTS eclipse_zenith_story_media (id UUID PRIMARY KEY, mime_type TEXT NOT NULL, file_name TEXT NOT NULL, byte_size INTEGER NOT NULL CHECK (byte_size > 0 AND byte_size <= 8388608), sha256 TEXT NOT NULL, data BYTEA NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
      await db.query("CREATE INDEX IF NOT EXISTS eclipse_zenith_story_media_created_idx ON eclipse_zenith_story_media (created_at DESC)");
    })().catch(e => { schemaPromise = null; throw e; });
    return schemaPromise;
  }
  const ownerOnly = (req, res, next) => req.dashboardAccount?.role === "owner" ? next() : res.status(403).json({ ok: false, error: "Owner access is required." });
  const protect = (req, res, next) => auth(req, res, () => ownerOnly(req, res, next));
  async function publishDue() {
    await ensureSchema();
    return db.query("UPDATE eclipse_zenith_story_profiles SET published_data=draft_data,published_at=NOW(),scheduled_publish_at=NULL,updated_at=NOW() WHERE scheduled_publish_at IS NOT NULL AND scheduled_publish_at <= NOW() RETURNING slug");
  }
  const fail = (res, error, message) => { console.error("[ZENITH] " + message, error?.message || error); return res.status(500).json({ ok:false, error:message }); };
  app.get("/api/dashboard/zenith/profiles", protect, async (_req,res) => {
    try { await publishDue(); const {rows}=await db.query("SELECT slug,name,updated_at,published_at,scheduled_publish_at,(published_data IS NOT NULL) AS published FROM eclipse_zenith_story_profiles ORDER BY created_at ASC"); return res.json({ok:true,profiles:rows}); }
    catch(e){ return fail(res,e,"Could not load story profiles."); }
  });
  app.post("/api/dashboard/zenith/profiles", protect, async (req,res) => {
    try {
      const name=typeof req.body?.name==="string"?req.body.name.trim().slice(0,80):"";
      const slug=typeof req.body?.slug==="string"?req.body.slug.trim().toLowerCase():"";
      if(!name||!SLUG.test(slug)) return res.status(400).json({ok:false,error:"Provide a profile name and a URL-safe slug (letters, numbers and hyphens)."});
      await ensureSchema();
      const existing=await db.query("SELECT draft_data FROM eclipse_zenith_story WHERE id=1 LIMIT 1");
      const seed=normalizeStory(existing.rows[0]?.draft_data||DEFAULT_STORY);
      const {rows}=await db.query("INSERT INTO eclipse_zenith_story_profiles (slug,name,draft_data) VALUES ($1,$2,$3::jsonb) ON CONFLICT (slug) DO NOTHING RETURNING slug,name,updated_at,published_at,scheduled_publish_at",( [slug,name,JSON.stringify(seed)] ));
      if(!rows[0]) return res.status(409).json({ok:false,error:"That profile slug already exists."});
      return res.status(201).json({ok:true,profile:rows[0],story:seed});
    } catch(e){ return fail(res,e,"Could not create story profile."); }
  });
  app.get("/api/dashboard/zenith/profiles/:slug", protect, async (req,res) => {
    try { await publishDue(); const {rows}=await db.query("SELECT slug,name,draft_data,published_data,updated_at,published_at,scheduled_publish_at FROM eclipse_zenith_story_profiles WHERE slug=$1 LIMIT 1",[req.params.slug]); if(!rows[0])return res.status(404).json({ok:false,error:"Story profile not found."}); const r=rows[0];return res.json({ok:true,profile:{slug:r.slug,name:r.name,updatedAt:r.updated_at,publishedAt:r.published_at,scheduledPublishAt:r.scheduled_publish_at,published:Boolean(r.published_data)},story:normalizeStory(r.draft_data)}); }
    catch(e){return fail(res,e,"Could not load story profile.");}
  });
  app.put("/api/dashboard/zenith/profiles/:slug", protect, async (req,res) => {
    try { const story=normalizeStory(req.body?.story);const json=JSON.stringify(story);if(Buffer.byteLength(json,"utf8")>28*1024)return res.status(413).json({ok:false,error:"Story content must remain under 28 KB."});await ensureSchema();await db.query("INSERT INTO eclipse_zenith_story_profile_versions (slug,story_data) SELECT slug,draft_data FROM eclipse_zenith_story_profiles WHERE slug=$1 AND draft_data IS DISTINCT FROM $2::jsonb",[req.params.slug,json]);await db.query("DELETE FROM eclipse_zenith_story_profile_versions WHERE slug=$1 AND id NOT IN (SELECT id FROM eclipse_zenith_story_profile_versions WHERE slug=$1 ORDER BY created_at DESC,id DESC LIMIT 30)",[req.params.slug]);const {rows}=await db.query("UPDATE eclipse_zenith_story_profiles SET draft_data=$2::jsonb,updated_at=NOW() WHERE slug=$1 RETURNING updated_at,published_at,scheduled_publish_at",[req.params.slug,json]);if(!rows[0])return res.status(404).json({ok:false,error:"Story profile not found."});return res.json({ok:true,saved:true,updatedAt:rows[0].updated_at,publishedAt:rows[0].published_at,scheduledPublishAt:rows[0].scheduled_publish_at}); }
    catch(e){if(e instanceof TypeError||e instanceof RangeError)return res.status(400).json({ok:false,error:e.message});return fail(res,e,"Could not save story profile.");}
  });
  app.get("/api/dashboard/zenith/profiles/:slug/versions", protect, async (req,res) => {
    try { await ensureSchema();const {rows}=await db.query("SELECT id,created_at FROM eclipse_zenith_story_profile_versions WHERE slug=$1 ORDER BY created_at DESC,id DESC LIMIT 30",[req.params.slug]);return res.json({ok:true,versions:rows}); }
    catch(e){return fail(res,e,"Could not load profile versions.");}
  });
  app.post("/api/dashboard/zenith/profiles/:slug/versions/:id/restore", protect, async (req,res) => {
    try {const id=Number(req.params.id);if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({ok:false,error:"Invalid version id."});await ensureSchema();const found=await db.query("SELECT story_data FROM eclipse_zenith_story_profile_versions WHERE slug=$1 AND id=$2 LIMIT 1",[req.params.slug,id]);if(!found.rows[0])return res.status(404).json({ok:false,error:"Profile version not found."});const story=normalizeStory(found.rows[0].story_data);const json=JSON.stringify(story);await db.query("INSERT INTO eclipse_zenith_story_profile_versions (slug,story_data) SELECT slug,draft_data FROM eclipse_zenith_story_profiles WHERE slug=$1",[req.params.slug]);await db.query("DELETE FROM eclipse_zenith_story_profile_versions WHERE slug=$1 AND id NOT IN (SELECT id FROM eclipse_zenith_story_profile_versions WHERE slug=$1 ORDER BY created_at DESC,id DESC LIMIT 30)",[req.params.slug]);const {rows}=await db.query("UPDATE eclipse_zenith_story_profiles SET draft_data=$2::jsonb,updated_at=NOW() WHERE slug=$1 RETURNING updated_at,published_at,scheduled_publish_at",[req.params.slug,json]);if(!rows[0])return res.status(404).json({ok:false,error:"Story profile not found."});return res.json({ok:true,restored:true,story,updatedAt:rows[0].updated_at,publishedAt:rows[0].published_at});}
    catch(e){if(e instanceof TypeError||e instanceof RangeError)return res.status(400).json({ok:false,error:e.message});return fail(res,e,"Could not restore profile version.");}
  });
  app.post("/api/dashboard/zenith/profiles/:slug/publish", protect, async (req,res) => {
    try { await ensureSchema();const {rows}=await db.query("UPDATE eclipse_zenith_story_profiles SET published_data=draft_data,published_at=NOW(),scheduled_publish_at=NULL,updated_at=NOW() WHERE slug=$1 RETURNING published_at",[req.params.slug]);if(!rows[0])return res.status(404).json({ok:false,error:"Story profile not found."});return res.json({ok:true,published:true,publishedAt:rows[0].published_at}); }
    catch(e){return fail(res,e,"Could not publish story profile.");}
  });
  app.put("/api/dashboard/zenith/profiles/:slug/schedule", protect, async (req,res) => {
    try { const value=req.body?.publishAt;const date=value?new Date(value):null;if(value&&(!date||!Number.isFinite(date.getTime())||date.getTime()<Date.now()+60000||date.getTime()>Date.now()+365*86400000))return res.status(400).json({ok:false,error:"Choose a publish time at least one minute from now and within one year."});await ensureSchema();const {rows}=await db.query("UPDATE eclipse_zenith_story_profiles SET scheduled_publish_at=$2,updated_at=NOW() WHERE slug=$1 RETURNING scheduled_publish_at",[req.params.slug,date]);if(!rows[0])return res.status(404).json({ok:false,error:"Story profile not found."});return res.json({ok:true,scheduledPublishAt:rows[0].scheduled_publish_at}); }
    catch(e){return fail(res,e,"Could not schedule story publication.");}
  });
  app.post("/api/dashboard/zenith/profiles/:slug/preview-link", protect, async (req,res) => {
    try {const ttl=Math.max(5,Math.min(1440,Number(req.body?.ttlMinutes)||60));const token=crypto.randomBytes(32).toString("base64url");const expiresAt=new Date(Date.now()+ttl*60000);await ensureSchema();const {rows}=await db.query("UPDATE eclipse_zenith_story_profiles SET preview_token_hash=$2,preview_expires_at=$3 WHERE slug=$1 RETURNING slug,preview_expires_at",[req.params.slug,hashToken(token),expiresAt]);if(!rows[0])return res.status(404).json({ok:false,error:"Story profile not found."});return res.json({ok:true,previewPath:"/zenith/"+rows[0].slug+"?preview="+token,expiresAt:rows[0].preview_expires_at});}
    catch(e){return fail(res,e,"Could not create preview link.");}
  });
  const MEDIA_TYPES = new Set(["image/jpeg","image/png","image/webp","image/gif","audio/mpeg","audio/mp4","audio/wav","audio/ogg"]);
  app.post("/api/dashboard/zenith/media", protect, require("express").raw({type:Array.from(MEDIA_TYPES),limit:"8mb"}), async (req,res) => {
    try {
      const mime=String(req.headers["content-type"]||"").toLowerCase();
      if(!MEDIA_TYPES.has(mime)||!Buffer.isBuffer(req.body)||!req.body.length)return res.status(400).json({ok:false,error:"Upload a supported image or audio file."});
      if(req.body.length>8*1024*1024)return res.status(413).json({ok:false,error:"Media files must be 8 MB or smaller."});
      const id=crypto.randomUUID();
      let rawName="zenith-upload"; try { rawName=decodeURIComponent(String(req.headers["x-file-name"]||"zenith-upload")); } catch {} rawName=rawName.replace(/[\\/\\x00-\\x1f\\x7f]/g,"_").slice(0,160)||"zenith-upload";
      const digest=crypto.createHash("sha256").update(req.body).digest("hex");
      await ensureSchema();
      await db.query("INSERT INTO eclipse_zenith_story_media (id,mime_type,file_name,byte_size,sha256,data) VALUES ($1,$2,$3,$4,$5,$6)",[id,mime,rawName,req.body.length,digest,req.body]);
      return res.status(201).json({ok:true,url:"/api/zenith/media/"+id,resourceType:mime.startsWith("image/")?"image":"audio",format:mime.split("/")[1],bytes:req.body.length});
    } catch(e){return fail(res,e,"Could not upload story media.");}
  });
  app.get("/api/zenith/media/:id", async (req,res) => {
    try {
      const id=String(req.params.id||"");
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))return res.status(404).end?.();
      await ensureSchema();
      const {rows}=await db.query("SELECT mime_type,file_name,byte_size,data FROM eclipse_zenith_story_media WHERE id=$1 LIMIT 1",[id]);
      if(!rows[0])return res.status(404).end?.();
      res.setHeader("Content-Type",rows[0].mime_type);
      res.setHeader("Content-Length",String(rows[0].byte_size));
      res.setHeader("Content-Disposition","inline; filename*=UTF-8''"+encodeURIComponent(rows[0].file_name));
      res.setHeader("Cache-Control","public, max-age=31536000, immutable");
      res.setHeader("X-Content-Type-Options","nosniff");
      return res.send(rows[0].data);
    } catch(e){return fail(res,e,"Could not load story media.");}
  });
  app.get("/api/zenith/story/:slug", async (req,res) => {
    try {await publishDue();await ensureSchema();const {rows}=await db.query("SELECT published_data,draft_data,preview_token_hash,preview_expires_at,published_at FROM eclipse_zenith_story_profiles WHERE slug=$1 LIMIT 1",[req.params.slug]);if(!rows[0])return res.status(404).json({ok:false,error:"Story not found."});const r=rows[0];const token=String(req.query?.preview||"");const isPreview=Boolean(token&&r.preview_token_hash&&r.preview_expires_at&&new Date(r.preview_expires_at).getTime()>Date.now()&&crypto.timingSafeEqual(Buffer.from(hashToken(token)),Buffer.from(r.preview_token_hash)));res.setHeader("Cache-Control","no-store");if(!r.published_data&&!isPreview)return res.status(404).json({ok:false,error:"This story has not been published."});return res.json({ok:true,published:Boolean(r.published_data),preview:isPreview,story:normalizeStory(isPreview?r.draft_data:r.published_data),publishedAt:r.published_at||null});}
    catch(e){return fail(res,e,"Could not load story.");}
  });
  const timer=setInterval(()=>publishDue().catch(e=>console.error("[ZENITH] Scheduled publication failed:",e?.message||e)),30000);
  timer.unref?.();
  publishDue().catch(e=>console.error("[ZENITH] Initial scheduled publication check failed:",e?.message||e));
  return { ensureSchema, publishDue };
}
module.exports={registerZenithStoryAdvancedRoutes};
