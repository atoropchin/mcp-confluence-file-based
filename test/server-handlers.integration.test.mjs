import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { handleToolCall } from "../dist/src/handlers/dispatch.js";
import { loadToolDescriptors } from "../dist/src/tools.js";
import { compileToolValidators } from "../dist/src/validation.js";
import { readErrorPayload } from "./helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const toolValidators = compileToolValidators(loadToolDescriptors(path.join(packageRoot, "tools")));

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

function makeCtx(baseUrl, options = {}) {
  return {
    cfg: {
      baseUrl,
      pat: "PAT",
      insecureTls: false,
      cacheDir: options.cacheDir ?? path.join(os.tmpdir(), "mcp-confluence-handler-tests"),
      bodyFileMaxBytes: options.bodyFileMaxBytes ?? 0,
      maxTotalPages: options.maxTotalPages ?? 5000,
    },
    resolveDeps: {
      fetchPageJsonByDisplay: async () => ({ status: 200, text: "", results: [] }),
    },
    validators: toolValidators,
  };
}

test("page-target tools reject a missing target before calling Confluence", async () => {
  let resolveCalled = false;
  const ctx = makeCtx("http://127.0.0.1:1");
  ctx.resolveDeps.fetchPageJsonByDisplay = async () => {
    resolveCalled = true;
    return { status: 200, text: "", results: [] };
  };

  const out = await handleToolCall("get_confluence_page", {}, ctx);
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
  assert.equal(resolveCalled, false);
});

