"use strict";

/**
 * Bounded in-process admission control for observer-only work.
 * acquireSlot() resolves to an idempotent release function.
 */
class ConcurrencyManager {
  constructor(maxConcurrency = 3, globalLimit = 50, dispatcherTimeout = 15000) {
    this.maxConcurrency = Math.max(1, Math.floor(Number(maxConcurrency) || 1));
    this.globalLimit = Math.max(this.maxConcurrency, Math.floor(Number(globalLimit) || this.maxConcurrency));
    this.dispatcherTimeout = Math.max(1, Number(dispatcherTimeout) || 15000);
    this.activeTasks = 0;
    this.waitingQueue = [];
    this.closed = false;
  }

  acquireSlot() {
    if (this.closed) return Promise.reject(new Error("[Simulation] Admission is closed."));
    if (this.activeTasks + this.waitingQueue.length >= this.globalLimit) {
      return Promise.reject(new Error("[Simulation] Backpressure limit reached."));
    }

    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null, settled: false };
      waiter.timer = setTimeout(() => {
        const index = this.waitingQueue.indexOf(waiter);
        if (index !== -1) this.waitingQueue.splice(index, 1);
        if (waiter.settled) return;
        waiter.settled = true;
        reject(new Error("[Simulation] Dispatcher admission timed out."));
      }, this.dispatcherTimeout);
      if (typeof waiter.timer.unref === "function") waiter.timer.unref();
      this.waitingQueue.push(waiter);
      this.dispatchNext();
    });
  }

  dispatchNext() {
    while (!this.closed && this.activeTasks < this.maxConcurrency && this.waitingQueue.length) {
      const waiter = this.waitingQueue.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      clearTimeout(waiter.timer);
      this.activeTasks += 1;
      let released = false;
      waiter.resolve(() => {
        if (released) return;
        released = true;
        this.activeTasks = Math.max(0, this.activeTasks - 1);
        this.dispatchNext();
      });
    }
  }

  shutdown(reason = "Simulation subsystem shutting down.") {
    if (this.closed) return;
    this.closed = true;
    const error = new Error(reason);
    for (const waiter of this.waitingQueue.splice(0)) {
      clearTimeout(waiter.timer);
      if (!waiter.settled) {
        waiter.settled = true;
        waiter.reject(error);
      }
    }
  }

  getStats() {
    return {
      activeTasks: this.activeTasks,
      waitingTasks: this.waitingQueue.length,
      closed: this.closed,
      maxConcurrency: this.maxConcurrency,
      globalLimit: this.globalLimit,
    };
  }
}

module.exports = ConcurrencyManager;
