    if (
      typeof value !== "object" ||
      visited.has(value)
    ) {
      return;
    }

    visited.add(value);

    // ws3-fca may wrap one or more MQTT errors in arrays. Traverse the
    // entries before inspecting named Error properties so nested codes and
    // messages are not silently lost.
    if (Array.isArray(value)) {
      for (const item of value) {
        visit(item, depth + 1);
      }
      return;
    }

    for (
      const key of [
        "name",
        "message",
        "errorDescription",
        "error_description",
        "description",
        "reason",
        "error",
        "code",
        "type",
      ]
    ) {
      if (key in value) {
        visit(value[key], depth + 1);
      }
    }
  }

  visit(error);

  const message = (
    parts.length > 0
      ? parts.join(" | ")
      : "Facebook login failed."
  )
    .replace(
      /(["']?(?:password|passwd|pass|cookie|appstate|access[_-]?token|refresh[_-]?token|session(?:[_-]?id|[_-]?token)?|authorization)["']?\s*[:=]\s*)[^,;\s}]+/gi,
      "$1[redacted]"
    )
    .replace(
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
      "[redacted email]"
    )
    .slice(0, 500);

  return message || "Facebook login failed.";
}

function isWs3FcaBuildApiParserFailure(error) {
  if (String(error?.code || "") === "ECLIPSE_WS3_FCA_MISSING_DTSG") return true;
  const message = String(error?.message || error || "");
  const stack = String(error?.stack || "");
  return (
    /undefined is not iterable|not iterable/i.test(message) &&
    /ws3-fca[\\/].*buildAPI\.js|buildAPI\.js/i.test(stack)
  );
}

function getSafeLoginParserDiagnostics(error) {
  const source = error?.eclipseDiagnostics;
  if (!source || source.kind !== "missing_fb_dtsg") return null;
  const safeKeys = value => Array.isArray(value)
    ? value
        .filter(key => typeof key === "string" && /^[A-Za-z0-9_$.-]{1,60}$/.test(key))
        .slice(0, 20)
    : [];
  const responseKinds = new Set(["two_factor", "checkpoint", "login", "authenticated_home", "unclassified"]);
  return {
    kind: "missing_fb_dtsg",
    htmlLength: Number.isFinite(source.htmlLength) ? source.htmlLength : null,
    netDataCount: Number.isFinite(source.netDataCount) ? source.netDataCount : null,
    dtsgConfigFound: source.dtsgConfigFound === true,
    checkpointMarker: source.checkpointMarker === true,
    twoFactorMarker: source.twoFactorMarker === true,
    loginMarker: source.loginMarker === true,
    accountDisabledMarker: source.accountDisabledMarker === true,
    responseKind: responseKinds.has(source.responseKind) ? source.responseKind : "unclassified",
    twoFactorFormMarker: source.twoFactorFormMarker === true,
    checkpointPathMarker: source.checkpointPathMarker === true,
    checkpointHeadingMarker: source.checkpointHeadingMarker === true,
    passwordFieldMarker: source.passwordFieldMarker === true,
    loginIdentifierFieldMarker: source.loginIdentifierFieldMarker === true,
    authenticatedHomeMarker: source.authenticatedHomeMarker === true,
    fbDtsgLiteralPresent: source.fbDtsgLiteralPresent === true,
    dtsgValueType: ["undefined", "string", "object", "number", "boolean"].includes(source.dtsgValueType)
      ? source.dtsgValueType
      : "unknown",
    dtsgDataKeys: safeKeys(source.dtsgDataKeys),
    netDataKeys: safeKeys(source.netDataKeys),
  };
}
function getSafeLoginFailureTrace(error) {
  const stack = String(error?.stack || error?.message || "Unknown login failure");
  return stack
    .split("\n")