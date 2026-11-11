"use strict";

const { isEnglishWord } = require("../english-vocabulary");

const KEYBOARD_NEIGHBORS = Object.freeze({
  q: "wa", w: "qase", e: "wsdr", r: "edft", t: "rfgy",
  y: "tghu", u: "yhji", i: "ujko", o: "iklp", p: "ol",
  a: "qwsz", s: "awedxz", d: "serfcx", f: "drtgvc",
  g: "ftyhbv", h: "gyujnb", j: "huikmn", k: "jiolm",
  l: "kop", z: "asx", x: "zsdc", c: "xdfv", v: "cfgb",
  b: "vghn", n: "bhjm", m: "njk",
});

const COMMON_CORRECTIONS = Object.freeze({
  becuase: "because",
  teh: "the",
  thier: "their",
  recieve: "receive",
  recieved: "received",
  recieveing: "receiving",
  seperate: "separate",
  definately: "definitely",
  definatly: "definitely",
  wierd: "weird",
  freind: "friend",
  firend: "friend",
  tomorow: "tomorrow",
  tomoroww: "tomorrow",
  tomororw: "tomorrow",
  goimg: "going",
  occassion: "occasion",
  occured: "occurred",
  untill: "until",
  adress: "address",
  begining: "beginning",
  goverment: "government",
  enviroment: "environment",
});

function preserveCase(source, replacement) {
  if (source === source.toUpperCase()) return replacement.toUpperCase();
  if (source[0] && source[0] === source[0].toUpperCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

function addCandidate(set, candidate, original) {
  const value = String(candidate || "").toLowerCase();
  if (value && value !== original && isEnglishWord(value)) set.add(value);
}

function findSingleEditCorrection(word) {
  const original = word.toLowerCase();
  if (!/^[a-z]{4,18}$/.test(original)) return null;

  const candidates = new Set();

  // Adjacent transposition (e.g. becuase -> because, tomororw -> tomorrow).
  for (let i = 0; i < original.length - 1; i += 1) {
    if (original[i] === original[i + 1]) continue;
    addCandidate(
      candidates,
      original.slice(0, i) + original[i + 1] + original[i] + original.slice(i + 2),
      original
    );
  }

  // One-key QWERTY substitutions only; distant-key substitutions are excluded.
  for (let i = 0; i < original.length; i += 1) {
    const neighbors = KEYBOARD_NEIGHBORS[original[i]] || "";
    for (const neighbor of neighbors) {
      addCandidate(candidates, original.slice(0, i) + neighbor + original.slice(i + 1), original);
    }
  }

  // Repeated-character deletion and one omitted-character insertion.
  for (let i = 0; i < original.length; i += 1) {
    addCandidate(candidates, original.slice(0, i) + original.slice(i + 1), original);
  }
  if (original.length <= 12) {
    for (let i = 0; i <= original.length; i += 1) {
      for (const letter of "abcdefghijklmnopqrstuvwxyz") {
        addCandidate(candidates, original.slice(0, i) + letter + original.slice(i), original);
      }
    }
  }

  return candidates.size === 1 ? [...candidates][0] : null;
}

function correctTypos(text, options = {}) {
  const source = String(text || "");
  if (!source || source.length > 12000) {
    return { text: source, changed: false, corrections: [] };
  }

  const maxCorrections = Math.max(1, Math.min(3, Number(options.maxCorrections) || 1));
  const urlRanges = [];
  for (const match of source.matchAll(/https?:\/\/\S+/gi)) {
    urlRanges.push([match.index, match.index + match[0].length]);
  }

  const corrections = [];
  let output = source;
  const wordPattern = /[A-Za-z]{4,18}/g;
  const matches = [...source.matchAll(wordPattern)];

  for (const match of matches) {
    if (corrections.length >= maxCorrections) break;
    const start = match.index;
    if (urlRanges.some(([from, to]) => start >= from && start < to)) continue;

    const original = match[0];
    if (original === original.toUpperCase() && original.length <= 6) continue;

    const lower = original.toLowerCase();
    const replacement = COMMON_CORRECTIONS[lower] || findSingleEditCorrection(lower);
    if (!replacement || replacement === lower) continue;

    const corrected = preserveCase(original, replacement);
    output = output.slice(0, start) + corrected + output.slice(start + original.length);
    corrections.push({ original, corrected, index: start });
  }

  return {
    text: output,
    changed: output !== source,
    corrections,
  };
}

module.exports = {
  KEYBOARD_NEIGHBORS,
  COMMON_CORRECTIONS,
  findSingleEditCorrection,
  correctTypos,
};
