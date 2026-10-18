"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const indexSource = fs.readFileSync(
  path.join(__dirname, "..", "index.js"),
  "utf8"
);
const dbSource = fs.readFileSync(
  path.join(__dirname, "..", "db.js"),
  "utf8"
);

// Startup must restore the durable checkpoint before the first login, while
// preserving FB_COOKIES as a fallback when that checkpoint is rejected.
assert(indexSource.includes("async function initializeMessengerSession()"));
assert(indexSource.includes("await loadPersistedFacebookSessionState();"));
assert(indexSource.includes('let deploymentAppState = null;'));
assert(indexSource.includes('let appStateSource = "none";'));
assert(indexSource.includes("durableSessionRejected"));
assert(indexSource.includes("falling back to FB_COOKIES"));

// Transient listener errors remain under ws3-fca recovery, but a definitive
// authentication rejection must mark the listener disconnected and pause retries.
const listenerErrorBlockStart = indexSource.indexOf("if (listenError) {");
assert(listenerErrorBlockStart >= 0);
const listenerErrorBlock = indexSource.slice(
  listenerErrorBlockStart,
  listenerErrorBlockStart + 2200
);
assert(listenerErrorBlock.includes("isDefinitiveFacebookAuthenticationRejection"));
assert(listenerErrorBlock.includes("watchdogSetMessengerConnected(false)"));
assert(listenerErrorBlock.includes("ws3-fca owns listener/session recovery"));
assert(listenerErrorBlock.includes("waiting for explicit dashboard recovery"));

// Dashboard reconnect/start must not race ws3-fca just because the watchdog
// temporarily observed a listener error.
assert(!indexSource.includes(
  "!activeMessengerApi ||\n      !watchdogMessengerConnected"
));

// A transient database initialization failure must not terminate a valid
// Messenger session.
assert(indexSource.includes(
  "keeping the Facebook session alive"
));
assert(!indexSource.includes(
  'console.error(\n          "Database connection failed:",\n          error\n        );\n\n        process.exit(1);'
));

// Failed DB initialization must discard the half-created pool so a later
// connect() can retry cleanly.
assert(dbSource.includes("let initializingPool = null;"));
assert(dbSource.includes("if (pool === initializingPool)"));
assert(dbSource.includes("pool = null;"));

console.log("Messenger session stability source checks passed");

// Replacement-session invocation failures must be one-shot: discard the
// pending session and return before the ordinary exponential retry branch.
const invocationFailureStart = indexSource.indexOf("const handleLoginInvocationFailure = (error) =>");
const invocationFailureEnd = indexSource.indexOf("try {\n    const loginResult = login(", invocationFailureStart);
assert(invocationFailureStart >= 0 && invocationFailureEnd > invocationFailureStart);
const invocationFailureBlock = indexSource.slice(invocationFailureStart, invocationFailureEnd);
const replacementGuard = invocationFailureBlock.indexOf("if (isReplacementSession) {");
const ordinaryRetryGuard = invocationFailureBlock.indexOf("if (isDefinitiveFacebookAuthenticationRejection(dashboardLoginError)) {");
const ordinaryRetrySchedule = invocationFailureBlock.indexOf("loginRetryTimer = setTimeout");
assert(replacementGuard >= 0, "replacement invocation failure must have its own cleanup branch");
assert(ordinaryRetryGuard > replacementGuard, "replacement failure must be handled before ordinary auth recovery");
assert(invocationFailureBlock.includes("pendingFacebookAppState = null;"));
assert(invocationFailureBlock.includes("Replacement session validation failed ambiguously; discarded without retry."));
assert(ordinaryRetrySchedule > replacementGuard, "replacement branch must exit before exponential retry scheduling");

// Ambiguous library messages must not be treated as definitive proof of rejection.
const classifierStart = indexSource.indexOf("function isDefinitiveFacebookAuthenticationRejection(error)");
const classifierEnd = indexSource.indexOf("\n}\n", classifierStart);
const classifierBlock = indexSource.slice(classifierStart, classifierEnd);
assert(!/error retrieving user/i.test(classifierBlock));
assert(!/facebook blocked the login/i.test(classifierBlock));
assert(classifierBlock.includes("account restricted"));
assert(classifierBlock.includes("checkpoint required"));
assert(indexSource.includes("function isAmbiguousFacebookLoginFailure(error)"));
assert(indexSource.includes("return /error retrieving user.?id|facebook blocked the login/i.test(message);"));
assert(indexSource.includes("paused automatic fallback without classifying the session as rejected."));
assert(indexSource.indexOf("if (isAmbiguousFacebookLoginFailure(dashboardLoginError))") < indexSource.indexOf("const fellBackToCookies ="));

// Authentication diagnostics must distinguish a missing session from a transient
// listener/database problem and must never invoke ws3-fca with empty input.
const indexForAuth = indexSource;
assert(indexForAuth.includes("async function getMessengerAuthDiagnostics()"));
assert(indexForAuth.includes('durable_checkpoint: durableState'));
assert(indexForAuth.includes('fb_cookies_configured: Boolean(deploymentAppState)'));
assert(indexForAuth.includes("No usable Facebook session is available"));
assert(indexForAuth.includes('action: "session_required"'));
assert(indexForAuth.includes('diagnostics.durable_checkpoint !== "available"'));
assert(indexForAuth.includes("No durable Messenger session or FB_COOKIES is available"));
assert(!indexForAuth.includes("dashboardFacebookCredentials"));
assert(!indexForAuth.includes("preferDashboardCredentials"));
assert(!indexForAuth.includes('/api/dashboard/connect-credentials'));

console.log("Authentication diagnostics and recovery source checks passed");
