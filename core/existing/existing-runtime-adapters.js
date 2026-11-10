"use strict";

const simulationGateway = require("../simulation");

/**
 * Non-blocking observer bridge. Receives copied scalar metadata only;
 * never receives or retains the Messenger API object or mutable event.
 */
const ExistingRuntimeAdapters = {
  processMessageEventShadow(event) {
    try {
      if (!event || !event.threadID || typeof event.body !== "string" || !event.body.trim()) return false;
      const body = event.body;
      const metadata = Object.freeze({
        threadID: String(event.threadID),
        wordCount: body.trim() ? body.trim().split(/\s+/).length : 0,
        timestamp: Number.isFinite(Number(event.timestamp)) ? Number(event.timestamp) : Date.now(),
      });

      // Intentionally fire-and-forget: telemetry cannot delay the router.
      void simulationGateway.queueShadowSimulation(metadata).catch((error) => {
        console.warn("[Simulation Shadow Layer] Telemetry skipped:", error?.message || error);
      });
      return true;
    } catch (error) {
      console.warn("[Simulation Shadow Layer] Adapter failed safely:", error?.message || error);
      return false;
    }
  },
};

module.exports = ExistingRuntimeAdapters;
