"use strict";

const crypto = require("node:crypto");

const PINTEREST_OAUTH_URL = "https://www.pinterest.com/oauth/";
const PINTEREST_API_BASE = "https://api.pinterest.com/v5";
const REQUIRED_SCOPES = ["boards:read", "pins:read"];
const STATE_TTL_MS = 10 * 60 * 1000;
const REFRESH_SKEW_MS = 5 * 60 * 1000;

function hash(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function getEncryptionKey() {
  const raw = String(process.env.PINTEREST_TOKEN_ENCRYPTION_KEY || "").trim();
  if (!raw) throw new Error("Pinterest token encryption is not configured.");
  let key;
  try {
    key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  } catch {
    throw new Error("Pinterest token encryption key must be 32 bytes in base64 or 64-character hex.");
  }
  if (key.length !== 32) throw new Error("Pinterest token encryption key must decode to exactly 32 bytes.");
  return key;
}

function encryptSecret(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

function decryptSecret(value) {
  const [version, ivText, tagText, dataText] = String(value || "").split(".");
  if (version !== "v1" || !ivText || !tagText || !dataText) throw new Error("Stored Pinterest credential is invalid.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", getEncryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(dataText, "base64url")), decipher.final()]).toString("utf8");
}

function getConfig() {
  const clientId = String(process.env.PINTEREST_CLIENT_ID || "").trim();
  const clientSecret = String(process.env.PINTEREST_CLIENT_SECRET || "").trim();
  const redirectUri = String(process.env.PINTEREST_REDIRECT_URI || "").trim();
  if (!clientId || !clientSecret || !redirectUri) {
    const error = new Error("Pinterest app credentials and the exact registered redirect URI must be configured.");
    error.code = "PINTEREST_NOT_CONFIGURED";
    throw error;
  }
  let parsed;
  try { parsed = new URL(redirectUri); } catch {
    throw new Error("PINTEREST_REDIRECT_URI must be a valid absolute URL.");
  }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") {
    throw new Error("Pinterest redirect URI must use HTTPS.");
  }
  return { clientId, clientSecret, redirectUri };
}

function ownerOnly(req, res, next) {
  if (req.dashboardAccount?.role !== "owner" || req.dashboardAccount?.status !== "active") {
    return res.status(403).json({ ok: false, error: "Owner dashboard access is required for Pinterest." });
  }
  return next();
}

function noStore(_req, res, next) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Pragma", "no-cache");
  return next();
}

function safePinterestError(payload, status) {
  const message = String(payload?.message || payload?.error_description || payload?.error || "").slice(0, 240);
  const error = new Error(message || "Pinterest API request failed.");
  error.status = status;
  error.code = String(payload?.code || payload?.error || "PINTEREST_API_ERROR");
  return error;
}