test("pageId takes precedence when pageId and pageUrl are both provided", async () => {
  let resolveCalled = false;
  const mock = await startMockServer((req, res) => {
    assert.match(req.url, /^\/rest\/api\/content\/10\?/);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "10",
      type: "page",
      status: "current",
      title: "By ID",
      space: { key: "DOC", name: "Documentation" },
      version: { number: 1, minorEdit: false, message: "", when: "2026-08-01T00:00:00.000Z" },
      history: { createdDate: "2026-07-01T00:00:00.000Z" },
      ancestors: [],
      body: { storage: { value: "<p>body</p>" } },
    }));
  });
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-id-priority-"));

  try {
    const ctx = makeCtx(mock.baseUrl, { cacheDir });
    ctx.resolveDeps.fetchPageJsonByDisplay = async () => {
      resolveCalled = true;
      return { status: 200, text: "", results: [{ id: "99" }] };
    };
    const out = await handleToolCall("get_confluence_page", {
      pageId: "10",
      pageUrl: "/display/DOC/By+URL",
    }, ctx);
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    assert.equal(out.structuredContent.pageId, "10");
    assert.equal(resolveCalled, false);
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("get_confluence_page returns page metadata as structuredContent and writes body to a cache file", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-get-cache-"));
  const mock = await startMockServer((req, res) => {
    assert.equal(req.method, "GET");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "10",
      type: "page",
      status: "current",
      title: "Read page",
      space: { key: "DOC", name: "Documentation" },
      version: { number: 2, minorEdit: true, message: "sync", when: "2026-08-01T00:00:00.000Z" },
      history: { createdDate: "2026-07-01T00:00:00.000Z" },
      ancestors: [{ id: "1", title: "Root" }],
      body: { storage: { value: "<p>read body</p>" } },
    }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "10" }, makeCtx(mock.baseUrl, { cacheDir }));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "10");
    assert.equal(sc.version, 2);
    assert.equal(sc.title, "Read page");
    assert.equal(sc.type, "page");
    assert.equal(sc.status, "current");
    assert.equal(sc.spaceKey, "DOC");
    assert.equal(sc.spaceName, "Documentation");
    assert.equal(sc.versionMinorEdit, true);
    assert.equal(sc.versionMessage, "sync");
    assert.equal(sc.versionWhen, "2026-08-01T00:00:00.000Z");
    assert.equal(sc.createdDate, "2026-07-01T00:00:00.000Z");
    assert.deepEqual(sc.ancestors, [{ pageId: "1", title: "Root" }]);
    assert.equal(fs.existsSync(sc.bodyFile), true);
    assert.equal(fs.readFileSync(sc.bodyFile, "utf8"), "<p>read body</p>");
    assert.equal(sc.bodyBytes, Buffer.byteLength("<p>read body</p>", "utf8"));
    assert.match(sc.bodySha256, /^[0-9a-f]{64}$/);
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("get_confluence_page omits optional metadata fields that Confluence did not return, without failing", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-get-cache-partial-"));
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "10",
      type: "page",
      status: "current",
      title: "Partial page",
      space: { key: "DOC", name: "Documentation" },
      // version.when intentionally omitted (truncated REST response).
      version: { number: 2, minorEdit: true, message: "sync" },
      // history present but createdDate intentionally omitted.
      history: {},
      ancestors: [{ id: "1", title: "Root" }],
      body: { storage: { value: "<p>partial body</p>" } },
    }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "10" }, makeCtx(mock.baseUrl, { cacheDir }));
    assert.equal(out.isError, undefined);
    const sc = out.structuredContent;
    assert.equal("versionWhen" in sc, false, "versionWhen must be omitted, not stubbed, when Confluence does not return it");
    assert.equal("createdDate" in sc, false, "createdDate must be omitted, not stubbed, when Confluence does not return it");
    // Everything else the mock did provide is still present and untouched.
    assert.equal(sc.pageId, "10");
    assert.equal(sc.version, 2);
    assert.equal(sc.title, "Partial page");
    assert.equal(sc.type, "page");
    assert.equal(sc.status, "current");
    assert.equal(sc.spaceKey, "DOC");
    assert.equal(sc.spaceName, "Documentation");
    assert.equal(sc.versionMinorEdit, true);
    assert.equal(sc.versionMessage, "sync");
    assert.deepEqual(sc.ancestors, [{ pageId: "1", title: "Root" }]);
    assert.equal(fs.readFileSync(sc.bodyFile, "utf8"), "<p>partial body</p>");
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("get_confluence_page omits versionWhen/createdDate when Confluence returns them as empty strings", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-get-cache-emptydates-"));
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "10",
      type: "page",
      status: "current",
      title: "Empty dates page",
      space: { key: "DOC", name: "Documentation" },
      version: { number: 2, minorEdit: true, message: "sync", when: "" },
      history: { createdDate: "" },
      ancestors: [],
      body: { storage: { value: "<p>body</p>" } },
    }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "10" }, makeCtx(mock.baseUrl, { cacheDir }));
    assert.equal(out.isError, undefined);
    const sc = out.structuredContent;
    assert.equal("versionWhen" in sc, false, "versionWhen must be omitted, not passed through, when Confluence returns an empty string");
    assert.equal("createdDate" in sc, false, "createdDate must be omitted, not passed through, when Confluence returns an empty string");
    assert.equal(sc.pageId, "10");
    assert.equal(sc.version, 2);
    assert.equal(sc.versionMessage, "sync");
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("get_confluence_page fails with UpstreamError when Confluence response has no version, and does not cache the body", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-get-cache-noversion-"));
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "10",
      type: "page",
      status: "current",
      title: "No version page",
      space: { key: "DOC", name: "Documentation" },
      // version omitted entirely.
      history: { createdDate: "2026-07-01T00:00:00.000Z" },
      ancestors: [],
      body: { storage: { value: "<p>should not be cached</p>" } },
    }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "10" }, makeCtx(mock.baseUrl, { cacheDir }));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "UpstreamError");
    assert.match(payload.error.message, /version/i);

    const cachedFiles = fs.readdirSync(cacheDir).filter((name) => name.endsWith(".xhtml"));
    assert.deepEqual(cachedFiles, [], "page body must not be written to the cache when a critical field is missing");
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("get_confluence_page fails with UpstreamError when Confluence responds 404 Not Found", async () => {
  const mock = await startMockServer((req, res) => {
    res.statusCode = 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ statusCode: 404, message: "No content found with id: 999" }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "999" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "UpstreamError");
    assert.match(payload.error.message, /HTTP 404/);
  } finally {
    await mock.close();
  }
});

