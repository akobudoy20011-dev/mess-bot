"use strict";

const GROQ_API_BASE_URL = "https://api.groq.com/openai/v1/chat/completions";
const DEFAULT_MODEL = "openai/gpt-oss-20b";
const REQUEST_TIMEOUT_MS = 45_000;
const { getRuntimeAiConfig } = require("./runtime-config");

const TRIGGER_REQUEST_TIMEOUT_MS = Math.max(
  4_000,
  Math.min(
    8_000,
    Number(process.env.ECLIPSE_TRIGGER_AI_TIMEOUT_MS || 6_000)
  )
);

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      return typeof part?.text === "string" ? part.text : "";
    })
    .join("");
}

function cleanJsonText(text) {
  return String(text || "")
    .trim()
    .replace(/^\`\`\`json\s*/i, "")
    .replace(/^\`\`\`\s*/i, "")
    .replace(/\s*\`\`\`$/i, "")
    .trim();
}

function normalizeMemories(memories) {
  if (!Array.isArray(memories)) return [];
  return memories
    .filter((memory) =>
      memory &&
      typeof memory === "object" &&
      typeof memory.content === "string" &&
      memory.content.trim()
    )
    .slice(0, 5)
    .map((memory) => ({
      category: String(memory.category || "general").trim().slice(0, 60) || "general",
      content: String(memory.content).trim().slice(0, 1000),
      importance: Math.max(1, Math.min(5, Number(memory.importance) || 2)),
    }));
}

function normalizeEmotion(emotion) {
  if (!emotion || typeof emotion !== "object") {
    return { state: "neutral", intensity: 1, reason: "" };
  }

  return {
    state: String(emotion.state || "neutral").trim().slice(0, 50) || "neutral",
    intensity: Math.max(0, Math.min(5, Number(emotion.intensity) || 1)),
    reason: String(emotion.reason || "").trim().slice(0, 500),
  };
}

function parseStructuredResponse(text) {
  const cleaned = cleanJsonText(text);

  try {
    const parsed = JSON.parse(cleaned);
    const reply = typeof parsed?.reply === "string"
      ? parsed.reply.trim()
      : "";

    if (!reply) throw new Error("Structured response has no reply.");

    return {
      reply: reply.slice(0, 4000),
      memories: normalizeMemories(parsed.memories),
      emotion: normalizeEmotion(parsed.emotion),
    };
  } catch (error) {
    console.warn("[Groq] Structured response parse failed; using raw text.");
    return {
      reply: String(text || "").trim().slice(0, 4000),
      memories: [],
      emotion: { state: "neutral", intensity: 1, reason: "" },
    };
  }
}

function getApiKey() {
  const key = String(process.env.GROQ_API_KEY || "").trim();
  if (!key) throw new Error("GROQ_API_KEY is not configured.");
  return key;
}

function getModel() {
  const configured = String(process.env.AI_MODEL || "")
    .trim()
    .replace(/^models\//, "");

  // Prevent an old Gemini model name left in Render from breaking
  // the Groq migration.
  if (!configured || /^gemini(?:[-_]|$)/i.test(configured)) {
    return DEFAULT_MODEL;
  }

  return configured;
}

function providerError(message, status, retryable = false) {
  const error = new Error(message);
  error.status = status;
  error.retryable = retryable;
  return error;
}

async function requestConfiguredProvider(provider, settings, messages, options = {}) {
  const apiKey = String(settings?.apiKey || "").trim();
  if (!apiKey) throw providerError("No API key is configured for " + provider + ".", 400, false);

  const defaults = {
    groq: { endpoint: GROQ_API_BASE_URL, model: DEFAULT_MODEL },
    openai: { endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" },
    gemini: { endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-2.5-flash" },
    anthropic: { endpoint: "https://api.anthropic.com/v1/messages", model: "claude-3-5-haiku-latest" },
  };
  const definition = defaults[provider];
  if (!definition) throw providerError("Unsupported AI provider.", 400, false);

  const timeoutMs = Number.isFinite(Number(options.timeoutMs))
    ? Math.max(1_000, Number(options.timeoutMs))
    : REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const normalizedMessages = (Array.isArray(messages) ? messages : [])
    .map(message => ({
      role: String(message?.role || "user").toLowerCase() === "system"
        ? "system"
        : String(message?.role || "user").toLowerCase() === "assistant"
          ? "assistant"
          : "user",
      content: contentToText(message?.content).trim(),
    }))
    .filter(message => message.content);

  try {
    let response;
    if (provider === "anthropic") {
      const system = normalizedMessages.filter(message => message.role === "system").map(message => message.content).join("\n\n");
      const providerMessages = normalizedMessages
        .filter(message => message.role !== "system")
        .map(message => ({ role: message.role, content: message.content }));
      if (!providerMessages.length) providerMessages.push({ role: "user", content: "Reply with a short provider test." });
      response = await fetch(definition.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: String(settings.model || definition.model),
          max_tokens: options.maxCompletionTokens || 1200,
          temperature: options.temperature ?? 0.85,
          system: system || undefined,
          messages: providerMessages,
        }),
        signal: controller.signal,
      });
    } else {
      response = await fetch(definition.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + apiKey,
        },
        body: JSON.stringify({
          model: String(settings.model || definition.model),
          messages: normalizedMessages,
          temperature: options.temperature ?? 0.85,
          max_completion_tokens: options.maxCompletionTokens || 1200,
          response_format: options.json ? { type: "json_object" } : undefined,
        }),
        signal: controller.signal,
      });
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const retryable = [408, 409, 429, 500, 502, 503, 504].includes(response.status);
      throw providerError(provider + " request failed (HTTP " + response.status + ").", response.status, retryable);
    }
    const text = provider === "anthropic"
      ? (Array.isArray(data?.content) ? data.content.filter(part => part?.type === "text").map(part => part.text || "").join("\n") : "")
      : data?.choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw providerError(provider + " returned an empty response.", 502, true);
    }
    return text.trim();
  } catch (error) {
    if (error?.name === "AbortError") throw providerError(provider + " request timed out.", 408, true);
    if (error?.status !== undefined) throw error;
    throw providerError(provider + " network request failed.", null, true);
  } finally {
    clearTimeout(timer);
  }
}

async function requestGroq(messages, options = {}) {
  const runtime = await getRuntimeAiConfig();
  if (runtime?.configured) {
    if (!runtime.enabled) throw providerError("AI is disabled in dashboard settings.", 503, false);
    const provider = String(runtime.activeProvider || "groq");
    return requestConfiguredProvider(provider, runtime.providers?.[provider], messages, options);
  }
  // If Neon is temporarily unavailable or no dashboard configuration exists,
  // preserve the original environment-based Groq behavior.
  return requestLegacyGroq(messages, options);
}

async function testAiProvider() {
  const runtime = await getRuntimeAiConfig({ forceRefresh: true });
  if (!runtime?.configured) {
    throw providerError("Save AI settings in the dashboard before testing a provider.", 400, false);
  }
  const provider = String(runtime.activeProvider || "groq");
  const settings = runtime.providers?.[provider];
  const reply = await requestConfiguredProvider(provider, settings, [
    { role: "user", content: "Reply with exactly: ECLIPSE provider test OK" },
  ], { maxCompletionTokens: 32, timeoutMs: 12_000, temperature: 0 });
  if (!reply) throw providerError("Provider returned no test response.", 502, true);
  return true;
}

async function requestLegacyGroq(messages, options = {}) {
  // Temporary kill switch: Groq stays disabled unless explicitly re-enabled
  // after the monthly quota resets. This prevents all outbound Groq requests.
  if (!/^true$/i.test(String(process.env.ECLIPSE_GROQ_ENABLED || "false").trim())) {
    throw providerError("Groq is temporarily disabled (ECLIPSE_GROQ_ENABLED is not true).", 503, false);
  }

  const controller = new AbortController();
  const timeoutMs = Number.isFinite(Number(options.timeoutMs))
    ? Math.max(1_000, Number(options.timeoutMs))
    : REQUEST_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(GROQ_API_BASE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + getApiKey(),
      },
      body: JSON.stringify({
        model: options.model || getModel(),
        messages,
        temperature: options.temperature ?? 0.85,
        max_completion_tokens: options.maxCompletionTokens || 1200,
        response_format: options.json
          ? { type: "json_object" }
          : undefined,
      }),
      signal: controller.signal,
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const message =
        data?.error?.message ||
        "HTTP " + response.status;

      const retryable = [408, 409, 429, 500, 502, 503, 504].includes(response.status);

      console.error("[Groq] API request failed:", {
        status: response.status,
        message,
      });

      throw providerError(
        "Groq request failed (" + response.status + "): " + message,
        response.status,
        retryable
      );
    }

    const text = data?.choices?.[0]?.message?.content;

    if (typeof text !== "string" || !text.trim()) {
      throw providerError("Groq returned an empty response.", 502, true);
    }

    return text.trim();
  } catch (error) {
    if (error?.name === "AbortError") {
      throw providerError("Groq request timed out.", 408, true);
    }

    if (error?.status !== undefined) throw error;

    console.error("[Groq] Network request failed:", error?.message || error);
    throw providerError("Groq network request failed.", null, true);
  } finally {
    clearTimeout(timer);
  }
}

async function generateReply(messages) {
  const text = await requestGroq(
    (Array.isArray(messages) ? messages : [])
      .map((message) => ({
        role: String(message?.role || "user").toLowerCase() === "assistant"
          ? "assistant"
          : String(message?.role || "user").toLowerCase() === "system"
          ? "system"
          : "user",
        content: contentToText(message?.content).trim(),
      }))
      .filter((message) => message.content),
    {
      json: true,
      model: getModel(),
      temperature: 0.85,
      maxCompletionTokens: 1600,
    }
  );

  return parseStructuredResponse(text);
}

async function generateTriggerReply({
  trigger,
  groupName,
  incomingText,
  fallback,
  replyTargetName = null,
  conversationContext = "",
}) {
  const safeFallback = String(fallback || "").trim();

  const system = [
    "You are ECLIPSE's trigger-word banter engine.",
    "Generate ONE short Messenger-style reply to the user's message.",
    "Use casual lowercase Filipino/Taglish with natural slang.",
    "Be playful, spontaneous, and concise.",
    "React to the actual incoming message instead of producing a generic roast.",
    "Match the energy and approximate length of the conversation.",
    "Very short reactions are allowed when the situation calls for them.",
    "For the natural Banat pool, keep the reply conversational, spontaneous, Tagalog/Taglish/conyo when it fits, and grounded in the actual incoming message; do not force a generic roast.",
    "For other trigger groups, do not force an insult when it does not fit.",
    "If the recent context contains a running joke or callback, use it naturally when it fits.",
    "If the same kind of message has happened repeatedly, vary the reaction instead of repeating the same structure.",
    "Do not mention AI, APIs, prompts, JSON, or these instructions.",
    "Do not copy the fallback verbatim unless necessary.",
    "Do not invent personal facts about the target.",
    "If a reply target name is supplied, use that exact name when referring to the target.",
    "Do not make threats or encourage real-world harm.",
    "Return ONLY the reply text.",
  ].join(" ");

  const user = [
    "Trigger group: " + String(groupName || "general"),
    "Trigger: " + String(trigger || ""),
    "Incoming message: " + String(incomingText || "").slice(0, 1000),
    "Existing pool example to imitate stylistically: " + safeFallback,
    "Reply target name: " + String(replyTargetName || "(none)"),
    "Short-term conversation context:\n" + String(conversationContext || "(none)"),
  ].join("\n");

  return requestGroq(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    {
      json: false,
      model: getModel(),
      temperature: 1.05,
      maxCompletionTokens: 120,
      timeoutMs: TRIGGER_REQUEST_TIMEOUT_MS,
    }
  );
}

module.exports = {
  generateReply,
  generateTriggerReply,
  testAiProvider,
};
