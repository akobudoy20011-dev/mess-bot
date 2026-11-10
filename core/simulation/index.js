"use strict";

const GaussianEngine = require("./gaussian-engine");
const ConcurrencyManager = require("./concurrency-manager");
const sessionRegistry = require("./session-registry");

class SimulationSubsystem {
  constructor() {
    this.enabled = false;
    this.initialized = false;
    this.isShuttingDown = false;
    this.engine = null;
    this.concurrency = null;
  }

  initialize() {
    if (this.initialized) return this.enabled;
    this.initialized = true;
    try {
      this.enabled = process.env.ENABLE_ECLIPSE_SIMULATION === "true";
      if (!this.enabled) {
        console.log("[Simulation] Shadow telemetry is disabled.");
        return false;
      }
      this.engine = new GaussianEngine(4321);
      this.concurrency = new ConcurrencyManager(3, 50, 15000);
      console.log("[Simulation] ECLIPSE Simulation Core v2 initialized (observer-only).");
      return true;
    } catch (error) {
      this.enabled = false;
      this.engine = null;
      this.concurrency = null;
      console.error("[Simulation] Initialization soft-failed:", error?.message || error);
      return false;
    }
  }

  async queueShadowSimulation(metadata) {
    if (!this.enabled || this.isShuttingDown || !this.concurrency || !this.engine) return false;
    const threadID = String(metadata?.threadID || "").trim();
    if (!threadID) return false;

    let release;
    try {
      release = await this.concurrency.acquireSlot();
      if (this.isShuttingDown) return false;

      // Synthetic metric only: deliberately no sleep, API access, or message dispatch.
      const latencySample = this.engine.generateSample(1500, 300);
      sessionRegistry.recordMetrics(threadID, latencySample);
      return true;
    } catch (error) {
      if (!this.isShuttingDown) {
        console.warn("[Simulation] Shadow task skipped:", error?.message || error);
      }
      return false;
    } finally {
      if (release) release();
    }
  }

  shutdown() {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;
    if (this.concurrency) this.concurrency.shutdown();
    sessionRegistry.clearRegistry();
    this.enabled = false;
    console.log("[Simulation] Shadow telemetry stopped.");
  }
}

module.exports = new SimulationSubsystem();
