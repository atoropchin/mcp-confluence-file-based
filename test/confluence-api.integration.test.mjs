import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  fetchPageJsonById,
  createPage,
  updatePage,
  movePage,
  fetchAllChildPages,
  fetchAllPageLabels,
  addPageLabels,
  removePageLabel,
} from "../dist/src/confluence-api.js";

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

test("fetchPageJsonById parses JSON body for 200", async () => {
  const mock = await startMockServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.match(req.url, /\/rest\/api\/content\/123/);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "123", title: "Page", version: { number: 7 }, body: { storage: { value: "<p>x</p>" } } }));
  });
  try {
    const out = await fetchPageJsonById(mock.baseUrl, "123", "PAT", false);
    assert.equal(out.status, 200);
    assert.equal(out.json.id, "123");
    assert.equal(out.json.version.number, 7);
  } finally {
    await mock.close();
  }
});

test("createPage sends storage payload and returns parsed created page", async () => {
  const mock = await startMockServer(async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/rest/api/content");
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    assert.equal(parsed.title, "Child page");
    assert.equal(parsed.space.key, "DOC");
    assert.equal(parsed.ancestors[0].id, "987");
    assert.equal(parsed.body.storage.representation, "storage");
    res.setHeader("content-type", "application/json");
    res.statusCode = 201;
    res.end(JSON.stringify({ id: "555", title: "Child page" }));
  });
  try {
    const out = await createPage(mock.baseUrl, "PAT", false, {
      title: "Child page",
      parentId: "987",
      spaceKey: "DOC",
      bodyStorage: "<p>hello</p>",
    });
    assert.equal(out.status, 201);
    assert.equal(out.json.id, "555");
  } finally {
    await mock.close();
  }
});

test("updatePage sends expected payload and returns parsed page", async () => {
  const mock = await startMockServer(async (req, res) => {
    assert.equal(req.method, "PUT");
    assert.equal(req.url, "/rest/api/content/555");
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    assert.equal(parsed.id, "555");
    assert.equal(parsed.version.number, 8);
    assert.equal(parsed.version.minorEdit, true);
    assert.equal(parsed.version.message, "sync");
    assert.equal(parsed.body.storage.value, "<p>updated</p>");
    res.setHeader("content-type", "application/json");
    res.statusCode = 200;
    res.end(JSON.stringify({ id: "555", title: "Updated" }));
  });
  try {
    const out = await updatePage(mock.baseUrl, "PAT", false, {
      pageId: "555",
      pageType: "page",
      title: "Updated",
      spaceKey: "DOC",
      bodyStorage: "<p>updated</p>",
      versionNumber: 8,
      minorEdit: true,
      versionMessage: "sync",
    });
    assert.equal(out.status, 200);
    assert.equal(out.json.id, "555");
  } finally {
    await mock.close();
  }
});

test("movePage sends expected payload and returns parsed page", async () => {
  const mock = await startMockServer(async (req, res) => {
    assert.equal(req.method, "PUT");
    assert.equal(req.url, "/rest/api/content/777");
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body);
    assert.equal(parsed.id, "777");
    assert.equal(parsed.ancestors[0].id, "42");
    assert.equal(parsed.version.number, 12);
    assert.equal(parsed.body.storage.value, "<p>body</p>");
    res.setHeader("content-type", "application/json");
    res.statusCode = 200;
    res.end(JSON.stringify({ id: "777", title: "Moved" }));
  });
  try {
    const out = await movePage(mock.baseUrl, "PAT", false, {
      pageId: "777",
      pageType: "page",
      title: "Moved",
      spaceKey: "DOC",
      bodyStorage: "<p>body</p>",
      newParentId: "42",
      versionNumber: 12,
    });
    assert.equal(out.status, 200);
    assert.equal(out.json.id, "777");
  } finally {
    await mock.close();
  }
});

test("fetchAllChildPages paginates until full list is collected", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    assert.equal(limit, 2);
    const page1 = [{ id: "1", title: "a" }, { id: "2", title: "b" }];
    const page2 = [{ id: "3", title: "c" }];
    const results = start === 0 ? page1 : page2;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results }));
  });
  try {
    const out = await fetchAllChildPages(mock.baseUrl, "42", "PAT", false, 2);
    assert.equal(out.status, 200);
    assert.equal(out.pages.length, 3);
    assert.deepEqual(out.pages.map((p) => p.id), ["1", "2", "3"]);
  } finally {
    await mock.close();
  }
});

test("fetchAllPageLabels paginates and add/remove label endpoints respond", async () => {
  let addCalled = false;
  let removeCalled = false;
  const mock = await startMockServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (req.method === "GET") {
      const start = Number(url.searchParams.get("start"));
      const labels = start === 0
        ? [{ name: "alpha", prefix: "global" }, { name: "beta", prefix: "global" }]
        : [{ name: "gamma", prefix: "global" }];
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ results: labels }));
      return;
    }
    if (req.method === "POST") {
      addCalled = true;
      let body = "";
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body);
      assert.equal(parsed[0].name, "delta");
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "DELETE") {
      removeCalled = true;
      assert.equal(url.searchParams.get("name"), "delta");
      res.statusCode = 204;
      res.end("");
      return;
    }
    res.statusCode = 500;
    res.end("");
  });
  try {
    const labels = await fetchAllPageLabels(mock.baseUrl, "42", "PAT", false, 2);
    assert.equal(labels.status, 200);
    assert.equal(labels.labels.length, 3);

    const add = await addPageLabels(mock.baseUrl, "42", "PAT", false, ["delta"]);
    assert.equal(add.status, 200);
    const rm = await removePageLabel(mock.baseUrl, "42", "PAT", false, "delta");
    assert.equal(rm.status, 204);
    assert.equal(addCalled, true);
    assert.equal(removeCalled, true);
  } finally {
    await mock.close();
  }
});
