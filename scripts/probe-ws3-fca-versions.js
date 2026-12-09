"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const versions = ["2.0.1", "3.5.2"];
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ws3-fca-probe-"));
const report = [];
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (!["node_modules", ".git"].includes(entry.name)) walk(file, out); }
    else if (/\.(?:js|cjs|mjs)$/.test(entry.name)) out.push(file);
  }
  return out;
}
function snippets(source, patterns, limit = 24) {
  const found = [];
  for (const pattern of patterns) {
    const re = new RegExp(pattern, "ig");
    let hit;
    while ((hit = re.exec(source)) && found.length < limit) {
      found.push({ offset: hit.index, context: source.slice(Math.max(0, hit.index - 180), Math.min(source.length, hit.index + 300)).replace(/\s+/g, " ").slice(0, 500) });
    }
  }
  return found;
}
try {
  for (const version of versions) {
    const prefix = path.join(root, version); fs.mkdirSync(prefix, { recursive: true });
    const install = spawnSync("npm", ["install", "--prefix", prefix, "--no-audit", "--no-fund", "--ignore-scripts", "--no-save", "ws3-fca@" + version], { encoding: "utf8", timeout: 180000 });
    if (install.status !== 0) throw new Error("npm install ws3-fca@" + version + " failed:\n" + (install.stderr || install.stdout));
    const packageRoot = path.join(prefix, "node_modules", "ws3-fca");
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    if (pkg.version !== version) throw new Error("Expected " + version + ", installed " + pkg.version);
    const entry = require.resolve(packageRoot); const exported = require(entry);
    const login = typeof exported === "function" ? exported : exported && exported.login;
    if (typeof login !== "function") throw new Error("ws3-fca@" + version + " does not expose callable login");
    const sourceFiles = walk(packageRoot);
    const matches = { axios: 0, proxyAgent: 0, mqtt: 0, websocket: 0, directFallback: 0 };
    const transportEvidence = [];
    const httpEvidence = [];
    const httpFileSamples = [];
    for (const file of sourceFiles) {
      const source = fs.readFileSync(file, "utf8");
      const relative = path.relative(packageRoot, file);
      if (/\baxios\b|\bfetch\s*\(|https?\.request|\brequest\s*\(/i.test(source)) {\n        if (httpFileSamples.length < 20) httpFileSamples.push({ file: relative, source: source.slice(0, 5000) });
        matches.axios++;
        const hits = snippets(source, ["axios\\s*\\.\\s*(?:create|get|post|put|patch|request)", "axios\\s*\\(", "proxy\\s*:", "https?\\.request", "\\bfetch\\s*\\("], 18);
        if (hits.length) httpEvidence.push({ file: relative, snippets: hits });
      }
      if (/https?-proxy-agent|ProxyAgent|proxy-agent/i.test(source)) {
        matches.proxyAgent++;
        const hits = snippets(source, ["https?-proxy-agent|ProxyAgent|proxy-agent", "globalOptions\\.proxy", "options\\.proxy"], 8);
        for (const hit of hits) transportEvidence.push({ file: relative, ...hit });
      }
      if (/\bmqtt\b/i.test(source)) matches.mqtt++;
      if (/websocket-stream|WebSocket/i.test(source)) matches.websocket++;
      if (/proxy.{0,80}(?:fallback|direct)|(?:fallback|direct).{0,80}proxy/i.test(source)) matches.directFallback++;
    }
    report.push({ version, dependencies: pkg.dependencies || {}, packageMain: pkg.main || "index.js", entry, loginExport: typeof exported === "function" ? "module function" : "named login", sourceFiles: sourceFiles.length, staticTransportIndicators: matches, transportEvidence: transportEvidence.slice(0, 80), httpEvidence: httpEvidence.slice(0, 60), httpFileSamples });
  }
  console.log(JSON.stringify({ purpose: "Read-only static package reconnaissance; not a proxy-safety or live-delivery certification.", report }, null, 2));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
