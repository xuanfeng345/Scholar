import { randomUUID } from "node:crypto";
import { readSync } from "node:fs";
import { pathToFileURL } from "node:url";

let httpStatus;

async function main() {
  const probe = process.argv.at(-1) === "--probe";
  let module = process.argv.at(probe ? -2 : -1);
  if (module.startsWith("\\\\?\\UNC\\")) module = "\\\\" + module.slice(8);
  else if (module.startsWith("\\\\?\\")) module = module.slice(4);
  const { DeepSeekAdapter, resolveAdapterOptions } = await import(
    pathToFileURL(module)
  );
  if (
    typeof DeepSeekAdapter !== "function" ||
    typeof resolveAdapterOptions !== "function"
  ) {
    throw new Error("incompatible_runtime");
  }
  if (probe) return { answer: "ready" };
  const chunks = [];
  let inputBytes = 0;
  const buffer = Buffer.allocUnsafe(16384);
  for (;;) {
    const count = readSync(0, buffer, 0, buffer.length);
    if (!count) break;
    inputBytes += count;
    if (inputBytes > 1024 * 1024) throw new Error("input_too_large");
    chunks.push(Buffer.from(buffer.subarray(0, count)));
  }
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const options = resolveAdapterOptions({
    baseURL: request.base,
    streamIdleTimeoutMs: 90000,
  });
  // Never forward the authorization header to a redirect or another URL.
  const originalFetch = globalThis.fetch;
  const destination = new URL("chat/completions", request.base + "/").href;
  globalThis.fetch = async (target, init) => {
    if (new URL(target).href !== destination)
      throw new Error("unexpected_destination");
    const response = await originalFetch(target, {
      ...init,
      redirect: "error",
    });
    httpStatus = response.status;
    return response;
  };
  const adapter = new DeepSeekAdapter({
    options: () => options,
    resolveApiKey: async () => request.key,
    resolveUserId: randomUUID,
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
  });
  const messages = request.messages.map(({ role, content }) => {
    if (
      !["system", "user", "assistant"].includes(role) ||
      typeof content !== "string"
    ) {
      throw new Error("unsupported_message");
    }
    return { role, content: [{ type: "text", text: content }] };
  });
  const output = [];
  let bytes = 0;
  let complete = false;
  for await (const chunk of adapter.stream({
    model: request.model,
    messages,
    maxTokens: request.maxTokens,
    temperature: request.temperature ?? undefined,
    signal: AbortSignal.timeout(110000),
  })) {
    if (chunk.type === "text-delta") {
      bytes += Buffer.byteLength(chunk.text);
      if (bytes > 512 * 1024) throw new Error("output_too_large");
      output.push(chunk.text);
    } else if (
      chunk.type === "tool-call-delta" ||
      (chunk.type === "block-start" && chunk.blockType === "tool-call")
    ) {
      throw new Error("tool_call");
    } else if (chunk.type === "finish") {
      complete = chunk.reason?.kind === "stop";
    }
  }
  const answer = output.join("");
  if (
    !complete ||
    !answer.trim() ||
    (request.key.length >= 8 && answer.includes(request.key))
  ) {
    throw new Error("incomplete_or_invalid_output");
  }
  return { answer };
}

try {
  process.stdout.write(JSON.stringify(await main()) + "\n");
} catch (error) {
  const status = httpStatus ?? error?.status;
  process.stdout.write(
    JSON.stringify({
      error:
        status === 401 || status === 403
          ? "auth"
          : status === 429
            ? "rate"
            : error?.message === "tool_call"
              ? "tools"
              : "failed",
    }) + "\n",
  );
}
