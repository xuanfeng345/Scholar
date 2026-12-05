import { readFileSync } from "node:fs";
import { createModels } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";

const providers = {
  pi_anthropic: anthropicProvider,
  pi_openrouter: openrouterProvider,
};

async function run() {
  const models = createModels();
  if (process.argv.includes("--probe")) {
    for (const factory of Object.values(providers)) {
      const provider = factory();
      models.setProvider(provider);
      if (!provider.getModels().length) return { error: "runtime" };
    }
    return { answer: "ready" };
  }

  const { service, model: modelId, key, messages } = JSON.parse(
    readFileSync(0, "utf8"),
  );
  if (!Object.hasOwn(providers, service) || typeof key !== "string" || !key) {
    return { error: "auth" };
  }
  const provider = providers[service]();
  models.setProvider(provider);
  const model = models.getModel(provider.id, modelId);
  if (!model) return { error: "model" };

  // Only this worker uses the fetch wrapper. Keep credentials on the provider origin.
  const origin = new URL(provider.baseUrl).origin;
  const fetch = globalThis.fetch;
  globalThis.fetch = (request, options) => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.origin !== origin || url.username || url.password) {
      throw new Error("Unexpected provider origin");
    }
    return fetch(request, { ...options, redirect: "error" });
  };

  const systemPrompt = messages
    .filter(({ role }) => role === "system")
    .map(({ content }) => content)
    .join("\n\n");
  const prompt = [];
  for (const { role, content } of messages) {
    if (role === "system") continue;
    if (role !== "user" || typeof content !== "string") {
      return { error: "request" };
    }
    prompt.push({ role, content, timestamp: Date.now() });
  }
  const result = await models.complete(
    model,
    { systemPrompt, messages: prompt },
    { apiKey: key, maxTokens: 8192, signal: AbortSignal.timeout(105_000) },
  );
  if (result.stopReason !== "stop") {
    const diagnostic = result.errorMessage ?? "";
    if (/\b(?:401|403)\b/.test(diagnostic)) return { error: "auth" };
    if (/\b(?:402|429)\b/.test(diagnostic)) return { error: "rate" };
    return { error: "request" };
  }
  const answer = result.content
    .filter(({ type }) => type === "text")
    .map(({ text }) => text)
    .join("\n");
  if (key.length >= 8 && answer.includes(key)) return { error: "request" };
  return { answer };
}

try {
  process.stdout.write(JSON.stringify(await run()));
} catch {
  process.stdout.write(JSON.stringify({ error: "request" }));
}
