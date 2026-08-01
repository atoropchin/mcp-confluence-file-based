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
  searchContent,
  fetchPageAttachments,
  fetchAttachmentByFilename,
  fetchAttachmentById,
  uploadAttachment,
  uploadAttachmentVersion,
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
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content");
    assert.equal(url.searchParams.get("expand"), "version,space,ancestors");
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
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/555");
    assert.equal(url.searchParams.get("expand"), "version,space,ancestors");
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
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/777");
    assert.equal(url.searchParams.get("expand"), "version,space,ancestors");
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

test("fetchAllChildPages never returns more than the exact hard cap (D5, no overshoot)", async () => {
  let requestCount = 0;
  const pageOf = (offset, count) =>
    Array.from({ length: count }, (_, i) => ({ id: String(offset + i + 1), title: `p${offset + i + 1}` }));

  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    assert.equal(limit, 50);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: pageOf(start, 50) }));
  });
  try {
    const out = await fetchAllChildPages(mock.baseUrl, "42", "PAT", false, 50, 120);
    assert.equal(out.status, 200);
    assert.equal(out.pages.length, 120, "must return exactly the hard cap, never more");
    assert.equal(requestCount, 3, "must stop requesting once the hard cap is reached");
    assert.deepEqual(out.pages.map((p) => p.id).slice(-1), ["120"]);
  } finally {
    await mock.close();
  }
});

test("searchContent paginates through cql-filtered results", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/search");
    assert.equal(url.searchParams.get("cql"), 'type = page AND space = "DOCS"');
    assert.equal(url.searchParams.get("expand"), "space,version,history");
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
    const out = await searchContent(mock.baseUrl, "PAT", false, 'type = page AND space = "DOCS"', 2, 5000);
    assert.equal(out.status, 200);
    assert.equal(out.results.length, 3);
    assert.deepEqual(out.results.map((p) => p.id), ["1", "2", "3"]);
  } finally {
    await mock.close();
  }
});

test("searchContent never returns more than the exact hard cap (D5, no overshoot)", async () => {
  let requestCount = 0;
  const pageOf = (offset, count) =>
    Array.from({ length: count }, (_, i) => ({ id: String(offset + i + 1), title: `p${offset + i + 1}` }));

  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    assert.equal(limit, 50);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: pageOf(start, 50) }));
  });
  try {
    const out = await searchContent(mock.baseUrl, "PAT", false, 'space = "DOCS"', 50, 120);
    assert.equal(out.status, 200);
    assert.equal(out.results.length, 120, "must return exactly the hard cap, never more");
    assert.equal(requestCount, 3, "must stop requesting once the hard cap is reached");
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
      res.end(JSON.stringify({ results: [{ id: "99001", name: "delta", prefix: "global" }] }));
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
    assert.deepEqual(add.createdLabels, [{ id: "99001", name: "delta", prefix: "global" }]);
    const rm = await removePageLabel(mock.baseUrl, "42", "PAT", false, "delta");
    assert.equal(rm.status, 204);
    assert.equal(addCalled, true);
    assert.equal(removeCalled, true);
  } finally {
    await mock.close();
  }
});

test("fetchPageAttachments paginates and requests history,version expand", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/42/child/attachment");
    assert.equal(url.searchParams.get("expand"), "history,version");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    assert.equal(limit, 2);
    const page1 = [{ id: "1", title: "a.txt" }, { id: "2", title: "b.txt" }];
    const page2 = [{ id: "3", title: "c.txt" }];
    const results = start === 0 ? page1 : page2;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results }));
  });
  try {
    const out = await fetchPageAttachments(mock.baseUrl, "42", "PAT", false, 2);
    assert.equal(out.status, 200);
    assert.equal(out.attachments.length, 2, "hard cap of 2 must not be exceeded");
    assert.deepEqual(out.attachments.map((a) => a.id), ["1", "2"]);
  } finally {
    await mock.close();
  }
});

test("fetchPageAttachments never returns more than the exact hard cap (D5, no overshoot)", async () => {
  let requestCount = 0;
  const pageOf = (offset, count) =>
    Array.from({ length: count }, (_, i) => ({ id: String(offset + i + 1), title: `f${offset + i + 1}.txt` }));
  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    assert.equal(limit, 100);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: pageOf(start, 100) }));
  });
  try {
    const out = await fetchPageAttachments(mock.baseUrl, "42", "PAT", false, 100);
    assert.equal(out.status, 200);
    assert.equal(out.attachments.length, 100, "must return exactly the hard cap, never more");
    assert.equal(requestCount, 1, "must stop requesting once the hard cap is reached");
  } finally {
    await mock.close();
  }
});