test("list_confluence_child_pages returns structuredContent from paginated API", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const batch = start === 0
      ? [{
          id: "100",
          title: "Child A",
          type: "page",
          status: "current",
          space: { key: "DOC" },
          version: { number: 3 },
          extensions: { position: 4 },
          _links: { webui: "/pages/viewpage.action?pageId=100" },
        }]
      : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: batch }));
  });

  try {
    const out = await handleToolCall("list_confluence_child_pages", { pageId: "42", pageSize: 1 }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    const sc = out.structuredContent;
    assert.equal(sc.parentPageId, "42");
    assert.equal(sc.childCount, 1);
    assert.deepEqual(sc.children, [{
      pageId: "100",
      title: "Child A",
      spaceKey: "DOC",
      type: "page",
      status: "current",
      position: 4,
      version: 3,
      url: `${mock.baseUrl}/pages/viewpage.action?pageId=100`,
    }]);
  } finally {
    await mock.close();
  }
});

test("list_confluence_child_pages omits position (not 0) when extensions.position is missing or non-numeric", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        { id: "100", title: "No position", type: "page", status: "current", space: { key: "DOC" }, version: { number: 1 } },
        { id: "101", title: "Bad position", type: "page", status: "current", space: { key: "DOC" }, version: { number: 1 }, extensions: { position: "none" } },
      ],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_child_pages", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    for (const child of out.structuredContent.children) {
      assert.equal("position" in child, false, "position must be omitted, not stubbed to 0, when Confluence does not return a numeric value");
    }
  } finally {
    await mock.close();
  }
});

test("list_confluence_child_pages omits optional metadata fields that Confluence did not return, without failing", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        // Only id is guaranteed; every other field is missing (truncated REST response).
        { id: "200" },
      ],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_child_pages", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.childCount, 1);
    const [child] = out.structuredContent.children;
    assert.equal(child.pageId, "200");
    assert.equal(child.url, `${mock.baseUrl}/pages/viewpage.action?pageId=200`);
    for (const key of ["title", "spaceKey", "type", "status", "position", "version"]) {
      assert.equal(key in child, false, `${key} must be omitted, not stubbed, when Confluence does not return it`);
    }
  } finally {
    await mock.close();
  }
});

test("list_confluence_child_pages drops a result item that has no REST id, without failing the whole list", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        { title: "No id", type: "page", status: "current", space: { key: "DOC" }, version: { number: 1 } },
        { id: "300", title: "Has id", type: "page", status: "current", space: { key: "DOC" }, version: { number: 1 } },
      ],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_child_pages", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.childCount, 1);
    assert.deepEqual(out.structuredContent.children.map((c) => c.pageId), ["300"]);
  } finally {
    await mock.close();
  }
});

test("list_confluence_pages omits optional metadata fields that Confluence did not return, without failing", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        // Only id is guaranteed; every other field is missing or empty (truncated REST response).
        { id: "500", version: { when: "" }, history: {} },
      ],
    }));
  });

  try {
    const out = await handleToolCall(
      "list_confluence_pages",
      { spaceKey: "DOCS", label: "release" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.pageCount, 1);
    const [page] = out.structuredContent.pages;
    assert.equal(page.pageId, "500");
    assert.equal(page.url, `${mock.baseUrl}/pages/viewpage.action?pageId=500`);
    for (const key of ["title", "type", "status", "spaceKey", "spaceName", "version", "versionWhen", "createdDate"]) {
      assert.equal(key in page, false, `${key} must be omitted, not stubbed, when Confluence does not return it`);
    }
  } finally {
    await mock.close();
  }
});

