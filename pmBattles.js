"use strict";

const MEMBER_ID_RE = /^\d{6,32}$/;
const STOP_RE = /^(?:stop|stop bot|tama na|tigil|ayoko na|wag na|huwag na|leave me alone|don't message me|do not message me|stop messaging me|dont pm me|don't pm me|please stop|enough)$/i;
const MAX_TURNS = 20;
const IDLE_TIMEOUT_MS = 30 * 60_000;
const MIN_REPLY_GAP_MS = 8_000;

function createPmBattles({
  getApi,
  isKnownGroup,
  resolveMembers,
  send,
  getHybridReply,
  now = Date.now,
} = {}) {
  if (typeof getApi !== "function" || typeof isKnownGroup !== "function" ||
      typeof resolveMembers !== "function" || typeof send !== "function" ||
      typeof getHybridReply !== "function") {
    throw new TypeError("PM Battles requires API, group validation, member resolution, send, and hybrid reply handlers.");
  }

  const sessions = new Map();
  const optedOut = new Set();
  const processing = new Set();

  function publicSession(session) {
    return {
      thread_id: session.threadId,
      recipient_id: session.userId,
      recipient_name: session.name,
      status: session.status,
      turns: session.turns,
      max_turns: MAX_TURNS,
      started_at: new Date(session.startedAt).toISOString(),
      last_activity_at: new Date(session.lastActivityAt).toISOString(),
      stopped_at: session.stoppedAt ? new Date(session.stoppedAt).toISOString() : null,
      stop_reason: session.stopReason || null,
    };
  }

  function expireIdleSessions() {
    const stamp = now();
    for (const [userId, session] of sessions) {
      if (session.status === "active" && stamp - session.lastActivityAt > IDLE_TIMEOUT_MS) {
        stopSession(userId, "idle-timeout");
      }
    }
  }

  function stopSession(userId, reason) {
    const session = sessions.get(String(userId));
    if (!session || session.status !== "active") return null;
    session.status = "stopped";
    session.stoppedAt = now();
    session.stopReason = String(reason || "stopped").slice(0, 80);
    if (reason === "recipient-request") optedOut.add(String(userId));
    return publicSession(session);
  }

  function registerRoutes(app, auth) {
    const ownerAuth = (req, res, next) => auth(req, res, () => {
      if (req.dashboardAccount && req.dashboardAccount.role !== "owner") {
        return res.status(403).json({ ok: false, error: "Owner access is required for PM Battles." });
      }
      return next();
    });

    app.post("/api/dashboard/pm/battles/start", ownerAuth, async (req, res) => {
      const threadId = String(req.body?.thread_id || "").trim();
      const userId = String(req.body?.user_id || "").trim();
      const opening = String(req.body?.opening_message || "").trim();
      const name = String(req.body?.recipient_name || "Selected member").trim().slice(0, 100) || "Selected member";
      if (req.body?.confirmed !== true) {
        return res.status(400).json({ ok: false, error: "Confirm the selected recipient and opening message before starting." });
      }
      if (!/^\d{6,32}$/.test(threadId) || !isKnownGroup(threadId)) {
        return res.status(400).json({ ok: false, error: "Choose a group from the refreshed group list." });
      }
      if (!MEMBER_ID_RE.test(userId) || !opening || opening.length > 1200) {
        return res.status(400).json({ ok: false, error: "Choose one valid member and an opening message of 1–1200 characters." });
      }
      if (optedOut.has(userId)) {
        return res.status(403).json({ ok: false, error: "This member previously asked the bot to stop PMing them. A new battle cannot be started." });
      }
      const api = getApi();
      if (!api) return res.status(409).json({ ok: false, error: "Messenger is not connected." });
      expireIdleSessions();
      const existing = sessions.get(userId);
      if (existing?.status === "active") {
        return res.status(409).json({ ok: false, error: "This member already has an active PM Battle." });
      }
      if ([...sessions.values()].some(row => row.status === "active")) {
        return res.status(409).json({ ok: false, error: "Only one PM Battle can run at a time." });
      }

      try {
        const result = await resolveMembers(api, threadId);
        const members = Array.isArray(result?.members) ? result.members : [];
        const member = members.find(row => String(row?.user_id || "") === userId);
        if (!member) return res.status(400).json({ ok: false, error: "That member is no longer in the selected group. Reload the member list." });

        const session = {
          threadId,
          userId,
          name: String(member.name || name).slice(0, 100),
          status: "active",
          turns: 0,
          startedAt: now(),
          lastActivityAt: now(),
          lastReplyAt: 0,
          stoppedAt: 0,
          stopReason: "",
        };
        // Register before sending so a fast recipient reply is not lost.
        sessions.set(userId, session);
        try {
          await send(api, opening, userId);
        } catch (error) {
          sessions.delete(userId);
          throw error;
        }
        return res.status(201).json({ ok: true, session: publicSession(session) });
      } catch (error) {
        console.warn("[PM-BATTLES] Start failed:", String(error?.message || error).slice(0, 180));
        return res.status(502).json({ ok: false, error: "Messenger could not confirm the opening message. Check the conversation before retrying." });
      }
    });

    app.post("/api/dashboard/pm/battles/stop", ownerAuth, (req, res) => {
      const userId = String(req.body?.user_id || "").trim();
      const session = stopSession(userId, "owner-stopped");
      if (!session) return res.status(404).json({ ok: false, error: "No active PM Battle exists for this member." });
      return res.json({ ok: true, session });
    });

    app.get("/api/dashboard/pm/battles", ownerAuth, (_req, res) => {
      expireIdleSessions();
      return res.json({
        ok: true,
        sessions: [...sessions.values()].map(publicSession).sort((a, b) => b.started_at.localeCompare(a.started_at)),
      });
    });
  }

  async function handleIncoming(api, event) {
    const userId = String(event?.senderID || "").trim();
    const threadId = String(event?.threadID || "").trim();
    const body = String(event?.body || "").trim();
    if (!userId || !threadId || !body || event?.type !== "message" && event?.type !== "message_reply") return false;

    const session = sessions.get(userId);
    if (!session || session.status !== "active" || threadId !== userId) return false;
    if (String(api?.getCurrentUserID?.() || "") === userId) return false;

    const stamp = now();
    if (stamp - session.lastActivityAt > IDLE_TIMEOUT_MS) {
      stopSession(userId, "idle-timeout");
      return true;
    }
    if (STOP_RE.test(body)) {
      stopSession(userId, "recipient-request");
      return true;
    }
    if (session.turns >= MAX_TURNS) {
      stopSession(userId, "turn-limit");
      return true;
    }
    if (processing.has(userId) || stamp - session.lastReplyAt < MIN_REPLY_GAP_MS) return true;

    processing.add(userId);
    session.lastActivityAt = stamp;
    try {
      const reply = await getHybridReply({
        api,
        event,
        text: body,
        senderId: userId,
        threadId,
        turn: session.turns + 1,
        recipientName: session.name,
      });
      const message = String(reply || "").trim().slice(0, 1200);
      if (!message) return true;
      // Re-check session state after generation; the owner or recipient may
      // have stopped the battle while the AI request was in flight.
      if (session.status !== "active") return true;
      await send(api, message, userId);
      session.turns += 1;
      session.lastReplyAt = now();
      session.lastActivityAt = session.lastReplyAt;
      if (session.turns >= MAX_TURNS) stopSession(userId, "turn-limit");
    } catch (error) {
      console.warn("[PM-BATTLES] Reply failed:", String(error?.message || error).slice(0, 180));
      // Do not send repeated error messages to the recipient. Leave the battle
      // active so a later reply can be handled if the failure was transient.
    } finally {
      processing.delete(userId);
    }
    return true;
  }

  return { registerRoutes, handleIncoming, stopSession, getSessions: () => [...sessions.values()].map(publicSession) };
}

module.exports = { createPmBattles, STOP_RE, MAX_TURNS, IDLE_TIMEOUT_MS };
