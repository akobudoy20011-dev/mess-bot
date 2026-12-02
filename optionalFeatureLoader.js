"use strict";

/**
 * Load a noncritical feature without allowing its module-load failure to abort
 * the main bot runtime. The caller supplies safe no-op exports so command
 * routing can continue when the feature is unavailable.
 */
function loadOptionalFeature(name, loader, fallback, logger = console) {
  if (typeof loader !== "function") {
    throw new TypeError("Optional feature loader must be a function");
  }

  try {
    const feature = loader();
    return feature && typeof feature === "object"
      ? { ...fallback, ...feature }
      : { ...fallback };
  } catch (error) {
    const rawCode = typeof error?.code === "string" ? error.code : "";
    const reason = /^[A-Z0-9_]{1,64}$/i.test(rawCode)
      ? rawCode
      : (typeof error?.name === "string" ? error.name : "LOAD_FAILED");
    const log = typeof logger?.warn === "function"
      ? logger.warn.bind(logger)
      : (typeof logger?.error === "function" ? logger.error.bind(logger) : null);

    log?.(`[OPTIONAL] ${name} feature unavailable (${reason}); continuing without it.`);
    return { ...fallback };
  }
}

module.exports = { loadOptionalFeature };
