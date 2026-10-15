"use strict";

const fs = require("node:fs");
const path = require("node:path");
const tf = require("@tensorflow/tfjs-node");

const ARTIFACT_DIR = path.join(__dirname, "artifacts");
let loadedModelPromise;

async function loadModel() {
  if (!loadedModelPromise) {
    loadedModelPromise = (async () => {
      const vocabPath = path.join(ARTIFACT_DIR, "vocab.json");
      const modelPath = path.join(ARTIFACT_DIR, "model.json");

      if (!fs.existsSync(vocabPath) || !fs.existsSync(modelPath)) {
        throw new Error("Local model is not trained yet. Run node local-lm/train.js first.");
      }

      const vocab = JSON.parse(fs.readFileSync(vocabPath, "utf8"));
      const model = await tf.loadLayersModel(`file://${modelPath}`);
      return {
        model,
        chars: vocab.chars,
        charToId: new Map(vocab.chars.map((ch, i) => [ch, i])),
        padId: vocab.padId,
        endId: vocab.endId,
        seqLen: vocab.seqLen
      };
    })().catch(error => {
      loadedModelPromise = null;
      throw error;
    });
  }
  return loadedModelPromise;
}

function chooseToken(probabilities, temperature, topK) {
  const candidates = probabilities
    .map((probability, id) => ({ id, score: Math.pow(Math.max(probability, 1e-12), 1 / temperature) }))
    .filter(item => Number.isFinite(item.score) && item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, topK));

  const total = candidates.reduce((sum, item) => sum + item.score, 0);
  let draw = Math.random() * total;
  for (const candidate of candidates) {
    draw -= candidate.score;
    if (draw <= 0) return candidate.id;
  }
  return candidates[0]?.id ?? 0;
}

async function generateReply(message, options = {}) {
  if (typeof message !== "string" || !message.trim()) return null;

  const maxChars = Math.max(1, Math.min(500, Number(options.maxChars) || 180));
  const temperature = Math.max(0.2, Math.min(1.5, Number(options.temperature) || 0.75));
  const topK = Math.max(1, Math.min(12, Number(options.topK) || 5));
  const { model, chars, charToId, padId, endId, seqLen } = await loadModel();

  const prompt = Array.from(`User: ${message.trim()}\nBot:`);
  const fallbackId = charToId.get(" ") ?? padId;
  const context = prompt.map(ch => charToId.get(ch) ?? fallbackId);
  const generated = [];

  for (let i = 0; i < maxChars; i++) {
    const window = context.slice(-seqLen);
    const padded = Array(seqLen - window.length).fill(padId).concat(window);
    const input = tf.tensor2d([padded], [1, seqLen], "int32");
    let output;
    try {
      output = model.predict(input);
      const probabilities = Array.from(await output.data());
      const nextId = chooseToken(probabilities, temperature, topK);
      if (nextId === endId) break;

      const nextChar = chars[nextId];
      if (typeof nextChar !== "string") break;

      generated.push(nextChar);
      context.push(nextId);
    } finally {
      input.dispose();
      if (output) output.dispose();
    }
  }

  const reply = generated.join("").trim();
  if (!reply || /\b(User|Bot):/i.test(reply) || reply.length > maxChars) return null;
  if (reply === message.trim()) return null;
  return reply;
}

module.exports = { generateReply, loadModel };
