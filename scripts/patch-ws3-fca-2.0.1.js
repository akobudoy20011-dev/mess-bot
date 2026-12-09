"use strict";

const path = require("node:path");
const { patchLegacyPackage } = require("../ws3FcaLegacyTransport");

const packageRoot = process.argv[2] || path.join(process.cwd(), "node_modules", "ws3-fca-legacy");
const result = patchLegacyPackage(packageRoot, { appRoot: process.cwd() });
console.log("[postinstall] ws3-fca@2.0.1 proxy transport accounting:", JSON.stringify(result));
