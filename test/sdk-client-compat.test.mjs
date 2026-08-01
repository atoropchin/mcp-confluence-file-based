import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createApp } from "../dist/src/server-app.js";
import { readErrorPayload } from "./helpers.mjs";

// Regression coverage for the 2.0.0 error contract (see src/responses.ts#errorResult):
// error results carry no structuredContent. This matters because the official SDK
// client (1.28-1.30) validates structuredContent against outputSchema even when
// isError is true, so an error shape that *did* include structuredContent would make
// client.callTool() throw an McpError instead of returning the tool error to the model.
// These tests exercise the real Client class (not handleToolCall directly) over an
// InMemoryTransport pair so the SDK's own output-schema validation runs.

const ENV_KEYS = [
  "CONFLUENCE_BASE_URL",
  "CONFLUENCE_PAT",
  "CONFLUENCE_CACHE_DIR",
  "CONFLUENCE_INSECURE_TLS",
  "CONFLUENCE_TEXT_CONTENT_COMPAT",
  "CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS",
  "CONFLUENCE_BODY_FILE_MAX_BYTES",
  "CONFLUENCE_MAX_TOTAL_PAGES",
  "CONFLUENCE_MAX_TOTAL_CHILD_PAGES",
  "CONFLUENCE_ATTACHMENT_MAX_BYTES",
];

function snapshotEnv() {
  const snapshot = {};
  for (const key of ENV_KEYS) snapshot[key] = process.env[key];
  return snapshot;
}

function restoreEnv(snapshot) {
  for (const key of ENV_KEYS) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
}

function startMockConfluence(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res, rej) => server.close((err) => (err ? rej(err) : res()))),
      });
    });
  });
}

// createApp() (dist/src/server-app.js) reads CONFLUENCE_* env vars via readRuntimeConfig()
// and returns { server, start, stop } where `server` is a low-level Server instance.
// `start()`/`stop()` wire up a StdioServerTransport, which we don't want here, so we
// connect the server directly to one end of an InMemoryTransport pair instead.
async function connectClientToApp() {
  const app = createApp();
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "sdk-compat-test-client", version: "1.0.0" }, { capabilities: {} });

  await Promise.all([app.server.connect(serverTransport), client.connect(clientTransport)]);

  return {
    client,
    close: async () => {
      await client.close?.();
      await app.stop();
    },
  };
}

test("SDK client compat: missing required args surfaces InvalidParams without the client throwing", async () => {
  const envSnapshot = snapshotEnv();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-sdk-compat-invalid-"));
  process.env.CONFLUENCE_BASE_URL = "http://127.0.0.1:1";
  process.env.CONFLUENCE_PAT = "PAT";
  process.env.CONFLUENCE_CACHE_DIR = cacheDir;
  delete process.env.CONFLUENCE_INSECURE_TLS;

  const { client, close } = await connectClientToApp();
  try {
    // Populate the client's output-schema validator cache so callTool() actually
    // performs the structuredContent-vs-outputSchema check that the old contract broke.
    await client.listTools();

    let result;
    try {
      result = await client.callTool({ name: "get_confluence_page", arguments: {} });
    } catch (e) {
      assert.fail(
        `client.callTool() must not throw for a tool-level error result; the SDK client ` +
          `incorrectly validated structuredContent against outputSchema. Threw: ${e instanceof Error ? e.stack : String(e)}`
      );
    }

    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(readErrorPayload(result).error.code, "InvalidParams");
  } finally {
    await close();
    restoreEnv(envSnapshot);
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("SDK client compat: happy-path get_confluence_page passes client-side outputSchema validation", async () => {
  const envSnapshot = snapshotEnv();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-sdk-compat-happy-"));
  const mock = await startMockConfluence((req, res) => {
    assert.match(req.url, /^\/rest\/api\/content\/10\?/);
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "10",
        type: "page",
        status: "current",
        title: "SDK compat page",
        space: { key: "DOC", name: "Documentation" },
        version: { number: 1, minorEdit: false, message: "", when: "2026-08-01T00:00:00.000Z" },
        history: { createdDate: "2026-07-01T00:00:00.000Z" },
        ancestors: [],
        body: { storage: { value: "<p>sdk compat body</p>" } },
      })
    );
  });

  process.env.CONFLUENCE_BASE_URL = mock.baseUrl;
  process.env.CONFLUENCE_PAT = "PAT";
  process.env.CONFLUENCE_CACHE_DIR = cacheDir;
  delete process.env.CONFLUENCE_INSECURE_TLS;

  const { client, close } = await connectClientToApp();
  try {
    await client.listTools();

    // If the SDK's outputSchema validation (client/index.js#callTool) rejected the
    // structuredContent below, this call would throw an McpError instead of resolving.
    const result = await client.callTool({ name: "get_confluence_page", arguments: { pageId: "10" } });

    assert.equal(result.isError, undefined);
    assert.deepEqual(result.content, []);
    assert.ok(result.structuredContent, "expected structuredContent on a successful tool call");
    assert.equal(result.structuredContent.pageId, "10");
    assert.equal(result.structuredContent.title, "SDK compat page");
    assert.equal(result.structuredContent.version, 1);
    assert.equal(fs.existsSync(result.structuredContent.bodyFile), true);
  } finally {
    await close();
    await mock.close();
    restoreEnv(envSnapshot);
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("SDK client compat: CONFLUENCE_TEXT_CONTENT_COMPAT=true adds a serialized JSON text block alongside structuredContent", async () => {
  const envSnapshot = snapshotEnv();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-sdk-compat-textcompat-"));
  const mock = await startMockConfluence((req, res) => {
    assert.match(req.url, /^\/rest\/api\/content\/10\?/);
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        id: "10",
        type: "page",
        status: "current",
        title: "SDK compat page",
        space: { key: "DOC", name: "Documentation" },
        version: { number: 1, minorEdit: false, message: "", when: "2026-08-01T00:00:00.000Z" },
        history: { createdDate: "2026-07-01T00:00:00.000Z" },
        ancestors: [],
        body: { storage: { value: "<p>sdk compat body</p>" } },
      })
    );
  });

  process.env.CONFLUENCE_BASE_URL = mock.baseUrl;
  process.env.CONFLUENCE_PAT = "PAT";
  process.env.CONFLUENCE_CACHE_DIR = cacheDir;
  process.env.CONFLUENCE_TEXT_CONTENT_COMPAT = "true";
  delete process.env.CONFLUENCE_INSECURE_TLS;

  const { client, close } = await connectClientToApp();
  try {
    await client.listTools();

    let result;
    try {
      result = await client.callTool({ name: "get_confluence_page", arguments: { pageId: "10" } });
    } catch (e) {
      assert.fail(
        `client.callTool() must not throw when compat mode adds a text block alongside structuredContent. Threw: ${e instanceof Error ? e.stack : String(e)}`
      );
    }

    assert.equal(result.isError, undefined);
    assert.ok(result.structuredContent, "expected structuredContent on a successful tool call");
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, "text");
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  } finally {
    await close();
    await mock.close();
    restoreEnv(envSnapshot);
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