function createPinterestRoutes({ app, db, requireDashboardAccess } = {}) {
  if (!app || !db || typeof db.query !== "function" || typeof requireDashboardAccess !== "function") {
    throw new TypeError("Express app, database query, and dashboard authentication middleware are required.");
  }

  let schemaReady = null;
  function ensureSchema() {
    if (!schemaReady) {
      schemaReady = db.query(
        "CREATE TABLE IF NOT EXISTS eclipse_pinterest_oauth_states (" +
        "state_hash TEXT PRIMARY KEY, account_id BIGINT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()); " +
        "CREATE INDEX IF NOT EXISTS eclipse_pinterest_oauth_states_expiry_idx ON eclipse_pinterest_oauth_states(expires_at); " +
        "CREATE TABLE IF NOT EXISTS eclipse_pinterest_connections (" +
        "account_id BIGINT PRIMARY KEY, access_token_ciphertext TEXT NOT NULL, refresh_token_ciphertext TEXT NOT NULL, " +
        "scope TEXT NOT NULL DEFAULT '', access_expires_at TIMESTAMPTZ NOT NULL, refresh_expires_at TIMESTAMPTZ, " +
        "connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());"
      ).catch(error => {
        schemaReady = null;
        throw error;
      });
    }
    return schemaReady;
  }

  async function requireReady(_req, res, next) {
    try { await ensureSchema(); return next(); }
    catch (error) {
      console.error("[PINTEREST] Database schema unavailable:", String(error?.code || error?.name || "DB_ERROR"));
      return res.status(503).json({ ok: false, error: "Pinterest connection storage is unavailable." });
    }
  }

  async function tokenRequest(body) {
    const { clientId, clientSecret } = getConfig();
    const basic = Buffer.from(clientId + ":" + clientSecret, "utf8").toString("base64");
    const response = await fetch(PINTEREST_API_BASE + "/oauth/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + basic,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw safePinterestError(payload, response.status);
    if (!payload.access_token) throw new Error("Pinterest did not return an access token.");
    return payload;
  }

  async function loadConnection(accountId) {
    const result = await db.query(
      "SELECT account_id, access_token_ciphertext, refresh_token_ciphertext, scope, access_expires_at, refresh_expires_at, connected_at FROM eclipse_pinterest_connections WHERE account_id = $1 LIMIT 1",
      [accountId]
    );
    return result.rows?.[0] || null;
  }

  async function saveTokens(accountId, payload, previous = null) {
    const now = Date.now();
    const accessExpiresAt = new Date(now + Math.max(60, Number(payload.expires_in) || 0) * 1000);
    const refreshExpiresAt = payload.refresh_token_expires_at
      ? new Date(Number(payload.refresh_token_expires_at) * 1000)
      : payload.refresh_token_expires_in
        ? new Date(now + Math.max(60, Number(payload.refresh_token_expires_in)) * 1000)
        : previous?.refresh_expires_at || null;
    const refreshToken = payload.refresh_token || (previous ? decryptSecret(previous.refresh_token_ciphertext) : "");
    if (!refreshToken) throw new Error("Pinterest did not return a refresh token.");
    await db.query(
      "INSERT INTO eclipse_pinterest_connections " +
      "(account_id, access_token_ciphertext, refresh_token_ciphertext, scope, access_expires_at, refresh_expires_at, connected_at, updated_at) " +
      "VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW()) " +
      "ON CONFLICT (account_id) DO UPDATE SET access_token_ciphertext = EXCLUDED.access_token_ciphertext, " +
      "refresh_token_ciphertext = EXCLUDED.refresh_token_ciphertext, scope = EXCLUDED.scope, " +
      "access_expires_at = EXCLUDED.access_expires_at, refresh_expires_at = EXCLUDED.refresh_expires_at, updated_at = NOW()",
      [
        accountId,
        encryptSecret(payload.access_token),
        encryptSecret(refreshToken),
        String(payload.scope || previous?.scope || REQUIRED_SCOPES.join(" ")),
        accessExpiresAt,
        refreshExpiresAt,
      ]
    );
  }

  async function getFreshAccessToken(accountId) {
    const connection = await loadConnection(accountId);
    if (!connection) {
      const error = new Error("Connect your Pinterest account first.");
      error.code = "PINTEREST_NOT_CONNECTED";
      throw error;
    }
    const expiry = new Date(connection.access_expires_at).getTime();
    if (Number.isFinite(expiry) && expiry > Date.now() + REFRESH_SKEW_MS) {
      return decryptSecret(connection.access_token_ciphertext);
    }
    const refreshToken = decryptSecret(connection.refresh_token_ciphertext);
    const refreshed = await tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
    await saveTokens(accountId, refreshed, connection);
    return refreshed.access_token;
  }

  async function pinterestGet(accountId, path, query = {}) {
    const accessToken = await getFreshAccessToken(accountId);
    const url = new URL(PINTEREST_API_BASE + path);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && String(value) !== "") url.searchParams.set(key, String(value));
    }
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw safePinterestError(payload, response.status);
    return payload;
  }

  function sendPinterestError(res, error) {
    if (error?.code === "PINTEREST_NOT_CONNECTED") return res.status(409).json({ ok: false, connected: false, error: error.message });
    if (error?.code === "PINTEREST_NOT_CONFIGURED") return res.status(503).json({ ok: false, error: error.message });
    const status = Number(error?.status);
    if (status === 401) return res.status(401).json({ ok: false, error: "Pinterest authorization expired or was revoked. Reconnect your account." });
    if (status === 403) return res.status(403).json({ ok: false, error: "Pinterest denied access to this data. Check the approved app tier and granted scopes." });
    if (status === 429) return res.status(429).json({ ok: false, error: "Pinterest rate limit reached. Please wait before trying again." });
    console.error("[PINTEREST] Request failed:", String(error?.code || error?.name || "PINTEREST_ERROR"));
    return res.status(502).json({ ok: false, error: "Pinterest could not complete the request. Try again later." });
  }

  const protect = [noStore, requireDashboardAccess, ownerOnly, requireReady];

  app.get("/api/creative/pinterest/status", ...protect, async (req, res) => {
    try {
      let configured = false;
      try { getConfig(); getEncryptionKey(); configured = true; } catch {}
      const connection = await loadConnection(req.dashboardAccount.id);
      return res.json({
        ok: true,
        configured,
        connected: Boolean(connection),
        scopes: connection?.scope ? String(connection.scope).split(/[ ,]+/).filter(Boolean) : [],
        connectedAt: connection?.connected_at || null,
        expiresAt: connection?.access_expires_at || null,
      });
    } catch (error) { return sendPinterestError(res, error); }
  });

  app.post("/api/creative/pinterest/connect", ...protect, async (req, res) => {
    try {
      const { clientId, redirectUri } = getConfig();
      getEncryptionKey();
      const state = crypto.randomBytes(32).toString("base64url");
      await db.query("DELETE FROM eclipse_pinterest_oauth_states WHERE expires_at <= NOW()");
      await db.query(
        "INSERT INTO eclipse_pinterest_oauth_states (state_hash, account_id, expires_at) VALUES ($1, $2, $3)",
        [hash(state), req.dashboardAccount.id, new Date(Date.now() + STATE_TTL_MS)]
      );
      const authorization = new URL(PINTEREST_OAUTH_URL);
      authorization.searchParams.set("client_id", clientId);
      authorization.searchParams.set("redirect_uri", redirectUri);
      authorization.searchParams.set("response_type", "code");
      authorization.searchParams.set("scope", REQUIRED_SCOPES.join(","));
      authorization.searchParams.set("state", state);
      return res.json({ ok: true, authorizationUrl: authorization.toString(), scopes: REQUIRED_SCOPES });
    } catch (error) {
      if (error?.code === "PINTEREST_NOT_CONFIGURED") return res.status(503).json({ ok: false, error: error.message });
      console.error("[PINTEREST] Could not start OAuth:", String(error?.code || error?.name || "OAUTH_START_FAILED"));
      return res.status(503).json({ ok: false, error: "Pinterest connection could not be started. Check server configuration." });
    }
  });

  // OAuth callbacks cannot rely on a browser session surviving a top-level
  // cross-site redirect. The short-lived, one-time random state is the callback
  // credential and is bound to the owner account in Neon.
  app.get("/api/creative/pinterest/callback", noStore, requireReady, async (req, res) => {
    const dashboardUrl = "/";
    try {
      const state = String(req.query?.state || "").trim();
      if (!state || state.length > 256) return res.redirect(302, dashboardUrl + "?creative=pinterest-invalid");
      const consumed = await db.query(
        "DELETE FROM eclipse_pinterest_oauth_states WHERE state_hash = $1 AND expires_at > NOW() RETURNING account_id",
        [hash(state)]
      );
      const accountId = consumed.rows?.[0]?.account_id;
      if (!accountId) return res.redirect(302, dashboardUrl + "?creative=pinterest-invalid");
      if (req.query?.error) return res.redirect(302, dashboardUrl + "?creative=pinterest-denied");
      const code = String(req.query?.code || "").trim();
      if (!code || code.length > 2048) return res.redirect(302, dashboardUrl + "?creative=pinterest-invalid");
      const { redirectUri } = getConfig();
      const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
      await saveTokens(accountId, tokens);
      return res.redirect(302, dashboardUrl + "?creative=pinterest-connected");
    } catch (error) {
      console.error("[PINTEREST] OAuth callback failed:", String(error?.code || error?.name || "OAUTH_CALLBACK_FAILED"));
      return res.redirect(302, dashboardUrl + "?creative=pinterest-error");
    }
  });

  app.get("/api/creative/pinterest/boards", ...protect, async (req, res) => {
    try {
      const bookmark = String(req.query?.bookmark || "").slice(0, 2048);
      const payload = await pinterestGet(req.dashboardAccount.id, "/boards", { page_size: 50, bookmark });
      return res.json({
        ok: true,
        items: Array.isArray(payload.items) ? payload.items.map(item => ({
          id: String(item.id || ""),
          name: String(item.name || ""),
          description: String(item.description || ""),
          privacy: String(item.privacy || ""),
          pinCount: Number(item.pin_count) || 0,
        })) : [],
        bookmark: payload.bookmark || null,
      });
    } catch (error) { return sendPinterestError(res, error); }
  });

  app.get("/api/creative/pinterest/pins", ...protect, async (req, res) => {
    try {
      const bookmark = String(req.query?.bookmark || "").slice(0, 2048);
      const payload = await pinterestGet(req.dashboardAccount.id, "/pins", { page_size: 50, bookmark });
      return res.json({
        ok: true,
        items: Array.isArray(payload.items) ? payload.items.map(item => ({
          id: String(item.id || ""),
          title: String(item.title || ""),
          description: String(item.description || ""),
          link: String(item.link || ""),
          altText: String(item.alt_text || ""),
          boardId: String(item.board_id || ""),
          media: item.media?.images ? { images: item.media.images } : null,
        })) : [],
        bookmark: payload.bookmark || null,
      });
    } catch (error) { return sendPinterestError(res, error); }
  });

  app.get("/api/creative/pinterest/boards/:boardId/pins", ...protect, async (req, res) => {
    try {
      const boardId = String(req.params?.boardId || "");
      if (!/^\d{1,30}$/.test(boardId)) return res.status(400).json({ ok: false, error: "Invalid Pinterest board ID." });
      const bookmark = String(req.query?.bookmark || "").slice(0, 2048);
      const payload = await pinterestGet(req.dashboardAccount.id, "/boards/" + encodeURIComponent(boardId) + "/pins", { page_size: 50, bookmark });
      return res.json({
        ok: true,
        items: Array.isArray(payload.items) ? payload.items.map(item => ({
          id: String(item.id || ""),
          title: String(item.title || ""),
          description: String(item.description || ""),
          link: String(item.link || ""),
          altText: String(item.alt_text || ""),
          boardId,
          media: item.media?.images ? { images: item.media.images } : null,
        })) : [],
        bookmark: payload.bookmark || null,
      });
    } catch (error) { return sendPinterestError(res, error); }
  });

  app.delete("/api/creative/pinterest/connection", ...protect, async (req, res) => {
    try {
      await db.query("DELETE FROM eclipse_pinterest_connections WHERE account_id = $1", [req.dashboardAccount.id]);
      await db.query("DELETE FROM eclipse_pinterest_oauth_states WHERE account_id = $1", [req.dashboardAccount.id]);
      return res.json({ ok: true, disconnected: true });
    } catch (error) { return sendPinterestError(res, error); }
  });

  return { ensureSchema };
}

module.exports = {
  createPinterestRoutes,
  encryptSecret,
  decryptSecret,
  getEncryptionKey,
};
