# ECLIPSE Local Language Model

This directory is an isolated, optional local language-model prototype. It does not call an external AI API and is not loaded by the live Messenger handler.

## First model choice

The first trainable model is a small character-level LSTM language model. Its weights are initialized randomly and learned from paired examples in `data/train.jsonl`. Character-level tokenization supports Taglish, slang, emoji, and unusual spellings without downloading a tokenizer. This is a learning prototype, not a capable general-purpose LLM; a small dataset will produce weak, repetitive text.

Keep the model isolated until it passes offline evaluation. Do not modify the existing Messenger send path for this initial stage.

## 1. Prepare data

Create `local-lm/data/train.jsonl` with one JSON object per line:

```jsonl
{"input":"yo","response":"sample reply in the bot's usual style"}
{"input":"ano","response":"another example reply"}
```

Requirements:
- Each line must be valid JSON with non-empty string fields `input` and `response`.
- Use messages and replies you have permission to use. Remove passwords, access tokens, personal information, and private conversations that should not be retained.
- Keep the exact Taglish spelling and punctuation you want the bot to learn.
- Prefer diverse, realistic examples over hundreds of near-duplicates.
- Add examples of short greetings, questions, teasing, misunderstandings, follow-ups, and when the bot should not reply.
- Do not train on generated output from this model unless it has been reviewed; otherwise mistakes can reinforce themselves.
- The sample data is not included in Git.

Start with a small curated pilot set to test the pipeline. A few examples can prove the code runs, but meaningful language generation generally needs thousands or more varied examples. Split evaluation examples by conversation/source where possible so near-duplicate turns do not leak into both sets.

## 2. Install the optional local training dependency

Use Node.js 22 or newer. From the repository root:

```bash
npm install @tensorflow/tfjs-node
```

This adds a native TensorFlow.js Node dependency to your working checkout. It is deliberately not added to the production dependency list by this scaffold, and the live bot does not require it unless you choose to integrate the model later. Check your OS/architecture compatibility before deploying it.

## 3. Validate the dataset

```bash
node local-lm/prepare-dataset.js
```

This validates JSONL and reports counts. It does not send messages or alter the bot.

## 4. Train from scratch

```bash
node local-lm/train.js
```

The script initializes a new LSTM, trains on response characters conditioned on the incoming message and prior response prefix, evaluates on a held-out subset, then saves the model and vocabulary to `local-lm/artifacts/`.

`local-lm/artifacts/` and `local-lm/data/` are ignored by Git. Keep trained weights and private training data out of public commits.

## 5. Generate an offline test reply

```bash
node -e "require('./local-lm/generate').generateReply('yo').then(console.log).catch(console.error)"
```

Do not connect this output to Messenger yet. Review outputs manually and test unseen prompts, long input, empty input, repetition, and malformed generations.

## Integration rule

ECLIPSE's existing target routing, Jaiden FIFO queue, typing indicator, cooldowns, and shared send pipeline must remain authoritative. Once the model is evaluated, integrate it only at the reply-selection layer, before the existing `sendBanatReplyWithTyping()` → shared Messenger pipeline → `trafficSendMessage()` path. If generation fails or the reply is rejected, use the current fallback behavior. Never send directly from this module, and never retry a Messenger send when the result is ambiguous.

## Resource notes

Training is CPU/RAM intensive and should run as a separate command, not during message handling. Start on your own computer if possible. Render is a deployment target, not automatically the best place to train; first measure the model locally. The current prototype is intentionally small and may not fit larger datasets efficiently. A later Transformer implementation should be a separate, measured upgrade.
