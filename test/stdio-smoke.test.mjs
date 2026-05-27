import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");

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
    assert.ok(out.tools.length > 0, "server must expose at least one tool");
    const names = out.tools.map((t) => t.name);
    assert.ok(names.includes("get_confluence_page"), "expected get_confluence_page tool to be registered");
  } finally {
    await client.close?.();
    await transport.close();
  }
});
