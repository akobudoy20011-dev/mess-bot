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
    if (entry.isDirectory()) {
      if (!["node_modules", ".git"].includes(entry.name)) walk(file, out);
    } else if (/\.(?:js|cjs|mjs)$/.test(entry.name)) {
      out.push(file);
    }
  }
  return out;
}

function snippets(source, patterns, limit = 30) {
  const found = [];
  for (const pattern of patterns) {
    const re = new RegExp(pattern, "ig");
    let hit;
    while ((hit = re.exec(source)) && found.length < limit) {
      found.push({
        offset: hit.index,
        context: source.slice(Math.max(0, hit.index - 220), Math.min(source.length, hit.index + 360))
          .replace(/\s+/g, " ").slice(0, 600)
      });
    }
  }
  return found;
}

try {
  for (const version of versions) {
    const prefix = path.join(root, version);
    fs.mkdirSync(prefix, { recursive: true });
    const install = spawnSync("npm", [
      "install", "--prefix", prefix, "--no-audit", "--no-fund",
      "--ignore-scripts", "--no-save", "ws3-fca@" + version
    ], { encoding: "utf8", timeout: 180000 });
    if (install.status !== 0) {
      throw new Error("npm install ws3-fca@" + version + " failed:\n" + (install.stderr || install.stdout));
    }

    const packageRoot = path.join(prefix, "node_modules", "ws3-fca");
    let legacyPatchResult = null;
    if (version === "2.0.1") {
      const { patchLegacyPackage } = require("../ws3FcaLegacyTransport");
      legacyPatchResult = patchLegacyPackage(packageRoot, { appRoot: process.cwd() });
      for (const relative of ["utils.js", "src/listenMqtt.js", "src/stopListenMqtt.js", "src/changeAvatar.js"]) {
        const checked = spawnSync(process.execPath, ["--check", path.join(packageRoot, relative)], { encoding: "utf8" });
        if (checked.status !== 0) throw new Error("Patched ws3-fca@2.0.1 syntax check failed for " + relative + ": " + (checked.stderr || checked.stdout));
      }
      const repeatPatchResult = patchLegacyPackage(packageRoot, { appRoot: process.cwd() });
      const stopFactory = require(path.join(packageRoot, "src", "stopListenMqtt.js"));
      const stopCalls = [];
      const stopContext = {
        mqttClient: {
          unsubscribe: topic => stopCalls.push(["unsubscribe", topic]),
          publish: (...args) => stopCalls.push(["publish", ...args]),
          end: (force, callback) => { stopCalls.push(["end", force]); if (callback) callback(); }
        }
      };
      const stopResult = stopFactory({}, {}, stopContext)();
      if (stopResult !== true || stopContext.__eclipseMqttStopRequested !== true || stopContext.mqttClient !== null || stopCalls.length !== 5) {
        throw new Error("Patched legacy stop API did not stop the active MQTT client.");
      }
      const pendingContext = {};
      const pendingStopResult = stopFactory({}, {}, pendingContext)();
      if (pendingStopResult !== true || pendingContext.__eclipseMqttStopRequested !== true) {
        throw new Error("Patched legacy stop API did not cancel pending MQTT startup.");
      }
      legacyPatchResult.stopApiRuntimeProbe = { activeClientStopped: true, pendingStartupCancelled: true };
      if (!repeatPatchResult.alreadyPatched) throw new Error("Legacy transport patch is not idempotent.");
      legacyPatchResult.idempotent = repeatPatchResult.alreadyPatched;
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    if (pkg.version !== version) throw new Error("Expected " + version + ", installed " + pkg.version);

    const entry = require.resolve(packageRoot);
    const exported = require(entry);
    const login = typeof exported === "function" ? exported : exported && exported.login;
    if (typeof login !== "function") throw new Error("ws3-fca@" + version + " does not expose callable login");

    const sourceFiles = walk(packageRoot);
    const matches = { axiosFiles: 0, rawAxiosCalls: 0, sharedProxyConfigFiles: 0, setProxyCalls: 0, proxyAgentFiles: 0, mqttFiles: 0, websocketFiles: 0, directFallbackPatterns: 0 };
    const httpEvidence = [];
    const proxyEvidence = [];
    const rawRequestEvidence = [];

    for (const file of sourceFiles) {
      const source = fs.readFileSync(file, "utf8");
      const relative = path.relative(packageRoot, file);
      const httpHits = snippets(source, [
        "axios\\s*\\.\\s*(?:create|get|post|put|patch|request)",
        "\\b(?:axios|Fetch)\\s*\\(",
        "\\bfetch\\s*\\(",
        "\\bhttps?\\.request\\s*\\(",
        "\\brequest\\s*\\("
      ], 24);
      if (httpHits.length) {
        matches.axiosFiles++;
        if (httpEvidence.length < 50) httpEvidence.push({ file: relative, snippets: httpHits });
      }

      const rawAxios = snippets(source, [
        "(?:const|let|var)\\s+\\w+\\s*=\\s*require\\(['\"]axios['\"]\\)",
        "\\b(?:axios|Fetch)\\s*\\.\\s*(?:get|post|put|patch|request)\\s*\\("
      ], 30);
      if (rawAxios.length) {
        matches.rawAxiosCalls += rawAxios.filter(x => /\.(?:get|post|put|patch|request)\s*\(/i.test(x.context)).length;
        if (rawRequestEvidence.length < 50) rawRequestEvidence.push({ file: relative, snippets: rawAxios });
      }

      const proxyHits = snippets(source, [
        "setProxy\\s*\\(",
        "globalOptions\\s*\\.\\s*proxy",
        "proxyConfig",
        "https?-proxy-agent|ProxyAgent|proxy-agent",
        "proxy\\s*:"
      ], 30);
      if (proxyHits.length) {
        matches.sharedProxyConfigFiles++;
        matches.setProxyCalls += proxyHits.filter(x => /setProxy\s*\(/i.test(x.context)).length;
        if (proxyEvidence.length < 60) proxyEvidence.push({ file: relative, snippets: proxyHits });
      }

      if (/https?-proxy-agent|ProxyAgent|proxy-agent/i.test(source)) matches.proxyAgentFiles++;
      if (/\bmqtt\b/i.test(source)) matches.mqttFiles++;
      if (/websocket-stream|WebSocket/i.test(source)) matches.websocketFiles++;
      if (/proxy.{0,80}(?:fallback|direct)|(?:fallback|direct).{0,80}proxy/i.test(source)) matches.directFallbackPatterns++;
    }

    const apiSourceEvidence = sourceFiles
      .filter(file => /sendMessage|setMessageReaction|changeNickname|setTitle|gcname|nickname|gcmember|gcrule|addUserToGroup|removeUserFromGroup|changeAdminStatus|changeGroupImage|stopListenMqtt|getThreadInfo/i.test(path.basename(file)))
      .map(file => ({
        file: path.relative(packageRoot, file),
        source: fs.readFileSync(file, "utf8").slice(0, 14000)
      }));
    const sendSource = apiSourceEvidence.find(item => path.basename(item.file) === "sendMessage.js")?.source || "";
    let apiContract = null;
    if (version === "2.0.1") {
      if (!/return function sendMessage\(msg, threadID, callback, replyToMessage, isGroup\)/.test(sendSource) || !/return returnPromise;/.test(sendSource)) {
        throw new Error("Published ws3-fca@2.0.1 sendMessage signature no longer matches the tested legacy adapter contract.");
      }
      const requiredLegacyApis = ["setMessageReaction.js", "setMessageReactionMqtt.js", "changeNickname.js", "setTitle.js", "changeGroupImage.js", "addUserToGroup.js", "removeUserFromGroup.js", "changeAdminStatus.js"];
      const foundFiles = new Set(apiSourceEvidence.map(item => path.basename(item.file)));
      const missing = requiredLegacyApis.filter(name => !foundFiles.has(name));
      if (missing.length) throw new Error("Published ws3-fca@2.0.1 is missing expected APIs: " + missing.join(", "));
      const groupAdd = apiSourceEvidence.find(item => path.basename(item.file) === "addUserToGroup.js")?.source || "";
      const groupRemove = apiSourceEvidence.find(item => path.basename(item.file) === "removeUserFromGroup.js")?.source || "";
      const groupAdmin = apiSourceEvidence.find(item => path.basename(item.file) === "changeAdminStatus.js")?.source || "";
      if (!/addUserToGroup\(userID, threadID, callback\)/.test(groupAdd) ||
          !/removeUserFromGroup\(userID, threadID, callback\)/.test(groupRemove) ||
          !/changeAdminStatus\(threadID, adminIDs, adminStatus, callback\)/.test(groupAdmin)) {
        throw new Error("Published ws3-fca@2.0.1 group-management signatures changed; review the legacy adapter.");
      }
      apiContract = { sendSignature: "callback, replyToMessage, isGroup; Promise when callback omitted", groupMembership: "addUserToGroup(array, threadID); removeUserFromGroup(userID, threadID)", groupAdmin: "changeAdminStatus(threadID, adminIDs, boolean)", requiredApis: requiredLegacyApis };
    } else {
      if (!/return async \(msg, threadID, replyToMessage, isSingleUser = false\) =>/.test(sendSource)) {
        throw new Error("Published ws3-fca@3.5.2 sendMessage signature changed; review the engine adapter.");
      }
      apiContract = { sendSignature: "replyToMessage, isSingleUser; Promise", requiredApis: ["setMessageReaction.js", "setMessageReactionMqtt.js", "nickname.js", "gcname.js", "gcmember.js", "gcrule.js"] };
    }
    const targetedSource = {};
    if (version === "2.0.1") {
      for (const relative of ["index.js", "utils.js", "src/listenMqtt.js", "src/changeAvatar.js", "src/stopListenMqtt.js"]) {
        const target = path.join(packageRoot, relative);
        if (fs.existsSync(target)) targetedSource[relative] = fs.readFileSync(target, "utf8").slice(0, 30000);
      }
    }

    let legacyAgentDiagnostics = null;
    if (version === "2.0.1") {
      try {
        const proxyModule = require(require.resolve("https-proxy-agent", { paths: [packageRoot] }));
        const Agent = proxyModule.HttpsProxyAgent || proxyModule;
        const agent = new Agent("http://user:pass@127.0.0.1:8080");
        legacyAgentDiagnostics = {
          moduleType: typeof proxyModule,
          namedHttpsProxyAgent: typeof proxyModule.HttpsProxyAgent,
          constructorName: agent.constructor && agent.constructor.name,
          callbackType: typeof agent.callback,
          agentMethods: Object.getOwnPropertyNames(Object.getPrototypeOf(agent))
        };
      } catch (error) {
        legacyAgentDiagnostics = { error: error.message };
      }
    }

    report.push({
      version,
      legacyPatchResult,
      dependencies: pkg.dependencies || {},
      packageMain: pkg.main || "index.js",
      entry,
      loginExport: typeof exported === "function" ? "module function" : "named login",
      sourceFiles: sourceFiles.length,
      staticTransportIndicators: matches,
      proxyEvidence: proxyEvidence.slice(0, 60),
      httpEvidence: httpEvidence.slice(0, 50),
      rawRequestEvidence: rawRequestEvidence.slice(0, 50),
      targetedSource,
      legacyAgentDiagnostics,
      apiSourceEvidence,
      apiFiles: sourceFiles.map(file => path.relative(packageRoot, file)).filter(file => file.startsWith("src/")).sort(),
      apiContract
    });
  }

  console.log(JSON.stringify({
    purpose: "Read-only static package reconnaissance. It does not prove runtime proxy containment, usage accounting, or live delivery.",
    report
  }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
