import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

import { handleToolCall } from "../dist/src/handlers/dispatch.js";
import { loadToolDescriptors } from "../dist/src/tools.js";
import { compileToolValidators } from "../dist/src/validation.js";
import { readErrorPayload } from "./helpers.mjs";

const addFormats = addFormatsModule.default ?? addFormatsModule;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const toolsDir = path.join(packageRoot, "tools");
const toolDescriptors = loadToolDescriptors(toolsDir);
const toolValidators = compileToolValidators(toolDescriptors);

function startMockServer(handler) {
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

function makeCtx(baseUrl, overrides = {}) {
  return {
    cfg: {
      baseUrl,
      pat: "PAT",
      insecureTls: false,
      textContentCompat: overrides.textContentCompat ?? false,
      cacheDir: overrides.cacheDir ?? path.join(os.tmpdir(), "mcp-confluence-dispatch-tests"),
      bodyFileMaxBytes: 0,
      maxTotalPages: 5000,
      attachmentMaxBytes: overrides.attachmentMaxBytes ?? 5_242_880,
    },
    resolveDeps: {
      fetchPageJsonByDisplay: async () => ({ status: 200, text: "", results: [] }),
    },
    validators: toolValidators,
  };
}

function validateAgainstOutputSchema(toolName, structuredContent) {
  const outputSchema = JSON.parse(fs.readFileSync(path.join(toolsDir, toolName, "output.schema.json"), "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
  addFormats(ajv);
  const validateOutput = ajv.compile(outputSchema);
  const valid = validateOutput(structuredContent);
  assert.equal(
    valid,
    true,
    `${toolName} structuredContent must satisfy output schema: ${JSON.stringify(validateOutput.errors)}`
  );
}

test("unknown field in args is rejected as InvalidParams before any Confluence request", async () => {
  let requestCount = 0;
  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "get_confluence_page",
      { pageId: "10", unexpectedField: "x" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "InvalidParams");
    assert.equal(requestCount, 0, "Confluence must not be contacted when input validation fails");
  } finally {
    await mock.close();
  }
});

test("missing pageId and pageUrl is rejected as InvalidParams", async () => {
  const out = await handleToolCall("get_confluence_page", {}, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("wrong argument type (expectedVersion as a string) is rejected as InvalidParams", async () => {
  const out = await handleToolCall(
    "move_confluence_page",
    { pageId: "1", newParentPageId: "2", expectedVersion: "7" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path get_confluence_page structuredContent satisfies its output schema", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-happy-"));
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "77",
      type: "page",
      status: "current",
      title: "Happy Path",
      space: { key: "DOC", name: "Documentation" },
      version: { number: 3, minorEdit: false, message: "initial", when: "2026-08-01T00:00:00.000Z" },
      history: { createdDate: "2026-07-01T00:00:00.000Z" },
      ancestors: [{ id: "1", title: "Root" }],
      body: { storage: { value: "<p>hello</p>" } },
    }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "77" }, makeCtx(mock.baseUrl, { cacheDir }));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    assert.ok(out.structuredContent, "successful get_confluence_page must return structuredContent");
    validateAgainstOutputSchema("get_confluence_page", out.structuredContent);
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("textContentCompat=true: successful result also carries a serialized JSON text block, structuredContent unchanged", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-compat-"));
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "77",
      type: "page",
      status: "current",
      title: "Compat Path",
      space: { key: "DOC", name: "Documentation" },
      version: { number: 3, minorEdit: false, message: "initial", when: "2026-08-01T00:00:00.000Z" },
      history: { createdDate: "2026-07-01T00:00:00.000Z" },
      ancestors: [{ id: "1", title: "Root" }],
      body: { storage: { value: "<p>hello</p>" } },
    }));
  });

  try {
    const out = await handleToolCall(
      "get_confluence_page",
      { pageId: "77" },
      makeCtx(mock.baseUrl, { cacheDir, textContentCompat: true })
    );
    assert.equal(out.isError, undefined);
    assert.equal(out.content.length, 1);
    assert.equal(out.content[0].type, "text");
    assert.deepEqual(JSON.parse(out.content[0].text), out.structuredContent);
    assert.ok(out.structuredContent, "structuredContent must still be present with compat enabled");
    validateAgainstOutputSchema("get_confluence_page", out.structuredContent);
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("textContentCompat=true: error result shape is unchanged (isError, no structuredContent)", async () => {
  const out = await handleToolCall(
    "get_confluence_page",
    {},
    makeCtx("http://127.0.0.1:1", { textContentCompat: true })
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(out.content.length, 1);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("missing pageId and pageUrl for list_confluence_child_pages is rejected as InvalidParams", async () => {
  const out = await handleToolCall("list_confluence_child_pages", {}, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path list_confluence_child_pages structuredContent satisfies its output schema", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [{
        id: "100",
        title: "Child A",
        type: "page",
        status: "current",
        space: { key: "DOC" },
        version: { number: 1 },
        extensions: { position: 1 },
        _links: { webui: "/pages/viewpage.action?pageId=100" },
      }],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_child_pages", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("list_confluence_child_pages", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("missing pageId and pageUrl for list_confluence_page_labels is rejected as InvalidParams", async () => {
  const out = await handleToolCall("list_confluence_page_labels", {}, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path list_confluence_page_labels structuredContent satisfies its output schema", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: [{ id: "1", name: "alpha", prefix: "global" }] }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_labels", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("list_confluence_page_labels", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("missing labels for add_confluence_page_labels is rejected as InvalidParams", async () => {
  const out = await handleToolCall("add_confluence_page_labels", { pageId: "42" }, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path add_confluence_page_labels structuredContent satisfies its output schema", async () => {
  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    if (req.method === "POST") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [{ id: "1", name: "alpha", prefix: "global" }] }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "add_confluence_page_labels",
      { pageId: "42", labels: "alpha" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("add_confluence_page_labels", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("missing labels for remove_confluence_page_labels is rejected as InvalidParams", async () => {
  const out = await handleToolCall("remove_confluence_page_labels", { pageId: "42" }, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path remove_confluence_page_labels structuredContent satisfies its output schema", async () => {
  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [{ id: "1", name: "alpha", prefix: "global" }] }));
      return;
    }
    if (req.method === "DELETE") {
      res.statusCode = 204;
      res.end("");
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "remove_confluence_page_labels",
      { pageId: "42", labels: "alpha" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("remove_confluence_page_labels", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("missing bodyFile for update_confluence_page is rejected as InvalidParams", async () => {
  const out = await handleToolCall(
    "update_confluence_page",
    { pageId: "1", expectedVersion: 1 },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path update_confluence_page structuredContent satisfies its output schema", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-update-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p>new body</p>", "utf8");

  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        status: "current",
        title: "Doc",
        space: { key: "DOC" },
        version: { number: 5 },
        body: { storage: { value: "<p>old</p>" } },
      }));
      return;
    }
    if (req.method === "PUT") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        status: "current",
        title: "Doc",
        space: { key: "DOC" },
        version: { number: 6, minorEdit: false, message: "sync", when: "2026-08-01T00:00:00.000Z" },
        _links: { webui: "/pages/viewpage.action?pageId=1" },
      }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "update_confluence_page",
      { pageId: "1", bodyFile, expectedVersion: 5, versionComment: "sync" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("update_confluence_page", out.structuredContent);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("missing expectedVersion for move_confluence_page is rejected as InvalidParams", async () => {
  const out = await handleToolCall(
    "move_confluence_page",
    { pageId: "1", newParentPageId: "2" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path move_confluence_page structuredContent satisfies its output schema", async () => {
  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        title: "Doc",
        space: { key: "DOC" },
        version: { number: 3 },
        body: { storage: { value: "<p>old</p>" } },
      }));
      return;
    }
    if (req.method === "PUT") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        status: "current",
        title: "Doc",
        version: { number: 4 },
        ancestors: [{ id: "9", title: "New Parent" }],
        _links: { webui: "/pages/viewpage.action?pageId=1" },
      }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "move_confluence_page",
      { pageId: "1", newParentPageId: "9", expectedVersion: 3 },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("move_confluence_page", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("missing title for create_confluence_page is rejected as InvalidParams", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-create-invalid-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p></p>", "utf8");
  try {
    const out = await handleToolCall(
      "create_confluence_page",
      { parentPageId: "1", bodyFile },
      makeCtx("http://127.0.0.1:1")
    );
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "InvalidParams");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("list_confluence_pages: only spaceKey without a limiting filter is rejected as InvalidParams", async () => {
  const out = await handleToolCall("list_confluence_pages", { spaceKey: "DOCS" }, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("list_confluence_pages: parentId and ancestorId together are rejected as InvalidParams", async () => {
  const out = await handleToolCall(
    "list_confluence_pages",
    { spaceKey: "DOCS", parentId: "1", ancestorId: "2" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("list_confluence_pages: modifiedFrom >= modifiedTo is rejected as InvalidParams", async () => {
  const out = await handleToolCall(
    "list_confluence_pages",
    { spaceKey: "DOCS", modifiedFrom: "2026-08-01T00:00:00Z", modifiedTo: "2026-08-01T00:00:00Z" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("list_confluence_pages: a lone date bound that Date cannot parse (leap second) is rejected as InvalidParams, not sent upstream", async () => {
  // Ajv's `format: date-time` accepts an RFC 3339 leap second, but `new Date` cannot parse it;
  // without per-bound validation this would become a garbage "NaN-NaN-NaN NaN:NaN" CQL literal.
  const out = await handleToolCall(
    "list_confluence_pages",
    { spaceKey: "DOCS", modifiedFrom: "2026-06-30T23:59:60Z" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("list_confluence_pages: raw cql is rejected as an unknown field (InvalidParams)", async () => {
  const out = await handleToolCall(
    "list_confluence_pages",
    { spaceKey: "DOCS", label: "x", cql: 'space = "DOCS"' },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("list_confluence_pages: client-supplied expand is rejected as an unknown field (InvalidParams)", async () => {
  const out = await handleToolCall(
    "list_confluence_pages",
    { spaceKey: "DOCS", label: "x", expand: "body.storage" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("list_confluence_pages: the renamed-away limit field is rejected as an unknown field (InvalidParams)", async () => {
  const out = await handleToolCall(
    "list_confluence_pages",
    { spaceKey: "DOCS", label: "x", limit: 10 },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path list_confluence_pages structuredContent satisfies its output schema", async () => {
  let requestCount = 0;
  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/search");
    assert.equal(url.searchParams.get("cql"), 'type = page AND space = "DOCS" AND label = "release-1-1"');
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [{
        id: "100",
        title: "Release Notes",
        type: "page",
        status: "current",
        space: { key: "DOCS", name: "Documentation" },
        version: { number: 3, when: "2026-08-01T00:00:00.000Z" },
        history: { createdDate: "2026-07-01T00:00:00.000Z" },
        _links: { webui: "/pages/viewpage.action?pageId=100" },
      }],
    }));
  });

  try {
    const out = await handleToolCall(
      "list_confluence_pages",
      { spaceKey: "DOCS", label: "release-1-1" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    assert.equal(out.structuredContent.spaceKey, "DOCS");
    assert.equal(out.structuredContent.pageCount, 1);
    validateAgainstOutputSchema("list_confluence_pages", out.structuredContent);
    assert.equal(requestCount, 1);
  } finally {
    await mock.close();
  }
});

test("happy-path create_confluence_page structuredContent satisfies its output schema", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-create-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p>created body</p>", "utf8");

  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "987",
        type: "page",
        title: "Parent",
        space: { key: "DOC" },
        version: { number: 1 },
      }));
      return;
    }
    if (req.method === "POST" && new URL(req.url, "http://127.0.0.1").pathname === "/rest/api/content") {
      res.statusCode = 201;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "111",
        title: "Child",
        type: "page",
        status: "current",
        space: { key: "DOC", name: "Documentation" },
        version: { number: 1 },
        ancestors: [{ id: "987", title: "Parent" }],
        _links: { webui: "/pages/viewpage.action?pageId=111" },
      }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "create_confluence_page",
      { parentPageId: "987", title: "Child", bodyFile },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    validateAgainstOutputSchema("create_confluence_page", out.structuredContent);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("missing pageId and pageUrl for list_confluence_page_attachments is rejected as InvalidParams", async () => {
  const out = await handleToolCall("list_confluence_page_attachments", {}, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("happy-path list_confluence_page_attachments structuredContent satisfies its output schema", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/42/child/attachment");
    assert.equal(url.searchParams.get("expand"), "history,version");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [{
        id: "900",
        title: "diagram.png",
        metadata: { mediaType: "image/png" },
        extensions: { fileSize: 1024 },
        version: { number: 3, when: "2026-08-01T00:00:00.000Z" },
        history: { createdDate: "2026-07-01T00:00:00.000Z" },
      }],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_attachments", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    assert.equal(out.structuredContent.pageId, "42");
    assert.equal(out.structuredContent.attachmentCount, 1);
    validateAgainstOutputSchema("list_confluence_page_attachments", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("list_confluence_page_attachments returns attachmentCount 0 for a page without attachments", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: [] }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_attachments", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.attachmentCount, 0);
    assert.deepEqual(out.structuredContent.attachments, []);
    validateAgainstOutputSchema("list_confluence_page_attachments", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("list_confluence_page_attachments never returns more than the exact hard cap of 100 (no overshoot)", async () => {
  let requestCount = 0;
  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    const results = Array.from({ length: limit }, (_, i) => ({
      id: String(start + i + 1),
      title: `file-${start + i + 1}.txt`,
      metadata: { mediaType: "text/plain" },
      extensions: { fileSize: 10 },
      version: { number: 1, when: "2026-08-01T00:00:00.000Z" },
      history: { createdDate: "2026-07-01T00:00:00.000Z" },
    }));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_attachments", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.attachmentCount, 100, "must return exactly the hard cap, never more");
    assert.equal(out.structuredContent.attachments.length, 100);
    assert.equal(requestCount, 1, "must stop requesting once the hard cap is reached");
    validateAgainstOutputSchema("list_confluence_page_attachments", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("list_confluence_page_attachments omits optional metadata fields that Confluence did not return, without failing", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [{
        id: "900",
        // history/version present so the id-based follow-up fetch is not triggered;
        // title, metadata.mediaType and extensions.fileSize are missing (truncated REST response).
        version: { number: 3, when: "2026-08-01T00:00:00.000Z" },
        history: { createdDate: "2026-07-01T00:00:00.000Z" },
      }],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_attachments", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.attachmentCount, 1);
    const [attachment] = out.structuredContent.attachments;
    assert.equal(attachment.attachmentId, "900");
    assert.equal(attachment.version, 3);
    for (const key of ["filename", "mediaType", "fileSize"]) {
      assert.equal(key in attachment, false, `${key} must be omitted, not stubbed, when Confluence does not return it`);
    }
    validateAgainstOutputSchema("list_confluence_page_attachments", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("list_confluence_page_attachments drops a result item that has no REST id, without failing the whole list", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        { title: "No id" },
        {
          id: "901",
          title: "Has id",
          metadata: { mediaType: "text/plain" },
          extensions: { fileSize: 10 },
          version: { number: 1, when: "2026-08-01T00:00:00.000Z" },
          history: { createdDate: "2026-07-01T00:00:00.000Z" },
        },
      ],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_attachments", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.attachmentCount, 1);
    assert.deepEqual(out.structuredContent.attachments.map((a) => a.attachmentId), ["901"]);
    validateAgainstOutputSchema("list_confluence_page_attachments", out.structuredContent);
  } finally {
    await mock.close();
  }
});

test("missing filePath for upload_confluence_page_attachment is rejected as InvalidParams", async () => {
  const out = await handleToolCall(
    "upload_confluence_page_attachment",
    { pageId: "42" },
    makeCtx("http://127.0.0.1:1")
  );
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("upload_confluence_page_attachment reports a missing local file as FileError before contacting Confluence", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-upload-missing-"));
  const filePath = path.join(tmpDir, "missing.txt");
  try {
    const out = await handleToolCall(
      "upload_confluence_page_attachment",
      { pageId: "42", filePath },
      makeCtx("http://127.0.0.1:1")
    );
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "FileError");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("upload_confluence_page_attachment rejects a file over CONFLUENCE_ATTACHMENT_MAX_BYTES before contacting Confluence", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-upload-toolarge-"));
  const filePath = path.join(tmpDir, "big.bin");
  fs.writeFileSync(filePath, Buffer.alloc(2048, 7));
  let requestCount = 0;
  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "upload_confluence_page_attachment",
      { pageId: "42", filePath },
      makeCtx(mock.baseUrl, { attachmentMaxBytes: 1024 })
    );
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "InvalidParams");
    assert.equal(requestCount, 0, "Confluence must not be contacted when the file exceeds the byte limit");
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("upload_confluence_page_attachment creates a new attachment when no filename match exists", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-upload-create-"));
  const filePath = path.join(tmpDir, "report.txt");
  fs.writeFileSync(filePath, "report contents", "utf8");

  let sawCreatePost = false;
  const mock = await startMockServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/rest/api/content/42/child/attachment") {
      assert.equal(url.searchParams.get("filename"), "report.txt");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/rest/api/content/42/child/attachment") {
      sawCreatePost = true;
      assert.equal(req.headers["x-atlassian-token"], "no-check");
      assert.match(req.headers["content-type"] ?? "", /^multipart\/form-data; boundary=/);
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.match(body, /name="file"; filename="report\.txt"/);
      res.statusCode = 201;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        results: [{
          id: "700",
          title: "report.txt",
          metadata: { mediaType: "text/plain" },
          extensions: { fileSize: 16 },
          version: { number: 1, when: "2026-08-01T00:00:00.000Z" },
          history: { createdDate: "2026-08-01T00:00:00.000Z" },
        }],
      }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "upload_confluence_page_attachment",
      { pageId: "42", filePath },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    assert.equal(sawCreatePost, true, "must POST to the create endpoint, not /data");
    assert.equal(out.structuredContent.attachment.attachmentId, "700");
    validateAgainstOutputSchema("upload_confluence_page_attachment", out.structuredContent);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("upload_confluence_page_attachment fails with UpstreamError when the Confluence response is missing id", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-upload-noid-"));
  const filePath = path.join(tmpDir, "report.txt");
  fs.writeFileSync(filePath, "report contents", "utf8");

  const mock = await startMockServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/rest/api/content/42/child/attachment") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [] }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/rest/api/content/42/child/attachment") {
      res.statusCode = 201;
      res.setHeader("content-type", "application/json");
      // Confluence response is missing "id" (critical, unaddressable attachment record).
      res.end(JSON.stringify({ results: [{ title: "report.txt" }] }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "upload_confluence_page_attachment",
      { pageId: "42", filePath },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "UpstreamError");
    assert.match(payload.error.message, /id/i);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("upload_confluence_page_attachment uploads a new version when exactly one filename match exists", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-upload-version-"));
  const filePath = path.join(tmpDir, "report.txt");
  fs.writeFileSync(filePath, "updated contents", "utf8");

  let sawDataPost = false;
  const mock = await startMockServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/rest/api/content/42/child/attachment") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        results: [{
          id: "700",
          title: "report.txt",
          metadata: { mediaType: "text/plain" },
          extensions: { fileSize: 10 },
          version: { number: 1, when: "2026-07-01T00:00:00.000Z" },
          history: { createdDate: "2026-06-01T00:00:00.000Z" },
        }],
      }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/rest/api/content/42/child/attachment/700/data") {
      sawDataPost = true;
      assert.equal(req.headers["x-atlassian-token"], "no-check");
      let body = "";
      for await (const chunk of req) body += chunk;
      assert.match(body, /name="file"; filename="report\.txt"/);
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      // The /data endpoint responds with a bare attachment object, no `results` wrapper.
      res.end(JSON.stringify({
        id: "700",
        title: "report.txt",
        metadata: { mediaType: "text/plain" },
        extensions: { fileSize: 17 },
        version: { number: 2, when: "2026-08-01T00:00:00.000Z" },
        history: { createdDate: "2026-06-01T00:00:00.000Z" },
      }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall(
      "upload_confluence_page_attachment",
      { pageId: "42", filePath },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.equal(sawDataPost, true, "must POST to the /data new-version endpoint, not create");
    assert.equal(out.structuredContent.attachment.attachmentId, "700");
    assert.equal(out.structuredContent.attachment.version, 2);
    validateAgainstOutputSchema("upload_confluence_page_attachment", out.structuredContent);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("upload_confluence_page_attachment rejects ambiguous filename matches with UpstreamError, not the first match", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-dispatch-upload-ambiguous-"));
  const filePath = path.join(tmpDir, "dup.txt");
  fs.writeFileSync(filePath, "contents", "utf8");

  let sawWrite = false;
  const mock = await startMockServer((req, res) => {
    if (req.method !== "GET") sawWrite = true;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        { id: "1", title: "dup.txt" },
        { id: "2", title: "dup.txt" },
      ],
    }));
  });

  try {
    const out = await handleToolCall(
      "upload_confluence_page_attachment",
      { pageId: "42", filePath },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "UpstreamError");
    assert.equal(sawWrite, false, "must not upload when the existing filename match is ambiguous");
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("a genuine network failure (unreachable host) surfaces as UpstreamError with a meaningful message", async () => {
  const out = await handleToolCall("get_confluence_page", { pageId: "42" }, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  const payload = readErrorPayload(out);
  assert.equal(payload.error.code, "UpstreamError");
  assert.ok(payload.error.message.length > 0, "message must not be empty");
  assert.doesNotMatch(payload.error.message, /^\s*$/);
});

test("a non-network bug thrown by a handler's dependency surfaces as InternalError, not UpstreamError", async () => {
  const ctx = makeCtx("http://127.0.0.1:1");
  ctx.resolveDeps.fetchPageJsonByDisplay = async () => {
    // Simulates a programming bug unrelated to the network (e.g. a TypeError from our own
    // code), which must never be mislabeled as an upstream Confluence failure.
    throw new TypeError("boom: simulated bug unrelated to the network");
  };

  const out = await handleToolCall("get_confluence_page", { pageUrl: "/display/DOCS/Some+Page" }, ctx);
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  const payload = readErrorPayload(out);
  assert.equal(payload.error.code, "InternalError");
  assert.match(payload.error.message, /boom/);
});
