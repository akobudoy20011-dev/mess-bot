# ECLIPSE Local Language Model

This folder is an isolated, API-free training workspace for a future language model trained from randomly initialized weights. It is **not connected to the live Messenger handler** yet.

## Model plan

Target: a small decoder-only Transformer trained from scratch on curated Taglish conversation examples. Begin with a small context window and a small vocabulary/model width; scale only after training and validation work on the chosen machine. This is a learning prototype, not a ChatGPT-scale model.

The first milestone is a clean, structured dataset. Do not train on raw message logs: curate examples and remove personal information, credentials, private content, and material you do not have permission to use.

## Dataset format

Create `local-lm/data/conversations.jsonl`, one JSON object per line:

```json
{"messages":[{"role":"user","content":"Sample incoming message"},{"role":"assistant","content":"Sample reply in the bot's style."}]}
{"messages":[{"role":"user","content":"Another message"},{"role":"assistant","content":"Another example reply."}]}
```

A conversation can contain multiple turns, but roles must alternate `user`, `assistant`, starting with `user`. Use only `user` and `assistant` roles. Do not include names, Messenger IDs, thread IDs, timestamps, or metadata.

A small example file is provided at `examples/conversations.example.jsonl`. It contains synthetic examples only and is not a useful training corpus by itself.

## Validate and prepare

From the repository root:

```bash
node local-lm/prepare-dataset.js
```

Optional explicit paths:

```bash
node local-lm/prepare-dataset.js local-lm/data/conversations.jsonl local-lm/data/train.txt
```

The script validates each JSONL row, rejects malformed or invalid conversations, removes exact duplicate conversations, and emits role-marked text for the training pipeline. It reports counts and line numbers, not the content of private examples.

Generated datasets and model weights must stay out of Git. The nested `.gitignore` excludes the data and model directories.

## Next milestones

1. Prepare and validate a curated dataset.
2. Select the actual training machine and install a compatible local numerical backend.
3. Implement a small decoder-only Transformer with tokenization, positional embeddings, causal self-attention, feed-forward layers, loss masking, checkpointing, and deterministic evaluation.
4. Train offline and evaluate on held-out conversations.
5. Add local inference behind a feature flag, with timeout/length/repetition guards.
6. Only after tests, connect it to the existing banat decision point. Preserve ECLIPSE's current target routing, Jaiden FIFO queue, cooldowns, and shared `trafficSendMessage()` send path. Never let model code send Messenger messages directly.

Until a trained model exists and passes evaluation, the current banat response flow remains unchanged.
