"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { login } = require("ws3-fca");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "8kb" }));

const PORT = Number(process.env.PORT || 10000);
const TOKEN = String(process.env.WS3_TEST_ADMIN_TOKEN || "");
const APP_STATE_RAW = String(process.env.WS3_TEST_APP_STATE || "");
const GROUP_ID = String(process.env.WS3_TEST_GROUP_THREAD_ID || "").trim();
const PRIVATE_ID = String(process.env.WS3_TEST_PRIVATE_THREAD_ID || "").trim();
const MAX_MESSAGE_LENGTH = 180;

let api = null;
let loginState = "not_configured";
let loginError = null;
let listenerStarted = false;
let receivedEvents = 0;
let lastEventAt = null;
let loginStartedAt = null;
let loginTimer = null;

function safeError(error) {
  const message = String(error?.message || error || "Unknown error");
  return message.replace(/cookie|app.?state|access.?token|password/ig, "[redacted]").slice(0, 240);
}

function authorized(req, res, next) {
  if (!TOKEN || !req.headers.authorization) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const supplied = Buffer.from(String(req.headers.authorization).replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(TOKEN);
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

function parseAppState() {
  if (!APP_STATE_RAW) throw new Error("WS3_TEST_APP_STATE is not configured.");
  const value = JSON.parse(APP_STATE_RAW);
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("WS3_TEST_APP_STATE must be a non-empty appState JSON array.");
  }
  return value;
}

function startLogin() {
  if (api || loginState === "connecting") return;
  loginState = "connecting";
  loginError = null;
  loginStartedAt = new Date().toISOString();

  let settled = false;
  const finish = (error, client) => {
    if (settled) return;
    settled = true;
    clearTimeout(loginTimer);
    loginTimer = null;
    if (error || !client) {
      loginState = "failed";
      loginError = safeError(error || "Login returned no API client.");
      api = null;
      return;
    }
    api = client;
    loginState = "connected";
    loginError = null;
  };

  loginTimer = setTimeout(() => finish(new Error("Login callback timed out.")), 45000);
  loginTimer.unref?.();

  try {
    login(
      { appState: parseAppState() },
      {
        online: false,
        updatePresence: false,
        selfListen: false,
        randomUserAgent: false,
      },
      (error, client) => finish(error, client)
    );
  } catch (error) {
    finish(error);
  }
}

function send(method, message, threadID, replyToMessageID) {
  return new Promise((resolve, reject) => {
    if (!api || typeof api[method] !== "function") {
      reject(new Error("Messenger API is not connected or method is unavailable."));
      return;
    }
    try {
      const result = method === "sendMessage"
        ? api.sendMessage(message, threadID, replyToMessageID || undefined, false)
        : api.sendMessageMqtt(message, threadID, replyToMessageID || undefined);
      if (!result || typeof result.then !== "function") {
        reject(new Error("ws3-fca 3.5.2 send method did not return a Promise."));
        return;
      }
      result.then(resolve, reject);
    } catch (error) {
      reject(error);
    }
  });
}

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true, service: "ws3-fca-isolated-smoke-test" });
});

app.get("/status", authorized, (_req, res) => {
  res.json({
    package: "ws3-fca@3.5.2",
    login: loginState,
    loginError,
    loginStartedAt,
    listenerStarted,
    receivedEvents,
    lastEventAt,
    groupTargetConfigured: Boolean(GROUP_ID),
    privateTargetConfigured: Boolean(PRIVATE_ID),
  });
});

app.post("/login", authorized, (_req, res) => {
  if (api) return res.status(409).json({ error: "Already connected. Restart service to test a fresh login." });
  if (loginState === "connecting") return res.status(409).json({ error: "Login is already in progress." });
  try { parseAppState(); }
  catch (error) { return res.status(400).json({ error: safeError(error) }); }
  startLogin();
  res.status(202).json({ accepted: true, message: "Login attempt started. Poll /status." });
});

app.post("/test/group-send", authorized, async (req, res) => {
  if (!GROUP_ID) return res.status(409).json({ error: "No test group thread is configured." });
  const message = String(req.body?.message || "").trim();
  if (req.body?.confirm !== true) return res.status(400).json({ error: "Set confirm=true to send a test message." });
  if (!message || message.length > MAX_MESSAGE_LENGTH) return res.status(400).json({ error: "Message must be 1–180 characters." });
  try {
    const result = await send("sendMessage", message, GROUP_ID, req.body?.replyToMessageID);
    res.json({ deliveredRequest: true, messageID: result?.messageID || result?.messageId || null, resultAvailable: Boolean(result) });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.post("/test/private-send", authorized, async (req, res) => {
  if (!PRIVATE_ID) return res.status(409).json({ error: "No test private thread is configured." });
  const message = String(req.body?.message || "").trim();
  if (req.body?.confirm !== true) return res.status(400).json({ error: "Set confirm=true to send a test message." });
  if (!message || message.length > MAX_MESSAGE_LENGTH) return res.status(400).json({ error: "Message must be 1–180 characters." });
  try {
    const result = await send("sendMessageMqtt", message, PRIVATE_ID, req.body?.replyToMessageID);
    res.json({ deliveredRequest: true, messageID: result?.messageID || result?.messageId || null, resultAvailable: Boolean(result) });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.post("/test/listener/start", authorized, (req, res) => {
  if (!api) return res.status(409).json({ error: "Log in before starting the listener." });
  if (listenerStarted) return res.status(409).json({ error: "Listener already started." });
  if (typeof api.listenMqtt !== "function") return res.status(501).json({ error: "listenMqtt is unavailable." });
  try {
    api.listenMqtt((error, event) => {
      if (error) {
        loginError = safeError(error);
        return;
      }
      if (event) {
        receivedEvents += 1;
        lastEventAt = new Date().toISOString();
      }
    });
    listenerStarted = true;
    res.status(202).json({ started: true });
  } catch (error) {
    res.status(502).json({ error: safeError(error) });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("[ws3-test] Isolated smoke-test service listening on port " + PORT);
  if (APP_STATE_RAW) startLogin();
  else console.log("[ws3-test] Login disabled until WS3_TEST_APP_STATE is configured.");
});

process.on("SIGTERM", () => {
  try { api?.logout?.(); } catch {}
  process.exit(0);
});
