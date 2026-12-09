"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ENGINE_SPECS = Object.freeze({
  "3.5.2": Object.freeze({ packageName: "ws3-fca", expectedVersion: "3.5.2", loginInputMode: "appStateObject" }),
  "2.0.1": Object.freeze({ packageName: "ws3-fca-legacy", expectedVersion: "2.0.1", loginInputMode: "rawAppState" }),
});

function packageMetadata(packageName, deps = {}) {
  const resolve = deps.resolve || require.resolve;
  const readFileSync = deps.readFileSync || fs.readFileSync;
  let resolved;
  try { resolved = resolve(packageName); } catch { return null; }
  let directory = path.dirname(resolved);
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      const metadata = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
      if (metadata && typeof metadata.version === "string") return metadata;
    } catch {}
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return null;
}

function getEngineStatus(deps = {}) {
  return Object.entries(ENGINE_SPECS).map(([id, spec]) => {
    const metadata = packageMetadata(spec.packageName, deps);
    const installed = metadata?.name === "ws3-fca" && metadata.version === spec.expectedVersion;
    return {
      id,
      label: "ws3-fca@" + id,
      package_name: spec.packageName,
      installed,
      selectable: installed,
      status: installed ? "installed" : metadata ? "version_mismatch" : "not_installed",
      installed_version: metadata?.version || null,
      reason: installed
        ? "Exact package version is present in this build."
        : metadata
          ? "Package metadata did not match the required version."
          : "This engine is not installed in this build.",
    };
  });
}

function loadEngine(version, deps = {}) {
  const spec = ENGINE_SPECS[String(version)];
  if (!spec) throw new Error("Unsupported Messenger engine: " + String(version));
  const metadata = packageMetadata(spec.packageName, deps);
  if (metadata?.name !== "ws3-fca" || metadata.version !== spec.expectedVersion) {
    throw new Error("ws3-fca@" + version + " is not installed in this bot build.");
  }
  const load = deps.load || require;
  const client = load(spec.packageName);
  const login = typeof client?.login === "function" ? client.login : null;
  if (!login) throw new Error("ws3-fca@" + version + " does not expose the expected login() API.");
  return { id: String(version), packageName: spec.packageName, login };
}

function buildLoginInput(version, appState) {
  if (!Array.isArray(appState) || appState.length === 0) {
    throw new TypeError("Messenger login requires a non-empty appState array.");
  }
  const spec = ENGINE_SPECS[String(version)];
  if (!spec) throw new Error("Unsupported Messenger engine: " + String(version));
  return spec.loginInputMode === "rawAppState" ? appState : { appState };
}

module.exports = { ENGINE_SPECS, getEngineStatus, loadEngine, buildLoginInput };
