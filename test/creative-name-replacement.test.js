"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseImageDimensions,
  parseRegions,
  normalizeOcrLines,
  makeMaskDataUri,
  makePreviewSvg,
} = require("../creativeNameReplacement");

function pngHeader(width, height) {
  const buffer = Buffer.alloc(24);
  buffer.write("\x89PNG", 1, "binary");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

test("reads PNG dimensions", () => {
  assert.deepEqual(parseImageDimensions(pngHeader(1920, 1080), "image/png"), { width: 1920, height: 1080 });
});

test("normalizes OCR word boxes into line regions", () => {
  const regions = normalizeOcrLines({
    ParsedResults: [{ TextOverlay: { Lines: [{
      LineText: "PLAYER ONE",
      Words: [
        { WordText: "PLAYER", Left: 100, Top: 200, Width: 100, Height: 40, Confidence: 98 },
        { WordText: "ONE", Left: 205, Top: 200, Width: 55, Height: 40, Confidence: 92 },
      ],
    }] } }],
  }, 1000, 500);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].text, "PLAYER ONE");
  assert.deepEqual(regions[0].box, { x: 0.1, y: 0.4, width: 0.16, height: 0.08 });
  assert.equal(regions[0].confidence, 0.95);
});

test("validates replacement regions and rejects out-of-bounds boxes", () => {
  const valid = parseRegions(JSON.stringify([{
    id: "one", text: "OLD", replacement: "NEW",
    box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  }]), 1000, 500);
  assert.equal(valid[0].replacement, "NEW");
  assert.throws(() => parseRegions(JSON.stringify([{
    text: "OLD", replacement: "NEW",
    box: { x: 0.9, y: 0.2, width: 0.3, height: 0.1 },
  }]), 1000, 500), /invalid image coordinates/);
  assert.throws(() => parseRegions(JSON.stringify([{
    text: "OLD", replacement: "",
    box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  }]), 1000, 500), /replacement name/);
});

test("creates a same-size black-and-white inpainting mask data URI", () => {
  const mask = makeMaskDataUri(1000, 500, [{
    box: { x: 0.1, y: 0.2, width: 0.3, height: 0.1 },
  }]);
  assert.match(mask, /^data:image\\/png;base64,/);
  const png = Buffer.from(mask.split(",")[1], "base64");
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 1000);
  assert.equal(png.readUInt32BE(20), 500);
});

test("renders replacement text as escaped SVG over the cleaned image", () => {
  const svg = makePreviewSvg(Buffer.from("image"), "image/png", 100, 50, [{
    replacement: "<TEAM>",
    box: { x: 0.1, y: 0.2, width: 0.5, height: 0.2 },
  }]);
  assert.match(svg, /&lt;TEAM&gt;/);
  assert.match(svg, /data:image\/png;base64,/);
  assert.match(svg, /text-anchor="middle"/);
});
