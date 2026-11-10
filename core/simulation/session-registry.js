"use strict";

/**
 * Bounded, thread-isolated in-memory metrics registry.
 * Stores aggregate counters and a short sample history only.
 */
class SessionRegistry {
  constructor(options = {}) {
    this.maxSessions = Math.max(1, Math.floor(Number(options.maxSessions) || 1000));
    this.maxHistory = Math.max(1, Math.floor(Number(options.maxHistory) || 100));
    this.ttlMs = Math.max(1000, Number(options.ttlMs) || 30 * 60 * 1000);
    this.sessions = new Map();
  }

  prune(now = Date.now()) {
    for (const [threadID, session] of this.sessions) {
      if (now - session.lastEventTimestamp > this.ttlMs) this.sessions.delete(threadID);
    }
    while (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined) break;
      this.sessions.delete(oldestKey);
    }
  }

  getOrCreateSession(threadID) {
    const id = String(threadID || "").trim();
    if (!id) throw new TypeError("threadID is required");
    const now = Date.now();
    let session = this.sessions.get(id);
    if (!session) {
      this.prune(now);
      session = { threadID: id, messageCount: 0, simulatedLatencyHistory: [], lastEventTimestamp: now };
      this.sessions.set(id, session);
    } else {
      // Refresh insertion order for simple least-recently-used eviction.
      this.sessions.delete(id);
      this.sessions.set(id, session);
    }
    return session;
  }

  recordMetrics(threadID, simulatedLatency) {
    const latency = Number(simulatedLatency);
    if (!Number.isFinite(latency) || latency < 0) throw new TypeError("simulatedLatency must be a non-negative finite number");
    const session = this.getOrCreateSession(threadID);
    session.messageCount += 1;
    session.simulatedLatencyHistory.push(latency);
    if (session.simulatedLatencyHistory.length > this.maxHistory) {
      session.simulatedLatencyHistory.splice(0, session.simulatedLatencyHistory.length - this.maxHistory);
    }
    session.lastEventTimestamp = Date.now();
    return session;
  }

  clearRegistry() {
    this.sessions.clear();
  }

  getStats() {
    return { sessionCount: this.sessions.size };
  }
}

module.exports = new SessionRegistry();