test("list_confluence_pages drops a result item that has no REST id, without failing the whole list", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        { title: "No id", type: "page", status: "current", space: { key: "DOCS" }, version: { number: 1 } },
        {
          id: "600",
          title: "Has id",
          type: "page",
          status: "current",
          space: { key: "DOCS" },
          version: { number: 1 },
        },
      ],
    }));
  });

  try {
    const out = await handleToolCall(
      "list_confluence_pages",
      { spaceKey: "DOCS", label: "release" },
      makeCtx(mock.baseUrl)
    );
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.pageCount, 1);
    assert.deepEqual(out.structuredContent.pages.map((p) => p.pageId), ["600"]);
  } finally {
    await mock.close();
  }
});

test("labels handlers list/add/remove return structuredContent with idempotent diffs", async () => {
  let addCalled = false;
  let removeCalled = false;
  let getCallCount = 0;
  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      getCallCount += 1;
      res.setHeader("content-type", "application/json");
      const afterAdd = getCallCount >= 3;
      const labels = afterAdd
        ? [{ id: "1", name: "alpha", prefix: "global" }, { id: "2", name: "beta", prefix: "global" }]
        : [{ id: "1", name: "alpha", prefix: "global" }];
      res.end(JSON.stringify({ results: labels }));
      return;
    }
    if (req.method === "POST") {
      addCalled = true;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [{ id: "2", name: "beta", prefix: "global" }] }));
      return;
    }
    if (req.method === "DELETE") {
      removeCalled = true;
      res.statusCode = 204;
      res.end("");
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const listed = await handleToolCall("list_confluence_page_labels", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(listed.isError, undefined);
    assert.deepEqual(listed.content, []);
    assert.equal(listed.structuredContent.labelCount, 1);
    assert.deepEqual(listed.structuredContent.labels, [{ labelId: "1", name: "alpha", prefix: "global" }]);

    const added = await handleToolCall("add_confluence_page_labels", { pageId: "42", labels: ["alpha", "beta"] }, makeCtx(mock.baseUrl));
    assert.equal(added.isError, undefined);
    assert.deepEqual(added.structuredContent.addedLabels, ["beta"]);
    assert.deepEqual(added.structuredContent.alreadyPresentLabels, ["alpha"]);
    assert.deepEqual(added.structuredContent.createdLabels, [{ labelId: "2", name: "beta", prefix: "global" }]);
    assert.equal(added.structuredContent.labels.length, 2);
    assert.equal(addCalled, true);

    const removed = await handleToolCall("remove_confluence_page_labels", { pageId: "42", labels: ["alpha", "beta"] }, makeCtx(mock.baseUrl));
    assert.equal(removed.isError, undefined);
    assert.deepEqual(removed.structuredContent.removedLabels, ["alpha", "beta"]);
    assert.deepEqual(removed.structuredContent.alreadyAbsentLabels, []);
    assert.equal(removeCalled, true);
  } finally {
    await mock.close();
  }
});

test("list_confluence_page_labels omits optional metadata fields that Confluence did not return, without failing", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    // Only name is guaranteed; id and prefix are missing (truncated REST response).
    res.end(JSON.stringify({ results: [{ name: "alpha" }] }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_labels", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.labelCount, 1);
    const [label] = out.structuredContent.labels;
    assert.equal(label.name, "alpha");
    assert.equal("labelId" in label, false, "labelId must be omitted, not stubbed, when Confluence does not return it");
    assert.equal("prefix" in label, false, "prefix must be omitted, not defaulted to \"global\", when Confluence does not return it");
  } finally {
    await mock.close();
  }
});

test("list_confluence_page_labels drops a label item that has no usable name, without failing the whole list", async () => {
  const mock = await startMockServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      results: [
        { id: "1", prefix: "global" },
        { id: "2", name: "beta", prefix: "global" },
      ],
    }));
  });

  try {
    const out = await handleToolCall("list_confluence_page_labels", { pageId: "42" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.equal(out.structuredContent.labelCount, 1);
    assert.deepEqual(out.structuredContent.labels, [{ labelId: "2", name: "beta", prefix: "global" }]);
  } finally {
    await mock.close();
  }
});

