"use strict";

const Busboy = require("@fastify/busboy");
const crypto = require("node:crypto");
const zlib = require("node:zlib");

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_REGIONS = 20;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg"]);

function parseImageDimensions(buffer, mime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) throw new Error("The uploaded image is invalid.");
  if (mime === "image/png" && buffer.length >= 24 && buffer[0] === 0x89 && buffer.toString("ascii", 1, 4) === "PNG") {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (mime === "image/webp" && buffer.toString("ascii", 8, 12) === "WEBP") {
    const kind = buffer.toString("ascii", 12, 16);
    if (kind === "VP8X" && buffer.length >= 30) {
      return {
        width: 1 + buffer.readUIntLE(24, 3),
        height: 1 + buffer.readUIntLE(27, 3),
      };
    }
    if (kind === "VP8 " && buffer.length >= 30) {
      return {
        width: buffer.readUInt16LE(26) & 0x3fff,
        height: buffer.readUInt16LE(28) & 0x3fff,
      };
    }
    if (kind === "VP8L" && buffer.length >= 25) {
      const bits = buffer.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  if (mime === "image/jpeg" && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset += 1; continue; }
      const marker = buffer[offset + 1];
      offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) break;
      const length = buffer.readUInt16BE(offset);
      if (length < 2 || offset + length > buffer.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        return { height: buffer.readUInt16BE(offset + 3), width: buffer.readUInt16BE(offset + 5) };
      }
      offset += length;
    }
  }
  throw new Error("Could not read the image dimensions. Re-export it as PNG or JPG.");
}

function escapeXml(value) {
  return String(value).replace(/[<>&"']/g, char => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;",
  })[char]);
}

function parseRegions(raw, width, height) {
  let regions;
  try { regions = JSON.parse(String(raw || "[]")); } catch { throw new Error("Replacement regions are invalid JSON."); }
  if (!Array.isArray(regions) || !regions.length || regions.length > MAX_REGIONS) {
    throw new Error("Select between 1 and " + MAX_REGIONS + " name regions.");
  }
  return regions.map((region, index) => {
    const box = region?.box || {};
    const x = Number(box.x), y = Number(box.y), w = Number(box.width), h = Number(box.height);
    const text = String(region?.replacement || "").trim();
    if (!text || text.length > 40) throw new Error("Each replacement name must contain 1 to 40 characters.");
    if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.001 || y + h > 1.001) {
      throw new Error("A selected name region has invalid image coordinates.");
    }
    return {
      id: String(region.id || index).slice(0, 64),
      oldText: String(region.text || "").slice(0, 80),
      replacement: text,
      box: { x, y, width: w, height: h },
    };
  });
}

function normalizeOcrLines(payload, width, height) {
  const lines = payload?.ParsedResults?.[0]?.TextOverlay?.Lines;
  if (!Array.isArray(lines)) return [];
  return lines.slice(0, MAX_REGIONS).map((line, index) => {
    const words = Array.isArray(line.Words) ? line.Words : [];
    if (!words.length) return null;
    const left = Math.max(0, Math.min(...words.map(word => Number(word.Left) || 0)));
    const top = Math.max(0, Math.min(...words.map(word => Number(word.Top) || 0)));
    const right = Math.min(width, Math.max(...words.map(word => (Number(word.Left) || 0) + (Number(word.Width) || 0))));
    const bottom = Math.min(height, Math.max(...words.map(word => (Number(word.Top) || 0) + (Number(word.Height) || 0))));
    const text = String(line.LineText || words.map(word => word.WordText || "").join(" ")).trim();
    if (!text || right <= left || bottom <= top) return null;
    const confidences = words.map(word => Number(word.Confidence)).filter(Number.isFinite);
    const confidence = confidences.length ? confidences.reduce((sum, value) => sum + value, 0) / confidences.length / 100 : 0.5;
    return {
      id: "ocr-" + index + "-" + crypto.createHash("sha1").update(text + ":" + left + ":" + top).digest("hex").slice(0, 8),
      text,
      confidence: Math.max(0, Math.min(1, confidence)),
      box: { x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height },
    };
  }).filter(Boolean);
}

