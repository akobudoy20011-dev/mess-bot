"use strict";

// ws3-fca@2.0.1 can throw while trying to construct utils.CustomError,
// masking the original Messenger request error. Replace only that broken
// error constructor call in the installed dependency. This is repeatable and
// safe to run on every install; it does not change successful API behavior.
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "node_modules", "ws3-fca", "src");
const target = /new\\s+utils\\.CustomError\\s*\\(/g;

function patchDirectory(directory) {
  if (!fs.existsSync(directory)) {
    console.warn("[postinstall] ws3-fca source not found; skipping compatibility patch.");
    return 0;
  }
  let changed = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) changed += patchDirectory(file);
    else if (entry.isFile() && entry.name.endsWith(".js")) {
      const source = fs.readFileSync(file, "utf8");
      const updated = source.replace(target, "new Error(");
      if (updated !== source) {
        fs.writeFileSync(file, updated, "utf8");
        changed++;
        console.log("[postinstall] Patched ws3-fca error constructor in " + path.relative(root, file));
      }
    }
  }
  return changed;
}

const changed = patchDirectory(root);
if (!changed) {
  console.warn("[postinstall] No utils.CustomError constructor calls found; verify ws3-fca source if the error persists.");
}
