"use strict";

const fs = require("node:fs");
const path = require("node:path");

const PATCH_MARKER = "ECLIPSE_WS3_FCA_201_PROXY_ACCOUNTING_V1";
const LISTENER_STOP_MARKER = "ECLIPSE_WS3_FCA_201_LISTENER_STOP_V2";
const STOP_API_MARKER = "ECLIPSE_WS3_FCA_201_STOP_API_V1";

function injectAfterUseStrict(source, addition, label) {
  const marker = '"use strict";';
  if (!source.includes(marker)) throw new Error("[ws3-fca 2.0.1] " + label + " is missing its strict-mode anchor.");
  return source.replace(marker, marker + "\n\n" + addition);
}

function patchUtilsSource(source) {
  if (source.includes(PATCH_MARKER)) return source;
  const requestCalls = source.match(/\brequest\.(?:get|post)\s*\(/g) || [];
  if (requestCalls.length !== 4) {
    throw new Error("[ws3-fca 2.0.1] Expected exactly 4 shared request calls; found " + requestCalls.length + ".");
  }
  let next = injectAfterUseStrict(
    source,
    'const eclipseProxyUsage = require(require("path").join(process.cwd(), "messengerProxyUsage.js"));\n// ' + PATCH_MARKER,
    "utils.js"
  );
  next = next.replace(/request\.(get|post)\(([^;\n]*?),\s*callback\);/g,
    (_match, method, args) => "eclipseProxyUsage.trackRequest(request." + method + "(" + args + ", callback));");
  const remaining = next.match(/\brequest\.(?:get|post)\s*\(/g) || [];
  if (remaining.length !== 4 || (next.match(/eclipseProxyUsage\.trackRequest\(request\./g) || []).length !== 4) {
    throw new Error("[ws3-fca 2.0.1] Could not wrap every shared request socket for bandwidth accounting.");
  }
  return next;
}

function patchMqttSource(source) {
  let next = source;
  if (!next.includes(PATCH_MARKER)) {
    if (!next.includes('var utils = require("../utils");') ||
        !/var HttpsProxyAgent = require\(['"]https-proxy-agent['"]\);/.test(next)) {
      throw new Error("[ws3-fca 2.0.1] MQTT proxy imports did not match the verified package.");
    }
    next = next.replace(
      'var utils = require("../utils");',
      'var utils = require("../utils");\nconst eclipseProxyUsage = require(require("path").join(process.cwd(), "messengerProxyUsage.js")); // ' + PATCH_MARKER
    );
    const agentAnchor = "var agent = new HttpsProxyAgent(ctx.globalOptions.proxy);";
    if ((next.match(/var agent = new HttpsProxyAgent\(ctx\.globalOptions\.proxy\);/g) || []).length !== 1) {
      throw new Error("[ws3-fca 2.0.1] MQTT proxy agent construction changed; refusing an unverified patch.");
    }
    next = next.replace(agentAnchor, "var agent = eclipseProxyUsage.instrumentAgent(new HttpsProxyAgent(ctx.globalOptions.proxy));");
  }

  if (!next.includes(LISTENER_STOP_MARKER)) {
    const listenEntryAnchor = "function listenMqtt(defaultFuncs, api, ctx, globalCallback) {";
    if (!next.includes(listenEntryAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT listener entry point changed.");
    next = next.replace(listenEntryAnchor, listenEntryAnchor + "\n  if (ctx.__eclipseMqttStopRequested) return;\n  const listenerGeneration = ctx.__eclipseMqttGeneration || 0;");
    const clientAnchor = "  var mqttClient = ctx.mqttClient;";
    if ((next.match(/  var mqttClient = ctx\.mqttClient;/g) || []).length !== 1) {
      throw new Error("[ws3-fca 2.0.1] MQTT client lifecycle anchor changed.");
    }
    next = next.replace(clientAnchor, clientAnchor + "\n  let stopped = false;\n  let readyTimeout = null;");

    const stopAnchor = "  function stopListening() {\n    if (mqttClient) {";
    const stopReplacement = "  function stopListening() {\n    if (typeof ctx.stopListenMqtt === \"function\" && ctx.stopListenMqtt !== stopListening) return ctx.stopListenMqtt();\n    if (stopped) return false;\n    stopped = true;\n    if (readyTimeout) { clearTimeout(readyTimeout); readyTimeout = null; }\n    if (ctx.tmsWait && ctx.tmsWait.__eclipseMqttClient === mqttClient) delete ctx.tmsWait;\n    if (ctx.mqttClient === mqttClient) ctx.mqttClient = null;\n    if (mqttClient) {";
    if (!next.includes(stopAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT stopListening body changed.");
    next = next.replace(stopAnchor, stopReplacement);

    const endCallbackAnchor = "        ctx.mqttClient = null;\n        mqttClient = null;";
    if (!next.includes(endCallbackAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT close callback changed.");
    next = next.replace(endCallbackAnchor, "        if (ctx.mqttClient === mqttClient) ctx.mqttClient = null;\n        mqttClient = null;");

    const errorAnchor = "  mqttClient.on('error', function(err) {";
    if (!next.includes(errorAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT error handler anchor changed.");
    next = next.replace(errorAnchor, "  ctx.stopListenMqtt = stopListening; // " + LISTENER_STOP_MARKER + "\n" + errorAnchor + "\n    if (stopped || ctx.__eclipseMqttStopRequested || listenerGeneration !== (ctx.__eclipseMqttGeneration || 0)) return;");

    const connectAnchor = "  mqttClient.on('connect', () => {";
    if (!next.includes(connectAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT connect handler anchor changed.");
    next = next.replace(connectAnchor, connectAnchor + "\n    if (stopped || ctx.__eclipseMqttStopRequested || listenerGeneration !== (ctx.__eclipseMqttGeneration || 0)) return;");

    const messageAnchor = "  mqttClient.on('message', (topic, message, _packet) => {";
    if (!next.includes(messageAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT message handler anchor changed.");
    next = next.replace(messageAnchor, messageAnchor + "\n    if (stopped || ctx.__eclipseMqttStopRequested || listenerGeneration !== (ctx.__eclipseMqttGeneration || 0)) return;");

    const timeoutPattern = /const rTimeout = setTimeout\(\(\) => \{\s*mqttClient\.end\(\);\s*listenMqtt\(defaultFuncs, api, ctx, globalCallback\);\s*\}, 3000\);\s*ctx\.tmsWait = \(\) => \{\s*clearTimeout\(rTimeout\);/;
    if (!timeoutPattern.test(next)) throw new Error("[ws3-fca 2.0.1] MQTT readiness timeout changed.");
    next = next.replace(timeoutPattern,
      'readyTimeout = setTimeout(() => {\n      readyTimeout = null;\n      if (stopped || ctx.__eclipseMqttStopRequested || listenerGeneration !== (ctx.__eclipseMqttGeneration || 0) || ctx.mqttClient !== mqttClient) return;\n      stopListening();\n      listenMqtt(defaultFuncs, api, ctx, globalCallback);\n    }, 3000);\n    const tmsWait = () => {\n      if (readyTimeout) { clearTimeout(readyTimeout); readyTimeout = null; }'
    );
    const tmsEndAnchor = "      delete ctx.tmsWait;\n    };";
    if (!next.includes(tmsEndAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT ready callback ending changed.");
    next = next.replace(tmsEndAnchor,
      "      delete ctx.tmsWait;\n    };\n    tmsWait.__eclipseMqttClient = mqttClient;\n    ctx.tmsWait = tmsWait;"
    );

    const getSeqFunctionAnchor = "  getSeqID = function getSeqID() {";
    if (!next.includes(getSeqFunctionAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT sequence-ID function changed.");
    next = next.replace(getSeqFunctionAnchor, getSeqFunctionAnchor + "\n    const generation = ctx.__eclipseMqttGeneration || 0;");

    const getSeqAnchor = '        if (utils.getType(resData) != "Array")';
    if ((next.match(/if \(utils\.getType\(resData\) != "Array"\)/g) || []).length !== 1) {
      throw new Error("[ws3-fca 2.0.1] MQTT sequence-ID callback changed.");
    }
    next = next.replace(getSeqAnchor, "        if (ctx.__eclipseMqttStopRequested || generation !== (ctx.__eclipseMqttGeneration || 0)) return;\n" + getSeqAnchor);

    const apiStartAnchor = "  return async (callback) => {";
    if (!next.includes(apiStartAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT listener API wrapper changed.");
    next = next.replace(apiStartAnchor, apiStartAnchor + "\n    ctx.__eclipseMqttGeneration = (ctx.__eclipseMqttGeneration || 0) + 1;\n    ctx.__eclipseMqttStopRequested = false;");

    const endAnchor = "  mqttClient.on('disconnect', () => {});\n}";
    if (!next.includes(endAnchor)) throw new Error("[ws3-fca 2.0.1] MQTT listener end anchor changed.");
    next = next.replace(endAnchor, "  mqttClient.on('disconnect', () => {});\n}");
  }

  return next;
}

function patchStopListenMqttSource(source) {
  if (source.includes(STOP_API_MARKER)) return source;
  if (!source.includes("module.exports = function") || !source.includes("return function stopListenMqtt()")) {
    throw new Error("[ws3-fca 2.0.1] stopListenMqtt API source changed.");
  }
  return [
    '"use strict";',
    "",
    "// " + STOP_API_MARKER,
    "module.exports = function (defaultFuncs, api, ctx) {",
    "  return function stopListenMqtt() {",
    "    ctx.__eclipseMqttStopRequested = true;",
    "    ctx.__eclipseMqttGeneration = (ctx.__eclipseMqttGeneration || 0) + 1;",
    "    if (typeof ctx.stopListenMqtt === \"function\") return ctx.stopListenMqtt();",
    "    const client = ctx.mqttClient;",
    "    if (!client) return true;",
    "    ctx.mqttClient = null;",
    "    client.unsubscribe(\"/webrtc\");",
    "    client.unsubscribe(\"/rtc_multi\");",
    "    client.unsubscribe(\"/onevc\");",
    "    client.publish(\"/browser_close\", \"{}\");",
    "    client.end(false, () => {});",
    "    return true;",
    "  };",
    "};",
    ""
  ].join("\n");
}

function patchChangeAvatarSource(source) {
  if (source.includes(PATCH_MARKER)) return source;
  if (!source.includes('var utils = require("../utils");')) {
    throw new Error("[ws3-fca 2.0.1] changeAvatar.js import anchor was not found.");
  }
  let next = source.replace(
    'var utils = require("../utils");',
    'var utils = require("../utils");\nconst eclipseProxyUsage = require(require("path").join(process.cwd(), "messengerProxyUsage.js"));\nconst HttpsProxyAgent = require("https-proxy-agent"); // ' + PATCH_MARKER
  );
  const anchor = 'Fetch.get(link, { responseType: "stream" })';
  if ((next.match(/Fetch\.get\(link, \{ responseType: "stream" \}\)/g) || []).length !== 1) {
    throw new Error("[ws3-fca 2.0.1] Direct image download changed; refusing an unverified proxy patch.");
  }
  next = next.replace(
    anchor,
    '(() => { const target = new URL(link); if (target.protocol !== "https:") throw new Error("Legacy image downloads require HTTPS through the configured Messenger proxy."); if (!ctx.globalOptions || typeof ctx.globalOptions.proxy !== "string" || !ctx.globalOptions.proxy) throw new Error("Legacy image downloads require the configured Messenger proxy."); const imageAgent = eclipseProxyUsage.instrumentAgent(new HttpsProxyAgent(ctx.globalOptions.proxy)); return Fetch.get(target.toString(), { responseType: "stream", httpsAgent: imageAgent, proxy: false }); })()'
  );
  return next;
}

function patchLegacyPackage(packageRoot, options = {}) {
  const resolvedRoot = path.resolve(packageRoot);
  const appRoot = path.resolve(options.appRoot || process.cwd());
  const packageJsonPath = path.join(resolvedRoot, "package.json");
  if (!fs.existsSync(path.join(appRoot, "messengerProxyUsage.js"))) {
    throw new Error("[ws3-fca 2.0.1] Shared Messenger bandwidth meter is missing from the application root.");
  }
  if (!fs.existsSync(packageJsonPath)) throw new Error("[ws3-fca 2.0.1] Package manifest was not found.");
  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  if (pkg.version !== "2.0.1") {
    throw new Error("[ws3-fca 2.0.1] Expected package version 2.0.1; received " + String(pkg.version || "unknown") + ".");
  }

  const files = [
    { path: path.join(resolvedRoot, "utils.js"), patch: patchUtilsSource },
    { path: path.join(resolvedRoot, "src", "listenMqtt.js"), patch: patchMqttSource },
    { path: path.join(resolvedRoot, "src", "stopListenMqtt.js"), patch: patchStopListenMqttSource },
    { path: path.join(resolvedRoot, "src", "changeAvatar.js"), patch: patchChangeAvatarSource },
  ];
  const updates = files.map(file => {
    if (!fs.existsSync(file.path)) throw new Error("[ws3-fca 2.0.1] Required transport file missing: " + path.relative(resolvedRoot, file.path));
    const before = fs.readFileSync(file.path, "utf8");
    return { ...file, before, after: file.patch(before) };
  });

  // Verify that the only raw Axios GET in this published package is the now
  // proxy-routed changeAvatar image fetch. Any new direct transport is a hard failure.
  const sourceFiles = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules") walk(target);
      else if (entry.isFile() && /\.(?:js|cjs|mjs)$/.test(entry.name)) sourceFiles.push(target);
    }
  };
  walk(resolvedRoot);
  const directAxios = [];
  for (const file of sourceFiles) {
    const source = updates.find(item => item.path === file)?.after || fs.readFileSync(file, "utf8");
    const hits = source.match(/\b(?:axios|Fetch)\s*\.\s*(?:get|post|put|patch|request)\s*\(/g) || [];
    if (file.endsWith(path.join("src", "changeAvatar.js"))) {
      const routedImageFetch = /Fetch\.get\(target\.toString\(\), \{ responseType: "stream", httpsAgent: imageAgent, proxy: false \}\)/.test(source);
      if (hits.length !== 1 || !routedImageFetch) {
        directAxios.push(path.relative(resolvedRoot, file) + " (unverified image transport)");
      }
    } else if (hits.length) {
      directAxios.push(path.relative(resolvedRoot, file));
    }
  }
  if (directAxios.length) throw new Error("[ws3-fca 2.0.1] Uncontained direct Axios transport found: " + directAxios.join(", "));

  for (const update of updates) {
    if (update.after !== update.before) fs.writeFileSync(update.path, update.after, "utf8");
  }
  return { version: pkg.version, patchedFiles: updates.filter(item => item.after !== item.before).map(item => path.relative(resolvedRoot, item.path)), alreadyPatched: updates.every(item => item.after === item.before), appRoot };
}

module.exports = {
  PATCH_MARKER,
  patchUtilsSource,
  patchMqttSource,
  patchStopListenMqttSource,
  patchChangeAvatarSource,
  patchLegacyPackage,
};