const PNG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let value = n;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[n] = value >>> 0;
  }
  return table;
})();

function pngCrc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = PNG_CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crcInput = Buffer.concat([name, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(pngCrc32(crcInput));
  return Buffer.concat([length, name, data, crc]);
}

function makeMaskDataUri(width, height, regions) {
  const scanlineBytes = width + 1;
  const pixels = Buffer.alloc(scanlineBytes * height);
  for (let y = 0; y < height; y += 1) pixels[y * scanlineBytes] = 0;
  for (const { box } of regions) {
    const padX = Math.max(3, box.width * width * 0.12);
    const padY = Math.max(3, box.height * height * 0.28);
    const left = Math.max(0, Math.floor(box.x * width - padX));
    const top = Math.max(0, Math.floor(box.y * height - padY));
    const right = Math.min(width, Math.ceil((box.x + box.width) * width + padX));
    const bottom = Math.min(height, Math.ceil((box.y + box.height) * height + padY));
    for (let y = top; y < bottom; y += 1) pixels.fill(255, y * scanlineBytes + 1 + left, y * scanlineBytes + 1 + right);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8-bit grayscale
  header[9] = 0; // grayscale color type
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(pixels, { level: 1 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return "data:image/png;base64," + png.toString("base64");
}

function makePreviewSvg(imageBuffer, imageMime, width, height, regions) {
  const imageUri = "data:" + imageMime + ";base64," + imageBuffer.toString("base64");
  const labels = regions.map(({ replacement, box }) => {
    const x = box.x * width;
    const y = box.y * height;
    const w = box.width * width;
    const h = box.height * height;
    const fontSize = Math.max(10, Math.min(h * 0.88, w / Math.max(1, replacement.length * 0.58)));
    const centerX = x + w / 2;
    const centerY = y + h / 2;
    return '<text x="' + centerX.toFixed(2) + '" y="' + centerY.toFixed(2) + '" dominant-baseline="central" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="' + fontSize.toFixed(2) + '" font-weight="700" fill="#ffffff" stroke="#111111" stroke-width="' + Math.max(1, fontSize * 0.055).toFixed(2) + '" paint-order="stroke" textLength="' + Math.max(1, w * 0.94).toFixed(2) + '" lengthAdjust="spacingAndGlyphs">' + escapeXml(replacement) + '</text>';
  }).join("");
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '"><image x="0" y="0" width="' + width + '" height="' + height + '" href="' + imageUri + '" xlink:href="' + imageUri + '"/>' + labels + '</svg>';
}

function parseMultipart(req) {
  return new Promise((resolve, reject) => {
    let busboy;
    try { busboy = new Busboy({ headers: req.headers, limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 4, parts: 5 } }); }
    catch { return reject(new Error("Send the image as multipart form data using the image field.")); }
    let file = null;
    const fields = Object.create(null);
    let failed = false;
    const fail = message => {
      if (failed) return;
      failed = true;
      reject(new Error(message));
    };
    busboy.on("file", (field, stream, filename, _encoding, mime) => {
      if (field !== "image" || file) {
        stream.resume();
        return fail("Upload exactly one image using the image field.");
      }
      if (!ALLOWED_MIME.has(mime)) {
        stream.resume();
        return fail("Only PNG, JPG, and WebP images are supported.");
      }
      const chunks = [];
      let size = 0;
      stream.on("data", chunk => {
        size += chunk.length;
        if (size > MAX_IMAGE_BYTES) return fail("Image exceeds the 12 MB upload limit.");
        chunks.push(chunk);
      });
      stream.on("limit", () => fail("Image exceeds the 12 MB upload limit."));
      stream.on("end", () => {
        if (!failed) file = { buffer: Buffer.concat(chunks), mime, filename: String(filename || "upload").slice(0, 120) };
      });
    });
    busboy.on("field", (name, value) => {
      if (["regions"].includes(name)) fields[name] = value;
    });
    busboy.on("filesLimit", () => fail("Only one image can be uploaded."));
    busboy.on("fieldsLimit", () => fail("Too many form fields."));
    busboy.on("error", () => fail("Could not read the uploaded image."));
    busboy.on("finish", () => {
      if (failed) return;
      if (!file?.buffer?.length) return fail("An image is required.");
      resolve({ file, fields });
    });
    req.pipe(busboy);
  });
}

async function callOcrSpace(file, width, height) {
  const key = String(process.env.ECLIPSE_OCR_SPACE_API_KEY || "").trim();
  if (!key) {
    const error = new Error("OCR is not configured yet. Add ECLIPSE_OCR_SPACE_API_KEY to the main bot service.");
    error.statusCode = 503;
    throw error;
  }
  const form = new FormData();
  form.append("file", new Blob([file.buffer], { type: file.mime }), file.filename || "banner");
  form.append("language", "eng");
  form.append("isOverlayRequired", "true");
  form.append("scale", "true");
  form.append("OCREngine", "2");
  const response = await fetch("https://api.ocr.space/parse/image", {
    method: "POST",
    headers: { apikey: key },
    body: form,
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error("OCR provider returned HTTP " + response.status + ".");
  const payload = await response.json();
  if (payload?.IsErroredOnProcessing) throw new Error("OCR could not read this image. Try a sharper or higher-resolution source.");
  const regions = normalizeOcrLines(payload, width, height);
  return regions;
}

async function replicateFill(file, width, height, regions) {
  const token = String(process.env.REPLICATE_API_TOKEN || "").trim();
  if (!token) {
    const error = new Error("Image cleanup is not configured yet. Add REPLICATE_API_TOKEN to the main bot service.");
    error.statusCode = 503;
    throw error;
  }
  const model = String(process.env.ECLIPSE_INPAINT_MODEL || "black-forest-labs/flux-fill-pro").trim();
  if (!/^[a-z0-9-]+\/[a-z0-9-]+$/i.test(model)) throw new Error("ECLIPSE_INPAINT_MODEL must be an owner/model slug.");
  const imageData = "data:" + file.mime + ";base64," + file.buffer.toString("base64");
  const maskData = makeMaskDataUri(width, height, regions);
  const response = await fetch("https://api.replicate.com/v1/models/" + model + "/predictions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Prefer: "wait=60",
    },
    body: JSON.stringify({
      input: {
        image: imageData,
        mask: maskData,
        prompt: "Remove all lettering and text only inside the white masked areas. Reconstruct the original background seamlessly using the surrounding pixels. Preserve all unmasked artwork, characters, lighting, textures, colors, and composition exactly. Do not add any text, logos, symbols, or new objects.",
        output_format: "png",
      },
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const prediction = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(prediction?.detail || "Image cleanup provider returned HTTP " + response.status + ".");
  let current = prediction;
  for (let attempt = 0; current.status === "starting" || current.status === "processing"; attempt += 1) {
    if (attempt >= 12) throw new Error("Image cleanup is still processing. Please retry the preview in a moment.");
    await new Promise(resolve => setTimeout(resolve, 5000));
    const poll = await fetch(current.urls?.get, {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(20_000),
    });
    current = await poll.json().catch(() => ({}));
    if (!poll.ok) throw new Error("Could not retrieve the image cleanup result.");
  }
  if (current.status !== "succeeded") throw new Error(current.error || "Image cleanup did not complete successfully.");
  const output = Array.isArray(current.output) ? current.output[0] : current.output;
  if (typeof output !== "string" || !/^https:\/\//i.test(output)) throw new Error("Image cleanup returned an invalid result.");
  const imageResponse = await fetch(output, { signal: AbortSignal.timeout(30_000) });
  if (!imageResponse.ok) throw new Error("Could not download the cleaned image preview.");
  const contentType = String(imageResponse.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!contentType.startsWith("image/")) throw new Error("Image cleanup returned a non-image result.");
  const cleaned = Buffer.from(await imageResponse.arrayBuffer());
  if (!cleaned.length || cleaned.length > 24 * 1024 * 1024) throw new Error("The cleaned preview is empty or too large.");
  return { buffer: cleaned, mime: contentType };
}

function createCreativeNameReplacementRoutes({ app, requireDashboardAccess } = {}) {
  if (!app || typeof app.post !== "function" || typeof requireDashboardAccess !== "function") {
    throw new TypeError("Express app and dashboard authentication middleware are required.");
  }
  const requests = new Map();
  function ownerOnly(req, res, next) {
    if (req.dashboardAccount?.role !== "owner") return res.status(403).json({ ok: false, error: "Owner access is required for Creative Studio image processing." });
    return next();
  }
  function limit(req, res, next) {
    const id = String(req.dashboardAccount?.id || req.ip || "owner");
    const now = Date.now();
    const previous = requests.get(id) || [];
    const recent = previous.filter(time => now - time < 60_000);
    if (recent.length >= 5) return res.status(429).json({ ok: false, error: "Image processing limit reached. Wait one minute before trying again." });
    recent.push(now);
    requests.set(id, recent);
    return next();
  }
  async function readImage(req, res, next) {
    try {
      const parsed = await parseMultipart(req);
      req.creativeUpload = parsed.file;
      req.creativeFields = parsed.fields;
      return next();
    } catch (error) {
      return res.status(error.statusCode || 400).json({ ok: false, error: error.message || "Image upload failed." });
    }
  }
  app.post("/api/creative/name-replacement/analyze", requireDashboardAccess, ownerOnly, limit, readImage, async (req, res) => {
    try {
      const { file } = req.creativeUpload;
      const dimensions = parseImageDimensions(file.buffer, file.mime);
      if (dimensions.width > 8000 || dimensions.height > 8000 || dimensions.width * dimensions.height > 40_000_000) {
        return res.status(413).json({ ok: false, error: "Image dimensions exceed the 40-megapixel processing limit." });
      }
      const regions = await callOcrSpace(file, dimensions.width, dimensions.height);
      res.setHeader("Cache-Control", "no-store");
      return res.json({ imageWidth: dimensions.width, imageHeight: dimensions.height, regions });
    } catch (error) {
      console.warn("[CREATIVE] OCR analysis failed:", error?.message || error);
      return res.status(error.statusCode || 502).json({ ok: false, error: error.message || "Could not analyze the banner." });
    }
  });
  app.post("/api/creative/name-replacement/render", requireDashboardAccess, ownerOnly, limit, readImage, async (req, res) => {
    try {
      const { file } = req.creativeUpload;
      const dimensions = parseImageDimensions(file.buffer, file.mime);
      if (dimensions.width > 8000 || dimensions.height > 8000 || dimensions.width * dimensions.height > 40_000_000) {
        return res.status(413).json({ ok: false, error: "Image dimensions exceed the 40-megapixel processing limit." });
      }
      const regions = parseRegions(req.creativeFields.regions, dimensions.width, dimensions.height);
      const cleaned = await replicateFill(file, dimensions.width, dimensions.height, regions);
      const svg = makePreviewSvg(cleaned.buffer, cleaned.mime, dimensions.width, dimensions.height, regions);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'");
      res.type("image/svg+xml");
      return res.status(200).send(svg);
    } catch (error) {
      console.warn("[CREATIVE] Name replacement failed:", error?.message || error);
      return res.status(error.statusCode || 502).json({ ok: false, error: error.message || "Could not generate the replacement preview." });
    }
  });
  return { parseImageDimensions, parseRegions };
}

module.exports = {
  createCreativeNameReplacementRoutes,
  parseImageDimensions,
  parseRegions,
  normalizeOcrLines,
  makeMaskDataUri,
  makePreviewSvg,
};
