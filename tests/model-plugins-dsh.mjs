// Optional contract test using the installed DSH adapter and a loopback SSE fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { join } from "node:path";

const directory = process.env.SCHOLAR_DSH_TEST_ROOT;
assert.ok(
  directory,
  "Set SCHOLAR_DSH_TEST_ROOT to the DSH Desktop installation directory",
);
const modules = join(directory, "resources/app/node_modules");
const node = join(modules, "node/bin/node.exe");
const adapter = join(modules, "@deepseek-ai/dsh-llm-deepseek/lib/index.js");
const script = await readFile(
  new URL("../sidecars/model-plugins/dsh.mjs", import.meta.url),
  "utf8",
);
let scenario;
let requests = 0;
const failures = [];
const server = http.createServer(async (req, res) => {
  requests++;
  try {
    assert.equal(req.url, "/chat/completions");
    assert.equal(req.headers.authorization, "Bearer scholar-fixture");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const payload = JSON.parse(raw);
    assert.deepEqual(payload.messages, [
      { role: "system", content: "Only text" },
      { role: "user", content: "Synthetic question" },
    ]);
    assert.equal(payload.model, "deepseek-v4-flash");
    assert.equal(payload.tools, undefined);
    if (scenario === "redirect") {
      res.writeHead(302, { location: "/forbidden" }).end();
      return;
    }
    if (scenario === "auth") {
      res.writeHead(401).end('{"error":{"message":"private diagnostic"}}');
      return;
    }
    const delta =
      scenario === "tools"
        ? {
            tool_calls: [
              {
                index: 0,
                id: "fixture",
                function: { name: "read", arguments: "{}" },
              },
            ],
          }
        : {
            content:
              scenario === "secret" ? "scholar-fixture" : "Fixture answer",
          };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    );
  } catch (error) {
    failures.push(error);
    res.writeHead(500).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const input = JSON.stringify({
  base: `http://127.0.0.1:${server.address().port}`,
  key: "scholar-fixture",
  model: "deepseek-v4-flash",
  messages: [
    { role: "system", content: "Only text" },
    { role: "user", content: "Synthetic question" },
  ],
});
const run = async (mode, extra = []) => {
  scenario = mode;
  const child = spawn(
    node,
    ["--input-type=module", "-e", script, adapter, ...extra],
    { windowsHide: true },
  );
  const timer = setTimeout(() => child.kill(), 10000);
  child.stdin.end(input);
  try {
    let stdout = "";
    const exit = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    for await (const chunk of child.stdout) stdout += chunk;
    assert.equal(await exit, 0);
    return JSON.parse(stdout);
  } finally {
    clearTimeout(timer);
  }
};
try {
  assert.deepEqual(await run("probe", ["--probe"]), { answer: "ready" });
  assert.deepEqual(await run("text"), { answer: "Fixture answer" });
  assert.deepEqual(await run("tools"), { error: "tools" });
  assert.deepEqual(await run("secret"), { error: "failed" });
  assert.deepEqual(await run("redirect"), { error: "failed" });
  assert.deepEqual(await run("auth"), { error: "auth" });
  assert.equal(requests, 5);
  assert.deepEqual(failures, []);
  console.log(
    "DSH runtime, text transport, tool rejection, credential filtering and redirect protection passed",
  );
} finally {
  server.close();
}