test("fetchAttachmentByFilename performs an exact-match filename lookup", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/42/child/attachment");
    assert.equal(url.searchParams.get("filename"), "notes.txt");
    assert.equal(url.searchParams.get("expand"), "history,version");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: [{ id: "9", title: "notes.txt" }] }));
  });
  try {
    const out = await fetchAttachmentByFilename(mock.baseUrl, "42", "notes.txt", "PAT", false);
    assert.equal(out.status, 200);
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].id, "9");
  } finally {
    await mock.close();
  }
});

test("fetchAttachmentById requests history,version expand for the follow-up GET (R3)", async () => {
  const mock = await startMockServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(url.pathname, "/rest/api/content/9");
    assert.equal(url.searchParams.get("expand"), "history,version");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "9", title: "notes.txt", version: { number: 1 } }));
  });
  try {
    const out = await fetchAttachmentById(mock.baseUrl, "9", "PAT", false);
    assert.equal(out.status, 200);
    assert.equal(out.json.id, "9");
  } finally {
    await mock.close();
  }
});

test("uploadAttachment sends multipart/form-data with X-Atlassian-Token and a file field (D8)", async () => {
  let capturedHeaders;
  let capturedBody = "";
  const mock = await startMockServer(async (req, res) => {
    capturedHeaders = req.headers;
    const url = new URL(req.url, "http://127.0.0.1");
    assert.equal(req.method, "POST");
    assert.equal(url.pathname, "/rest/api/content/42/child/attachment");
    for await (const chunk of req) capturedBody += chunk;
    res.statusCode = 201;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: [{ id: "500", title: "notes.txt" }] }));
  });
  try {
    const out = await uploadAttachment(mock.baseUrl, "42", "PAT", false, {
      filename: "notes.txt",
      buffer: Buffer.from("hello world"),
    });
    assert.equal(out.status, 201);
    assert.deepEqual(out.json, { results: [{ id: "500", title: "notes.txt" }] });
    assert.equal(capturedHeaders["x-atlassian-token"], "no-check");
    assert.match(capturedHeaders["content-type"], /^multipart\/form-data; boundary=/);
    assert.match(capturedBody, /name="file"; filename="notes\.txt"/);
    assert.match(capturedBody, /hello world/);
    assert.match(capturedBody, /name="minorEdit"/);
  } finally {
    await mock.close();
  }
});

test("uploadAttachmentVersion posts to the /data endpoint and accepts an unwrapped attachment response (R3)", async () => {
  let capturedPath;
  let capturedHeaders;
  const mock = await startMockServer(async (req, res) => {
    capturedPath = new URL(req.url, "http://127.0.0.1").pathname;
    capturedHeaders = req.headers;
    for await (const _chunk of req) {
      // drain body
    }
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "500", title: "notes.txt", version: { number: 2 } }));
  });
  try {
    const out = await uploadAttachmentVersion(mock.baseUrl, "42", "500", "PAT", false, {
      filename: "notes.txt",
      buffer: Buffer.from("v2 content"),
    });
    assert.equal(out.status, 200);
    assert.equal(capturedPath, "/rest/api/content/42/child/attachment/500/data");
    assert.equal(capturedHeaders["x-atlassian-token"], "no-check");
    assert.equal(out.json.id, "500");
    assert.equal(out.json.version.number, 2);
  } finally {
    await mock.close();
  }
});

test("uploadAttachment rebuilds the multipart body on retry instead of replaying a consumed one", async () => {
  let attempt = 0;
  const mock = await startMockServer(async (req, res) => {
    attempt += 1;
    let body = "";
    for await (const chunk of req) body += chunk;
    if (attempt === 1) {
      res.statusCode = 503;
      res.end("");
      return;
    }
    assert.match(body, /name="file"; filename="retry\.txt"/);
    assert.match(body, /retry body/);
    res.statusCode = 201;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: [{ id: "600", title: "retry.txt" }] }));
  });
  try {
    const out = await uploadAttachment(mock.baseUrl, "42", "PAT", false, {
      filename: "retry.txt",
      buffer: Buffer.from("retry body"),
    });
    assert.equal(out.status, 201);
    assert.equal(attempt, 2, "write kind must retry exactly once on a 503");
  } finally {
    await mock.close();
  }
});
