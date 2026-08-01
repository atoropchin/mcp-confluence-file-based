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
  fetchConfluence,
  parseRetryAfterMs,
  computeRetryDelayMs,
  UpstreamFetchError,
} from "../dist/src/confluence-api.js";

// Must match BREAKER_FAILURE_THRESHOLD in src/confluence-api.ts.
const BREAKER_FAILURE_THRESHOLD = 5;

/**
 * Runs one logical fetchConfluence call (write kind, so only a single retry
 * happens: 2 attempts total) against a mock server that returns 503 on every
 * attempt, and asserts the call exhausts both attempts without throwing
 * (fetchConfluence only throws on network errors, not on HTTP error status).
 */
async function runFullyFailingWriteCall(operation) {
  let attempts = 0;
  const mock = await startMockServer((req, res) => {
    attempts += 1;
    res.statusCode = 503;
    res.end("");
  });
  try {
    const res = await fetchConfluence(mock.baseUrl, { method: "GET" }, false, "write", operation);
    assert.equal(res.status, 503);
    assert.equal(attempts, 2, "write kind must retry exactly once before giving up");
  } finally {
    await mock.close();
  }
}

/** Runs one logical fetchConfluence call (write kind) that fails once then succeeds. */
async function runRetryThenSucceedWriteCall(operation) {
  let attempt = 0;
  const mock = await startMockServer((req, res) => {
    attempt += 1;
    if (attempt === 1) {
      res.statusCode = 503;
      res.end("");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  try {
    const res = await fetchConfluence(mock.baseUrl, { method: "GET" }, false, "write", operation);
    assert.equal(res.status, 200);
    assert.equal(attempt, 2, "must retry once before succeeding");
  } finally {
    await mock.close();
  }
}

/**
 * Asserts that calling `fetchConfluence` while the breaker is open rejects with an
 * `UpstreamFetchError` (so dispatch maps it to the `UpstreamError` tool-error code, not
 * `InternalError` — an open breaker means Confluence itself has been failing, not that our code
 * is broken) whose message stays informative: mentions the breaker, the operation name, and the
 * until-timestamp.
 */
async function assertRejectsWithOpenBreaker(baseUrl, operation, failureMessage) {
  let caught;
  try {
    await fetchConfluence(baseUrl, { method: "GET" }, false, "write", operation);
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, `${failureMessage} (call unexpectedly resolved)`);
  assert.ok(
    caught instanceof UpstreamFetchError,
    `${failureMessage}: expected an UpstreamFetchError so dispatch maps it to UpstreamError, got ${caught?.constructor?.name}`
  );
  assert.match(caught.message, /Circuit breaker open/);
  assert.match(caught.message, new RegExp(operation.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(caught.message, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, "message must include the until-timestamp");
}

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
    const labels = await fetchAllPageLabels(mock.baseUrl, "42", "PAT", false, undefined, 2);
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

test("fetchAllPageLabels never returns more than the exact hard cap (D5, no overshoot)", async () => {
  let requestCount = 0;
  const labelsOf = (offset, count) =>
    Array.from({ length: count }, (_, i) => ({ name: `label${offset + i + 1}`, prefix: "global" }));

  const mock = await startMockServer((req, res) => {
    requestCount += 1;
    const url = new URL(req.url, "http://127.0.0.1");
    const start = Number(url.searchParams.get("start"));
    const limit = Number(url.searchParams.get("limit"));
    assert.equal(limit, 50);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: labelsOf(start, 50) }));
  });
  try {
    const out = await fetchAllPageLabels(mock.baseUrl, "42", "PAT", false, 120, 50);
    assert.equal(out.status, 200);
    assert.equal(out.labels.length, 120, "must return exactly the hard cap, never more");
    assert.equal(requestCount, 3, "must stop requesting once the hard cap is reached");
    assert.deepEqual(out.labels.map((l) => l.name).slice(-1), ["label120"]);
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

test("fetchConfluence marks the circuit breaker exactly once per logical call, not once per retry attempt", async () => {
  const operation = "breaker-threshold-write";

  // Each of these calls exhausts both attempts (1 retry) on a persistent 503.
  // Before the fix, markBreakerFailure fired on every failed attempt, so this
  // loop of (BREAKER_FAILURE_THRESHOLD - 1) calls would have already opened
  // the breaker (2 failures per call * 4 calls = 8 >= threshold of 5).
  for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
    await runFullyFailingWriteCall(operation);
  }

  // The Nth fully-failed call is the one that must push the breaker open.
  await runFullyFailingWriteCall(operation);

  const closedMock = await startMockServer((req, res) => {
    res.statusCode = 200;
    res.end("{}");
  });
  await closedMock.close();
  await assertRejectsWithOpenBreaker(
    closedMock.baseUrl,
    operation,
    `breaker must be open after exactly ${BREAKER_FAILURE_THRESHOLD} fully-failed logical calls`
  );
});

test("fetchConfluence resets the breaker failure count to zero after an eventual success, not just per attempt", async () => {
  const operation = "breaker-success-reset-write";

  // Build up some failures below the threshold.
  await runFullyFailingWriteCall(operation);
  await runFullyFailingWriteCall(operation);

  // This call fails once, then succeeds on retry: it must call
  // markBreakerSuccess and reset the failure count to zero, not leave any
  // residual failure count behind (and must not itself count as a failure).
  await runRetryThenSucceedWriteCall(operation);

  // Confirmation: if the reset above had not happened, the 2 residual
  // failures plus these 4 new ones would total 6 (>= threshold), opening the
  // breaker mid-loop and making one of these calls reject unexpectedly.
  for (let i = 0; i < BREAKER_FAILURE_THRESHOLD - 1; i += 1) {
    await runFullyFailingWriteCall(operation);
  }

  // One more failure, counted fresh from the post-reset baseline, reaches
  // the threshold and opens the breaker.
  await runFullyFailingWriteCall(operation);

  const closedMock = await startMockServer((req, res) => {
    res.statusCode = 200;
    res.end("{}");
  });
  await closedMock.close();
  await assertRejectsWithOpenBreaker(
    closedMock.baseUrl,
    operation,
    "breaker must reopen only after a fresh set of failures post-reset, proving the success cleared prior failures"
  );
});

test("parseRetryAfterMs: integer seconds are converted to milliseconds", () => {
  assert.equal(parseRetryAfterMs("1"), 1000);
  assert.equal(parseRetryAfterMs("120"), 120_000);
  assert.equal(parseRetryAfterMs("0"), 0);
});

test("parseRetryAfterMs: HTTP-date (IMF-fixdate) in the future resolves to a positive delay", () => {
  const futureDate = new Date(Date.now() + 5000);
  // toUTCString() produces the IMF-fixdate form, e.g. "Wed, 21 Oct 2015 07:28:00 GMT".
  const ms = parseRetryAfterMs(futureDate.toUTCString());
  assert.ok(ms !== undefined, "a future HTTP-date must parse to a defined delay");
  // Allow slack for the time elapsed between building futureDate and parsing it.
  assert.ok(ms > 3000 && ms <= 5000, `expected ~5000ms, got ${ms}`);
});

test("parseRetryAfterMs: missing, garbage, and negative values all return undefined", () => {
  assert.equal(parseRetryAfterMs(undefined), undefined);
  assert.equal(parseRetryAfterMs(null), undefined);
  assert.equal(parseRetryAfterMs(""), undefined);
  assert.equal(parseRetryAfterMs("not-a-date"), undefined);
  assert.equal(parseRetryAfterMs("-5"), undefined);
  const pastDate = new Date(Date.now() - 60_000).toUTCString();
  assert.equal(parseRetryAfterMs(pastDate), undefined, "a past HTTP-date must not yield a negative delay");
});

test("computeRetryDelayMs: caps a large Retry-After on 429 at 15000ms", () => {
  assert.equal(computeRetryDelayMs(1, 429, "9999"), 15_000);
});

test("computeRetryDelayMs: honors a small Retry-After on 429 without capping", () => {
  assert.equal(computeRetryDelayMs(1, 429, "1"), 1000);
});

/** Upper bound matching retryDelayMs' formula (base * 2^(attempt-1) + up-to-100ms jitter, capped at 2000ms). */
function retryDelayMsUpperBound(attempt) {
  const RETRY_BASE_DELAY_MS = 250;
  const RETRY_MAX_DELAY_MS = 2000;
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1) + 100, RETRY_MAX_DELAY_MS);
}

function assertLooksLikeExponentialBackoff(delay, attempt) {
  const RETRY_BASE_DELAY_MS = 250;
  const lowerBound = RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempt - 1);
  assert.ok(delay >= lowerBound, `attempt ${attempt}: delay ${delay} below lower bound ${lowerBound}`);
  assert.ok(
    delay <= retryDelayMsUpperBound(attempt),
    `attempt ${attempt}: delay ${delay} above upper bound ${retryDelayMsUpperBound(attempt)}`
  );
}

test("computeRetryDelayMs: falls back to exponential backoff when Retry-After is missing or invalid on 429", () => {
  assertLooksLikeExponentialBackoff(computeRetryDelayMs(1, 429, undefined), 1);
  assertLooksLikeExponentialBackoff(computeRetryDelayMs(1, 429, "garbage"), 1);
});

test("computeRetryDelayMs: ignores Retry-After on non-429 retryable statuses", () => {
  assertLooksLikeExponentialBackoff(computeRetryDelayMs(1, 503, "1"), 1);
});

test("computeRetryDelayMs: exponential-backoff fallback stays within retryDelayMs' expected bounds", () => {
  for (const attempt of [1, 2, 3]) {
    assertLooksLikeExponentialBackoff(computeRetryDelayMs(attempt, 429, undefined), attempt);
  }
});

test("fetchConfluence on 429 with Retry-After: 1 waits at least ~1s before retrying, then succeeds", async () => {
  let attempt = 0;
  const timestamps = [];
  const mock = await startMockServer((req, res) => {
    attempt += 1;
    timestamps.push(Date.now());
    if (attempt === 1) {
      res.statusCode = 429;
      res.setHeader("Retry-After", "1");
      res.end("");
      return;
    }
    res.statusCode = 200;
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  try {
    const res = await fetchConfluence(mock.baseUrl, { method: "GET" }, false, "read", "fetchConfluence-retry-after");
    assert.equal(res.status, 200);
    assert.equal(attempt, 2, "must retry exactly once before succeeding");
    const elapsedMs = timestamps[1] - timestamps[0];
    assert.ok(elapsedMs >= 950, `expected the retry to wait at least ~1s per Retry-After: 1, but waited only ${elapsedMs}ms`);
  } finally {
    await mock.close();
  }
});
