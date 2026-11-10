"use strict";

/**
 * Deterministic Gaussian sampler for synthetic shadow metrics only.
 * This module does not schedule, delay, or dispatch Messenger activity.
 */
class GaussianEngine {
  constructor(seed = 12345) {
    this.state = Number(seed) >>> 0;
    if (this.state === 0) this.state = 1;
  }

  // 32-bit LCG: reproducible sequence for a given non-zero seed.
  nextRandom() {
    this.state = (Math.imul(1664525, this.state) + 1013904223) >>> 0;
    return this.state / 0x100000000;
  }

  generateSample(mean, stdDev, options = {}) {
    const center = Number(mean);
    const spread = Number(stdDev);
    const maxAttempts = Math.max(1, Math.min(100, Number(options.maxAttempts) || 20));
    const boundDeviations = Math.max(0.5, Math.min(8, Number(options.boundDeviations) || 2.5));

    if (!Number.isFinite(center) || !Number.isFinite(spread) || spread < 0) {
      throw new TypeError("mean must be finite and stdDev must be finite and non-negative");
    }
    if (spread === 0) return center;

    const min = center - spread * boundDeviations;
    const max = center + spread * boundDeviations;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let u = this.nextRandom();
      let v = this.nextRandom();
      if (u <= 0) u = Number.EPSILON;
      if (v <= 0) v = Number.EPSILON;
      const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      const sample = center + z * spread;
      if (Number.isFinite(sample) && sample >= min && sample <= max) return sample;
    }

    // Bounded deterministic fallback; avoids an infinite re-roll loop.
    return center;
  }
}

module.exports = GaussianEngine;
