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
    for (const file of sourceFiles) {
      const text = fs.readFileSync(file, "utf8");
      if (/\baxios\b/.test(text)) matches.axios++;
      if (/https?-proxy-agent|ProxyAgent|proxy-agent/i.test(text)) { matches.proxyAgent++; const re = /https?-proxy-agent|ProxyAgent|proxy-agent/ig; let hit; let count = 0; while ((hit = re.exec(text)) && count++ < 12) transportEvidence.push({ file: path.relative(packageRoot, file), offset: hit.index, context: text.slice(Math.max(0, hit.index - 220), Math.min(text.length, hit.index + 420)).replace(/\\s+/g, " ").slice(0, 640) }); }
      if (/\bmqtt\b/i.test(text)) matches.mqtt++;
      if (/websocket-stream|WebSocket/i.test(text)) matches.websocket++;
      if (/proxy.{0,80}(?:fallback|direct)|(?:fallback|direct).{0,80}proxy/i.test(text)) matches.directFallback++;
    }
    report.push({ version, dependencies: pkg.dependencies || {}, packageMain: pkg.main || "index.js", entry, loginExport: typeof exported === "function" ? "module function" : "named login", sourceFiles: sourceFiles.length, staticTransportIndicators: matches, transportEvidence: transportEvidence.slice(0, 80) });
  }
  console.log(JSON.stringify({ purpose: "Read-only package/API reconnaissance; not a proxy-safety or live-delivery certification.", report }, null, 2));
} finally { fs.rmSync(root, { recursive: true, force: true }); }