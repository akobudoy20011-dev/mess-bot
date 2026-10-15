"use strict";

const fs = require("node:fs");
const path = require("node:path");
const tf = require("@tensorflow/tfjs-node");
const { loadDataset } = require("./prepare-dataset");

const ARTIFACT_DIR = path.join(__dirname, "artifacts");
const SEQ_LEN = 96;
const EMBEDDING_SIZE = 48;
const LSTM_UNITS = 128;
const EPOCHS = 15;
const BATCH_SIZE = 64;
const MAX_SAMPLES = 60000;
const PAD = "<PAD>";
const END = "<END>";

function seededShuffle(items, seed = 872341) {
  const result = items.slice();
  let state = seed >>> 0;
  function random() {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  }
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function makeSamples(examples, charToId, padId, endId) {
  const samples = [];
  for (const example of examples) {
    const prompt = Array.from(`User: ${example.input}\nBot:`);
    const response = Array.from(example.response);
    const prefixIds = prompt.map(ch => charToId.get(ch));
    const responseIds = response.map(ch => charToId.get(ch));

    for (let targetIndex = 0; targetIndex <= responseIds.length; targetIndex++) {
      const context = prefixIds.concat(responseIds.slice(0, targetIndex));
      const window = context.slice(-SEQ_LEN);
      const padded = Array(SEQ_LEN - window.length).fill(padId).concat(window);
      const target = targetIndex === responseIds.length
        ? endId
        : responseIds[targetIndex];

      samples.push({ x: padded, y: target });
    }
  }
  return samples;
}

function capSamples(samples, limit) {
  if (samples.length <= limit) return samples;
  // Deterministic even sampling preserves coverage across the corpus.
  const result = [];
  const stride = samples.length / limit;
  for (let i = 0; i < limit; i++) {
    result.push(samples[Math.floor(i * stride)]);
  }
  return result;
}

function tensorsFrom(samples, vocabSize) {
  const xs = tf.tensor2d(samples.map(sample => sample.x), [samples.length, SEQ_LEN], "int32");
  const ys = tf.tensor1d(samples.map(sample => sample.y), "int32");
  return { xs, ys };
}

async function main() {
  const { examples, stats } = loadDataset();
  if (examples.length < 20) {
    throw new Error("Add at least 20 curated examples before the first training run.");
  }

  const shuffled = seededShuffle(examples);
  const validationCount = Math.max(1, Math.floor(shuffled.length * 0.1));
  const validationExamples = shuffled.slice(0, validationCount);
  const trainingExamples = shuffled.slice(validationCount);

  // Build the character vocabulary from all examples. Validation targets remain
  // held out; including their characters avoids invalid token IDs for unseen
  // punctuation or emoji in the validation set.
  const characters = new Set();
  for (const example of examples) {
    for (const ch of Array.from(example.input + example.response + "\nBot:User: ")) {
      characters.add(ch);
    }
  }

  const chars = [...characters].filter(ch => ch !== PAD && ch !== END);
  const padId = chars.length;
  const endId = chars.length + 1;
  const charToId = new Map(chars.map((ch, i) => [ch, i]));
  charToId.set(PAD, padId);
  charToId.set(END, endId);
  const vocabSize = chars.length + 2;

  const trainingSamples = capSamples(
    makeSamples(trainingExamples, charToId, padId, endId),
    MAX_SAMPLES
  );
  const validationSamples = capSamples(
    makeSamples(validationExamples, charToId, padId, endId),
    Math.max(1, Math.floor(MAX_SAMPLES * 0.1))
  );

  if (!trainingSamples.length || !validationSamples.length) {
    throw new Error("Could not build training/validation samples from this dataset.");
  }

  console.log("[LOCAL-LM] Dataset:", stats);
  console.log(
    `[LOCAL-LM] Training examples: ${trainingExamples.length}; validation examples: ${validationExamples.length}`
  );
  console.log(
    `[LOCAL-LM] Samples: ${trainingSamples.length} train / ${validationSamples.length} validation; vocabulary: ${vocabSize}`
  );

  const train = tensorsFrom(trainingSamples, vocabSize);
  const validation = tensorsFrom(validationSamples, vocabSize);

  const model = tf.sequential({
    layers: [
      tf.layers.embedding({
        inputDim: vocabSize,
        outputDim: EMBEDDING_SIZE,
        inputLength: SEQ_LEN,
        maskZero: false
      }),
      tf.layers.lstm({ units: LSTM_UNITS }),
      tf.layers.dense({ units: vocabSize, activation: "softmax" })
    ]
  });

  model.compile({
    optimizer: tf.train.adam(0.001),
    loss: "sparseCategoricalCrossentropy",
    metrics: ["accuracy"]
  });

  model.summary();
  await model.fit(train.xs, train.ys, {
    epochs: EPOCHS,
    batchSize: BATCH_SIZE,
    shuffle: true,
    validationData: [validation.xs, validation.ys],
    callbacks: {
      onEpochEnd(epoch, logs) {
        console.log(
          `[LOCAL-LM] Epoch ${epoch + 1}/${EPOCHS} ` +
          `loss=${Number(logs.loss).toFixed(4)} ` +
          `val_loss=${Number(logs.val_loss).toFixed(4)} ` +
          `val_acc=${Number(logs.val_acc ?? logs.val_accuracy ?? 0).toFixed(4)}`
        );
      }
    }
  });

  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  await model.save(`file://${ARTIFACT_DIR}`);
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, "vocab.json"),
    JSON.stringify({ chars, padId, endId, seqLen: SEQ_LEN }, null, 2)
  );
  fs.writeFileSync(
    path.join(ARTIFACT_DIR, "training-report.json"),
    JSON.stringify({
      trainedAt: new Date().toISOString(),
      dataset: stats,
      trainingExamples: trainingExamples.length,
      validationExamples: validationExamples.length,
      trainingSamples: trainingSamples.length,
      validationSamples: validationSamples.length,
      vocabSize,
      config: { SEQ_LEN, EMBEDDING_SIZE, LSTM_UNITS, EPOCHS, BATCH_SIZE, MAX_SAMPLES }
    }, null, 2)
  );

  train.xs.dispose();
  train.ys.dispose();
  validation.xs.dispose();
  validation.ys.dispose();
  model.dispose();

  console.log("[LOCAL-LM] Training finished. Artifacts saved locally.");
  console.log("[LOCAL-LM] This is an offline prototype; it is not connected to Messenger.");
}

main().catch(error => {
  console.error("[LOCAL-LM] Training failed:", error.stack || error.message);
  process.exitCode = 1;
});
