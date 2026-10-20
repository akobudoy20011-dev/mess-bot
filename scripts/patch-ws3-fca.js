"use strict";

const fs = require("node:fs");
const path = require("node:path");

const packageRoot = path.resolve(__dirname, "..", "node_modules", "ws3-fca");
if (!fs.existsSync(packageRoot)) {
  throw new Error("[ws3-fca-compat] ws3-fca is not installed; refusing to continue.");
}

function walk(directory) {
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(fullPath);
  }
  return files;
}

const targets = walk(packageRoot).filter(file => {
  const source = fs.readFileSync(file, "utf8");
  return source.includes("utils.CustomError");
});

if (!targets.length) {
  throw new Error("[ws3-fca-compat] Could not find the reported utils.CustomError reference in ws3-fca; inspect the installed package before deploying.");
}

let patched = 0;
for (const file of targets) {
  const source = fs.readFileSync(file, "utf8");
  if (source.includes("__MESS_BOT_CUSTOM_ERROR_COMPAT__")) continue;

  const requireUtils = /^[ \t]*(?:const|let|var)[ \t]+utils[ \t]*=[ \t]*require\([^\r\n]*utils[^\r\n]*\);?[ \t]*$/m;
  const match = source.match(requireUtils);
  if (!match) {
    throw new Error("[ws3-fca-compat] Found utils.CustomError but could not identify its utils import in " + path.relative(packageRoot, file));
  }

  const shim = `
/* __MESS_BOT_CUSTOM_ERROR_COMPAT__: preserve structured FCA errors when this package omits the export. */
if (typeof utils.CustomError !== "function") {
  utils.CustomError = class CustomError extends Error {
    constructor(value) {
      const details = typeof value === "string"
        ? { message: value }
        : (value && typeof value === "object" ? value : { message: String(value ?? "") });
      super(details.message || "");
      this.name = "CustomError";
      Object.assign(this, details);
    }
  };
}
`;
  const updated = source.replace(requireUtils, line => line + shim);
  if (updated === source) {
    throw new Error("[ws3-fca-compat] Failed to patch " + path.relative(packageRoot, file));
  }
  fs.writeFileSync(file, updated, "utf8");
  patched++;
}

console.log("[ws3-fca-compat] Installed CustomError compatibility shim in " + patched + " ws3-fca file(s).");
