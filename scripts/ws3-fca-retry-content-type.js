"use strict";

const PATCH_MARKER = "ECLIPSE_WS3_FCA_RETRY_CONTENT_TYPE_GUARD_V1";
const ORIGINAL_RETRY_CHECK = 'if (data.request.headers["content-type"].split(";")[0] === "multipart/form-data") {';

function isMultipartRetryRequest(data) {
  const request = data && data.request;
  const headers = request && request.headers;
  let contentType = null;

  if (headers && typeof headers.get === "function") {
    contentType = headers.get("content-type");
  }
  if (!contentType && headers && typeof headers === "object") {
    contentType = headers["content-type"] || headers["Content-Type"] || headers["CONTENT-TYPE"];
    if (!contentType) {
      const key = Object.keys(headers).find(name => name.toLowerCase() === "content-type");
      if (key) contentType = headers[key];
    }
  }

  if (contentType != null && String(contentType).trim()) {
    return String(contentType).split(";")[0].trim().toLowerCase() === "multipart/form-data";
  }

  // Axios error/config objects can omit normalized headers. The request body
  // shape is the reliable fallback: multipart requests carry formData.
  return Boolean(request && request.formData != null);
}

function patchClientsSource(source) {
  if (typeof source !== "string") {
    throw new TypeError("ws3-fca clients source must be a string.");
  }
  if (source.includes(PATCH_MARKER)) return source;

  const matches = source.split(ORIGINAL_RETRY_CHECK).length - 1;
  if (matches !== 1) {
    throw new Error("ws3-fca clients.js retry content-type seam did not match exactly once; refusing to patch.");
  }

  const guardFunction = isMultipartRetryRequest.toString();
  const replacement = "if (eclipseIsMultipartRetryRequest(data)) {";
  const strictDirective = /^("use strict";\\s*)/;
  if (!strictDirective.test(source)) {
    throw new Error("ws3-fca clients.js strict-mode header did not match; refusing to patch.");
  }
  const withGuard = source.replace(strictDirective, (_match, directive) =>
    directive + "\\n// " + PATCH_MARKER + "\\n" +
    guardFunction.replace("isMultipartRetryRequest", "eclipseIsMultipartRetryRequest") +
    "\\n\\n"
  );
  return withGuard.replace(ORIGINAL_RETRY_CHECK, replacement);
}

module.exports = { PATCH_MARKER, isMultipartRetryRequest, patchClientsSource };
