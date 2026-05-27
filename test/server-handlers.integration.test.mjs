import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { handleToolCall } from "../dist/src/handlers/dispatch.js";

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
      defaultPageId: "",
      cacheDir: options.cacheDir ?? path.join(os.tmpdir(), "mcp-confluence-handler-tests"),
    },
    resolveDeps: {
      fetchPageJsonByDisplay: async () => ({ status: 200, text: "", results: [] }),
      textContent: (text) => ({ content: [{ type: "text", text }] }),
      formatPageToolText: () => "",
    },
  };
}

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
      newContentFile: bodyFile,
      expectedVersion: 4,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /Version mismatch/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("get_confluence_page returns BodyFile metadata and writes cache file", async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-get-cache-"));
  const mock = await startMockServer((req, res) => {
    assert.equal(req.method, "GET");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({
      id: "10",
      title: "Read page",
      space: { key: "DOC" },
      version: { number: 2 },
      body: { storage: { value: "<p>read body</p>" } },
    }));
  });

  try {
    const out = await handleToolCall("get_confluence_page", { pageId: "10" }, makeCtx(mock.baseUrl, { cacheDir }));
    assert.equal(out.isError, undefined);
    const text = out.content[0].text;
    assert.match(text, /BodyFile:/);
    const bodyFileLine = text.split("\n").find((line) => line.startsWith("BodyFile: "));
    assert.ok(bodyFileLine, "BodyFile line should be present");
    const bodyFile = bodyFileLine.slice("BodyFile: ".length).trim();
    assert.equal(fs.existsSync(bodyFile), true);
    assert.equal(fs.readFileSync(bodyFile, "utf8"), "<p>read body</p>");
  } finally {
    await mock.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test("list_confluence_child_pages returns formatted list from paginated API", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const batch = start === 0
      ? [{ id: "100", title: "Child A", space: { key: "DOC" }, _links: { webui: "/pages/viewpage.action?pageId=100" } }]
      : [];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: batch }));
  });

  try {
    const out = await handleToolCall("list_confluence_child_pages", { pageId: "42", limit: 1 }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    const text = out.content[0].text;
    assert.match(text, /Parent pageId: 42/);
    assert.match(text, /Child count: 1/);
    assert.match(text, /Child A/);
  } finally {
    await mock.close();
  }
});

test("labels handlers list/add/remove work with idempotent output", async () => {
  let addCalled = false;
  let removeCalled = false;
  const mock = await startMockServer(async (req, res) => {
    if (req.method === "GET") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: [{ name: "alpha", prefix: "global" }] }));
      return;
    }
    if (req.method === "POST") {
      addCalled = true;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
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
    assert.match(listed.content[0].text, /Label count: 1/);

    const added = await handleToolCall("add_confluence_page_labels", { pageId: "42", labels: ["alpha", "beta"] }, makeCtx(mock.baseUrl));
    assert.equal(added.isError, undefined);
    assert.match(added.content[0].text, /Added: beta/);
    assert.equal(addCalled, true);

    const removed = await handleToolCall("remove_confluence_page_labels", { pageId: "42", labels: ["alpha", "beta"] }, makeCtx(mock.baseUrl));
    assert.equal(removed.isError, undefined);
    assert.match(removed.content[0].text, /Removed: alpha/);
    assert.equal(removeCalled, true);
  } finally {
    await mock.close();
  }
});

test("update_confluence_page sends expected write payload on success", async () => {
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
      res.end(JSON.stringify({ _links: { webui: "/pages/viewpage.action?pageId=1" } }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("update_confluence_page", {
      pageId: "1",
      newContentFile: bodyFile,
      expectedVersion: 5,
      versionComment: "sync",
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.match(out.content[0].text, /Successfully updated page to version 6/);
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
    assert.match(out.content[0].text, /Version mismatch/);
    assert.equal(putCalled, false);
  } finally {
    await mock.close();
  }
});

test("create_confluence_page resolves parent and sends expected create payload", async () => {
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
    if (req.method === "POST" && req.url === "/rest/api/content") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      seenCreateBody = JSON.parse(raw);
      res.statusCode = 201;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "111", title: "Child", _links: { webui: "/pages/viewpage.action?pageId=111" } }));
      return;
    }
    res.statusCode = 500;
    res.end("");
  });

  try {
    const out = await handleToolCall("create_confluence_page", {
      parentPageId: "987",
      title: "Child",
      bodyStorageFile: bodyFile,
    }, makeCtx(mock.baseUrl));
    assert.equal(out.isError, undefined);
    assert.match(out.content[0].text, /Successfully created page/);
    assert.equal(seenCreateBody.ancestors[0].id, "987");
    assert.equal(seenCreateBody.space.key, "DOC");
    assert.equal(seenCreateBody.body.storage.value, "<p>created body</p>");
  } finally {
    await mock.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
