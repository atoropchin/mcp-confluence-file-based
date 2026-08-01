import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");

// Full tool roster, one folder per tool under tools/ (see tools/*/tool.json "name").
const EXPECTED_TOOL_NAMES = [
  "get_confluence_page",
  "update_confluence_page",
  "create_confluence_page",
  "move_confluence_page",
  "list_confluence_pages",
  "list_confluence_child_pages",
  "list_confluence_page_labels",
  "add_confluence_page_labels",
  "remove_confluence_page_labels",
  "list_confluence_page_attachments",
  "upload_confluence_page_attachment",
];

function stringEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  return env;
}

test("stdio smoke: MCP server starts and responds to listTools", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["dist/server.js"],
    cwd: packageRoot,
    env: stringEnv(),
    stderr: "pipe",
  });

  const client = new Client(
    { name: "smoke-test-client", version: "1.0.0" },
    { capabilities: {} }
  );

  try {
    await client.connect(transport);
    const out = await client.listTools();
    assert.ok(Array.isArray(out.tools), "listTools response must include tools array");
    assert.equal(
      out.tools.length,
      EXPECTED_TOOL_NAMES.length,
      `server must expose exactly ${EXPECTED_TOOL_NAMES.length} tools`
    );

    const names = out.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [...EXPECTED_TOOL_NAMES].sort(), "registered tool names must match the full expected roster");

    for (const tool of out.tools) {
      assert.equal(typeof tool.title, "string", `${tool.name}: title must be a string`);
      assert.ok(tool.title.trim().length > 0, `${tool.name}: title must be non-empty`);

      assert.ok(
        tool.annotations !== null && typeof tool.annotations === "object" && !Array.isArray(tool.annotations),
        `${tool.name}: annotations must be a present object`
      );
      assert.ok(Object.keys(tool.annotations).length > 0, `${tool.name}: annotations must not be empty`);

      assert.ok(
        tool.inputSchema !== null && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema),
        `${tool.name}: inputSchema must be a present object`
      );
      assert.equal(typeof tool.inputSchema.type, "string", `${tool.name}: inputSchema.type must be a string`);
      assert.ok(tool.inputSchema.type.length > 0, `${tool.name}: inputSchema.type must be non-empty`);

      assert.ok(
        tool.outputSchema !== null && typeof tool.outputSchema === "object" && !Array.isArray(tool.outputSchema),
        `${tool.name}: outputSchema must be a present object`
      );
      assert.equal(typeof tool.outputSchema.type, "string", `${tool.name}: outputSchema.type must be a string`);
      assert.ok(tool.outputSchema.type.length > 0, `${tool.name}: outputSchema.type must be non-empty`);
    }
  } finally {
    await client.close?.();
    await transport.close();
  }
});

// Windows has no POSIX signals: child.kill("SIGTERM") force-terminates the process there
// (TerminateProcess, like SIGKILL), so the SIGTERM handler never runs and graceful-shutdown
// semantics cannot be observed. The behavior under test is POSIX-only by definition.
const skipOnWindows = process.platform === "win32" && "no POSIX signals on Windows";

test("stdio smoke: SIGTERM triggers graceful shutdown and self-exit with code 0", { skip: skipOnWindows }, async () => {
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: packageRoot,
    env: stringEnv(),
    stdio: ["ignore", "ignore", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  const exited = new Promise((resolve, reject) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", reject);
  });

  // Give the server a moment to finish starting up before signalling it.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const start = Date.now();
  child.kill("SIGTERM");

  const timeoutMs = 5000;
  const result = await Promise.race([
    exited,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`server did not exit within ${timeoutMs}ms of SIGTERM`)), timeoutMs)
    ),
  ]).catch((err) => {
    child.kill("SIGKILL");
    throw err;
  });

  const elapsedMs = Date.now() - start;
  assert.equal(result.signal, null, `expected process to exit on its own, not be killed by a signal (stderr: ${stderr})`);
  assert.equal(result.code, 0, `expected exit code 0 after graceful shutdown (stderr: ${stderr})`);
  assert.ok(elapsedMs < timeoutMs, `expected graceful shutdown well under ${timeoutMs}ms, took ${elapsedMs}ms`);
});
