"use strict";

const path = require("node:path");
const { spawn } = require("node:child_process");

const EVENT_PREFIX = "ECLIPSE_DISCORD_EVENT ";

function createDiscordRuntimeAdapter(options = {}) {
  const spawnProcess = options.spawn || spawn;
  const logger = options.logger || console;
  const rootDir = options.rootDir || __dirname;
  const scriptPath = options.scriptPath || path.join(rootDir, "discord_runtime", "main.py");
  const pythonExecutable = options.pythonExecutable || process.env.PYTHON_EXECUTABLE || "python3";
  const startupTimeoutMs = Number(options.startupTimeoutMs) || 60_000;
  const stopTimeoutMs = Number(options.stopTimeoutMs) || 8_000;
  const heartbeatTimeoutMs = Number(options.heartbeatTimeoutMs) || 35_000;
  let activeHandle = null;
  let latestMetrics = null;
  let metricsObservedAt = null;

  function normalizeMetrics(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const number = key => value[key] == null || value[key] === "" || !Number.isFinite(Number(value[key]))
      ? null
      : Math.max(0, Number(value[key]));
    return {
      guild_count: number("guild_count"),
      member_count: number("member_count"),
      latency_ms: number("latency_ms"),
      command_count: number("command_count"),
      command_error_count: number("command_error_count"),
      registered_command_count: number("registered_command_count"),
      active_game_sessions: number("active_game_sessions"),
      uptime_seconds: number("uptime_seconds"),
      gateway_connected: typeof value.gateway_connected === "boolean" ? value.gateway_connected : null,
      connection_state: typeof value.connection_state === "string" ? value.connection_state.slice(0, 32) : "UNKNOWN",
      commands: Array.isArray(value.commands) ? value.commands.slice(0, 100).filter(item =>
        item && typeof item.name === "string"
      ).map(item => ({
        name: item.name.slice(0, 80),
        description: typeof item.description === "string" ? item.description.slice(0, 100) : "",
      })) : [],
      guilds: Array.isArray(value.guilds) ? value.guilds.slice(0, 100).filter(item =>
        item && typeof item.id === "string" && typeof item.name === "string"
      ).map(item => ({
        id: item.id.slice(0, 32),
        name: item.name.slice(0, 100),
        member_count: Number.isFinite(Number(item.member_count)) ? Math.max(0, Number(item.member_count)) : null,
        commands_completed: Number.isFinite(Number(item.commands_completed)) ? Math.max(0, Number(item.commands_completed)) : 0,
        commands_failed: Number.isFinite(Number(item.commands_failed)) ? Math.max(0, Number(item.commands_failed)) : 0,
      })) : [],
    };
  }

  function getMetrics() {
    if (!latestMetrics) return { available: false, stale: true, observed_at: null, gateway_connected: false, connection_state: "UNKNOWN" };
    return {
      ...latestMetrics,
      available: true,
      observed_at: metricsObservedAt,
      stale: !metricsObservedAt || Date.now() - Date.parse(metricsObservedAt) > 30_000,
    };
  }

  function redact(value, token) {
    const message = String(value || "");
    return token ? message.split(token).join("[REDACTED]") : message;
  }

  async function waitForExit(child, exitPromise, timeoutMs) {
    let timer;
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      timer.unref?.();
    });
    const result = await Promise.race([exitPromise, timeout]);
    clearTimeout(timer);
    return result;
  }

  async function start() {
    if (activeHandle && await activeHandle.health()) return activeHandle;
    const token = String(process.env.DISCORD_BOT_TOKEN || "").trim();
    if (!token) throw new Error("DISCORD_BOT_TOKEN is not configured; Discord was not started.");

    latestMetrics = null;
    metricsObservedAt = null;
    const child = spawnProcess(pythonExecutable, [scriptPath], {
      cwd: rootDir,
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        ECLIPSE_DISCORD_MANAGED: "1",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdoutBuffer = "";
    let lastHeartbeatAt = 0;
    let readyResolve;
    let readyReject;
    let spawnError = null;
    let childFailureMessage = null;
    let exitInfo = null;
    let stopped = false;
    const readyPromise = new Promise((resolve, reject) => {
      readyResolve = resolve;
      readyReject = reject;
    });
    const exitPromise = new Promise(resolve => {
      child.once("exit", (code, signal) => {
        exitInfo = { code, signal };
        if (latestMetrics) {
          latestMetrics = { ...latestMetrics, gateway_connected: false, connection_state: "DISCONNECTED" };
          metricsObservedAt = new Date().toISOString();
        }
        if (!stopped) {
          readyReject(new Error(childFailureMessage || "Discord child exited before or during readiness (code " + code + ")."));
        }
        resolve(exitInfo);
      });
    });
    child.once("error", error => {
      spawnError = error;
      readyReject(new Error("Unable to launch Discord runtime: " + (error?.message || "spawn error")));
    });

    function consumeLine(line) {
      if (!line.startsWith(EVENT_PREFIX)) {
        const safe = redact(line, token);
        if (safe.trim()) logger.info?.("[DISCORD child] " + safe.slice(0, 1000));
        return;
      }
      let event;
      try {
        event = JSON.parse(line.slice(EVENT_PREFIX.length));
      } catch {
        logger.warn?.("[DISCORD child] Ignored malformed IPC event.");
        return;
      }
      if (event.type === "ready" || event.type === "heartbeat" || event.type === "gateway_disconnected" || event.type === "gateway_resumed") {
        if (event.type === "ready" || event.type === "heartbeat") lastHeartbeatAt = Date.now();
        const normalized = normalizeMetrics(event.metrics);
        if (normalized) {
          latestMetrics = normalized;
          metricsObservedAt = new Date().toISOString();
        } else if (latestMetrics && event.type === "gateway_disconnected") {
          latestMetrics = { ...latestMetrics, gateway_connected: false, connection_state: "DISCONNECTED" };
          metricsObservedAt = new Date().toISOString();
        } else if (latestMetrics && event.type === "gateway_resumed") {
          latestMetrics = { ...latestMetrics, gateway_connected: true, connection_state: "CONNECTED" };
          metricsObservedAt = new Date().toISOString();
        }
      }
      if (event.type === "ready") readyResolve();
      if (event.type === "fatal") {
        childFailureMessage = redact(event.message || event.error_type, token).slice(0, 500);
        logger.error?.("[DISCORD child] " + childFailureMessage);
      }
      if (typeof options.onEvent === "function") {
        const sendToChild = payload => {
          if (!child.stdin || child.stdin.destroyed || typeof child.stdin.write !== "function") {
            throw new Error("Discord runtime stdin is unavailable for IPC response.");
          }
          child.stdin.write(JSON.stringify(payload) + "\n");
        };
        Promise.resolve(options.onEvent(event, sendToChild)).catch(error => {
          logger.error?.("[DISCORD child] IPC handler failed:", redact(error?.message || error, token));
        });
      }
    }

    child.stdout?.on("data", chunk => {
      stdoutBuffer += String(chunk);
      let newline;
      while ((newline = stdoutBuffer.indexOf("\n")) >= 0) {
        const line = stdoutBuffer.slice(0, newline).trim();
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        if (line) consumeLine(line);
      }
    });
    child.stderr?.on("data", chunk => {
      const message = redact(String(chunk).trim(), token).slice(0, 1000);
      if (/\b429\b|global rate limit|blocked from accessing our api/i.test(message)) {
        childFailureMessage = message.slice(0, 500);
      }
      if (message) logger.warn?.("[DISCORD child] " + message);
    });

    let startupTimer;
    const timeoutPromise = new Promise((_, reject) => {
      startupTimer = setTimeout(() => reject(new Error("Discord runtime readiness timed out.")), startupTimeoutMs);
    });

    try {
      await Promise.race([readyPromise, timeoutPromise]);
      clearTimeout(startupTimer);
      const handle = {
        async health() {
          return !stopped && !spawnError && exitInfo === null &&
            lastHeartbeatAt > 0 && Date.now() - lastHeartbeatAt <= heartbeatTimeoutMs &&
            latestMetrics?.gateway_connected === true;
        },
        healthReason() {
          if (stopped) return "Discord runtime is stopped.";
          if (spawnError) return "Discord runtime could not be launched.";
          if (exitInfo) return childFailureMessage || ("Discord child exited (code " + exitInfo.code + ").");
          if (lastHeartbeatAt === 0 || Date.now() - lastHeartbeatAt > heartbeatTimeoutMs) {
            return "Discord gateway heartbeat is stale.";
          }
          if (latestMetrics?.gateway_connected !== true) return "Discord gateway is disconnected.";
          return null;
        },
        async stop() {
          if (stopped) return;
          stopped = true;
          if (exitInfo === null) {
            child.kill("SIGTERM");
            const graceful = await waitForExit(child, exitPromise, stopTimeoutMs);
            if (!graceful) {
              child.kill("SIGKILL");
              const forced = await waitForExit(child, exitPromise, Math.min(stopTimeoutMs, 5_000));
              if (!forced) throw new Error("Discord child did not exit after SIGKILL.");
            }
          }
          if (activeHandle === handle) activeHandle = null;
        },
      };
      activeHandle = handle;
      return handle;
    } catch (error) {
      clearTimeout(startupTimer);
      stopped = true;
      if (exitInfo === null) {
        child.kill("SIGTERM");
        const graceful = await waitForExit(child, exitPromise, Math.min(stopTimeoutMs, 2_000));
        if (!graceful) child.kill("SIGKILL");
      }
      throw error;
    }
  }

  async function stop(handle = activeHandle) {
    if (handle && typeof handle.stop === "function") return handle.stop();
    if (activeHandle) return activeHandle.stop();
  }

  return Object.freeze({ start, stop, getMetrics });
}

module.exports = { EVENT_PREFIX, createDiscordRuntimeAdapter };