test("remove_confluence_page_labels reports labels already removed when a later delete fails", async () => {
  let deleteCount = 0;
  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        results: [
          { id: "1", name: "alpha", prefix: "global" },
          { id: "2", name: "beta", prefix: "global" },
        ],
      }));
      return;
    }
    if (req.method === "DELETE") {
      deleteCount += 1;
      if (deleteCount === 1) {
        res.statusCode = 204;
        res.end("");
        return;
      }
      res.statusCode = 500;
      res.end("upstream failure");
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("remove_confluence_page_labels", { pageId: "42", labels: ["alpha", "beta"] }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "UpstreamError");
    assert.match(payload.error.message, /alpha/);
    assert.match(payload.error.message, /beta/);
    assert.equal(deleteCount, 2);
  } finally {
    await mock.close();
  }
});

test("update_confluence_page fails with FileError when bodyFile does not exist, without calling Confluence", async () => {
  let getCalled = false;
  let putCalled = false;
  const mock = await startMockServer((req, res) => {
    if (req.method === "GET") getCalled = true;
    if (req.method === "PUT") putCalled = true;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("update_confluence_page", {
      pageId: "1",
      bodyFile: "/nonexistent/mcp-confluence-file-based/body.xhtml",
      expectedVersion: 1,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "FileError");
    assert.match(payload.error.message, /cannot stat content file/);
    assert.equal(getCalled, false, "Confluence GET must not be reached when bodyFile is unreadable");
    assert.equal(putCalled, false, "Confluence PUT must not be reached when bodyFile is unreadable");
  } finally {
    await mock.close();
  }
});

test("update_confluence_page blocks write on expectedVersion mismatch", async () => {
  let putCalled = false;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-update-test-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p>new body</p>", "utf8");

  const mock = await startMockServer((req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        title: "Doc",
        space: { key: "DOC" },
        version: { number: 5 },
        body: { storage: { value: "<p>old</p>" } },
      }));
      return;
    }
    if (req.method === "PUT") putCalled = true;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("update_confluence_page", {
      pageId: "1",
      bodyFile,
      expectedVersion: 4,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "VersionMismatch");
    assert.match(readErrorPayload(out).error.message, /Version mismatch/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("update_confluence_page fails with UpstreamError when Confluence response has no space, and does not call PUT", async () => {
  let putCalled = false;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-update-nospace-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p>new body</p>", "utf8");

  const mock = await startMockServer((req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        title: "Doc",
        // space omitted entirely.
        version: { number: 5 },
        body: { storage: { value: "<p>old</p>" } },
      }));
      return;
    }
    if (req.method === "PUT") putCalled = true;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("update_confluence_page", {
      pageId: "1",
      bodyFile,
      expectedVersion: 5,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "UpstreamError");
    assert.match(readErrorPayload(out).error.message, /space\.key/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("update_confluence_page sends expected write payload and returns structuredContent on success", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-update-ok-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p>new body</p>", "utf8");
  let seenPutBody = null;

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
      let raw = "";
      for await (const chunk of req) raw += chunk;
      seenPutBody = JSON.parse(raw);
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
    const out = await handleToolCall("update_confluence_page", {
      pageId: "1",
      bodyFile,
      expectedVersion: 5,
      versionComment: "sync",
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "1");
    assert.equal(sc.currentVersion, 5);
    assert.equal(sc.version, 6);
    assert.equal(sc.status, "current");
    assert.equal(sc.spaceKey, "DOC");
    assert.equal(sc.link, `${mock.baseUrl}/pages/viewpage.action?pageId=1`);
    assert.equal(seenPutBody.version.number, 6);
    assert.equal(seenPutBody.body.storage.value, "<p>new body</p>");
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("move_confluence_page blocks write on expectedVersion mismatch", async () => {
  let putCalled = false;
  const mock = await startMockServer((req, res) => {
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
    if (req.method === "PUT") putCalled = true;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("move_confluence_page", {
      pageId: "1",
      newParentPageId: "9",
      expectedVersion: 2,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "VersionMismatch");
    assert.match(readErrorPayload(out).error.message, /Version mismatch/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
  }
});

test("move_confluence_page blocks write when body.storage.value is missing", async () => {
  let putCalled = false;
  const mock = await startMockServer((req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        title: "Doc",
        space: { key: "DOC" },
        version: { number: 3 },
      }));
      return;
    }
    if (req.method === "PUT") putCalled = true;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("move_confluence_page", {
      pageId: "1",
      newParentPageId: "9",
      expectedVersion: 3,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "UpstreamError");
    assert.match(readErrorPayload(out).error.message, /move aborted|cannot read body/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
  }
});

test("move_confluence_page fails with UpstreamError when Confluence response has no space, and does not call PUT", async () => {
  let putCalled = false;
  const mock = await startMockServer((req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "1",
        type: "page",
        title: "Doc",
        // space omitted entirely.
        version: { number: 3 },
        body: { storage: { value: "<p>old</p>" } },
      }));
      return;
    }
    if (req.method === "PUT") putCalled = true;
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("move_confluence_page", {
      pageId: "1",
      newParentPageId: "9",
      expectedVersion: 3,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    assert.equal(readErrorPayload(out).error.code, "UpstreamError");
    assert.match(readErrorPayload(out).error.message, /space\.key/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
  }
});

test("move_confluence_page returns structuredContent on success", async () => {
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
    const out = await handleToolCall("move_confluence_page", {
      pageId: "1",
      newParentPageId: "9",
      expectedVersion: 3,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "1");
    assert.equal(sc.newParentPageId, "9");
    assert.equal(sc.currentVersion, 3);
    assert.equal(sc.version, 4);
    assert.deepEqual(sc.ancestors, [{ pageId: "9", title: "New Parent" }]);
    assert.equal(sc.link, `${mock.baseUrl}/pages/viewpage.action?pageId=1`);
  } finally {
    await mock.close();
  }
});

test("move_confluence_page rejects identical pageId and newParentPageId", async () => {
  const out = await handleToolCall("move_confluence_page", {
    pageId: "1",
    newParentPageId: "1",
    expectedVersion: 1,
  }, makeCtx("http://127.0.0.1:1"));
  assert.equal(out.isError, true);
  assert.equal(out.structuredContent, undefined);
  assert.equal(readErrorPayload(out).error.code, "InvalidParams");
});

test("get_confluence_page redacts a large raw HTML error page instead of echoing it verbatim", async () => {
  const hugeHtmlErrorPage =
    `<html><head><title>Internal Server Error</title></head><body>` +
    `<h1>Confluence ran into an unexpected error</h1>` +
    `<p>Contact your admin at http://internal-confluence-host.corp.example:8090/admin/support and see ` +
    `https://internal-confluence-host.corp.example:8090/stacktrace for details.</p>` +
    `<pre>${"com.atlassian.confluence.InternalError: boom\n".repeat(150)}</pre>` +
    `</body></html>`;
  assert.ok(hugeHtmlErrorPage.length > 2000, "fixture HTML page should be several KB");

  const mock = await startMockServer((req, res) => {
    res.statusCode = 500;
    res.setHeader("content-type", "text/html");
    res.end(hugeHtmlErrorPage);
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "10" }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "UpstreamError");
    const message = payload.error.message;
    assert.doesNotMatch(message, /<html/i);
    assert.doesNotMatch(message, /internal-confluence-host/i);
    // publicErrorSnippet caps the redacted upstream text at 200 chars (see MAX_PUBLIC_ERROR_SNIPPET_CHARS
    // in src/confluence-api.ts); allow generous headroom for the "HTTP 500" prefix around it.
    assert.ok(message.length < 400, `expected truncated message, got ${message.length} chars`);
  } finally {
    await mock.close();
  }
});

test("create_confluence_page resolves parent and returns structuredContent on success", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-test-"));
  const bodyFile = path.join(tmpDir, "body.xhtml");
  fs.writeFileSync(bodyFile, "<p>created body</p>", "utf8");
  let seenCreateBody = null;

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
      let raw = "";
      for await (const chunk of req) raw += chunk;
      seenCreateBody = JSON.parse(raw);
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
    const out = await handleToolCall("create_confluence_page", {
      parentPageId: "987",
      title: "Child",
      bodyFile,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.deepEqual(out.content, []);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "111");
    assert.equal(sc.parentPageId, "987");
    assert.equal(sc.spaceKey, "DOC");
    assert.equal(sc.spaceName, "Documentation");
    assert.equal(sc.version, 1);
    assert.deepEqual(sc.ancestors, [{ pageId: "987", title: "Parent" }]);
    assert.equal(sc.link, `${mock.baseUrl}/pages/viewpage.action?pageId=111`);
    assert.equal(seenCreateBody.ancestors[0].id, "987");
    assert.equal(seenCreateBody.space.key, "DOC");
    assert.equal(seenCreateBody.body.storage.value, "<p>created body</p>");
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("update_confluence_page succeeds and omits optional metadata when the PUT response is truncated", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-update-truncated-"));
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
      // Simulate a Confluence DC response with no expand data: only a bare object comes back.
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("update_confluence_page", {
      pageId: "1",
      bodyFile,
      expectedVersion: 5,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "1");
    assert.equal(sc.currentVersion, 5);
    assert.equal(sc.version, 6);
    assert.equal(sc.link, `${mock.baseUrl}/pages/viewpage.action?pageId=1`);
    for (const key of ["title", "type", "status", "spaceKey", "minorEdit", "versionMessage", "versionWhen"]) {
      assert.equal(key in sc, false, `expected "${key}" to be omitted, got ${JSON.stringify(sc[key])}`);
    }
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("move_confluence_page succeeds and omits optional metadata when the PUT response is truncated", async () => {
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
      // Simulate a Confluence DC response with no expand data: only a bare object comes back.
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("move_confluence_page", {
      pageId: "1",
      newParentPageId: "9",
      expectedVersion: 3,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "1");
    assert.equal(sc.newParentPageId, "9");
    assert.equal(sc.currentVersion, 3);
    assert.equal(sc.version, 4);
    assert.equal(sc.link, `${mock.baseUrl}/pages/viewpage.action?pageId=1`);
    for (const key of ["title", "type", "status", "ancestors"]) {
      assert.equal(key in sc, false, `expected "${key}" to be omitted, got ${JSON.stringify(sc[key])}`);
    }
  } finally {
    await mock.close();
  }
});

test("create_confluence_page succeeds and omits optional metadata when the POST response is truncated", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-truncated-"));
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
      // Simulate a Confluence DC response with no expand data: only the new id comes back.
      res.statusCode = 201;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "222" }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("create_confluence_page", {
      parentPageId: "987",
      title: "Child",
      bodyFile,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    const sc = out.structuredContent;
    assert.equal(sc.pageId, "222");
    assert.equal(sc.parentPageId, "987");
    // title and spaceKey are known from validated inputs even though the create response omitted them.
    assert.equal(sc.title, "Child");
    assert.equal(sc.spaceKey, "DOC");
    assert.equal(sc.version, 1);
    assert.equal(sc.link, `${mock.baseUrl}/pages/viewpage.action?pageId=222`);
    for (const key of ["type", "status", "spaceName", "ancestors"]) {
      assert.equal(key in sc, false, `expected "${key}" to be omitted, got ${JSON.stringify(sc[key])}`);
    }
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("create_confluence_page fails with UpstreamError when Confluence create response is missing id", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-create-no-id-"));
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
      res.end(JSON.stringify({ title: "Child" }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("create_confluence_page", {
      parentPageId: "987",
      title: "Child",
      bodyFile,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.equal(out.structuredContent, undefined);
    const payload = readErrorPayload(out);
    assert.equal(payload.error.code, "UpstreamError");
    assert.match(payload.error.message, /missing id/);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
