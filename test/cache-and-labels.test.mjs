import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  cleanupOldCacheFiles,
  getBodyFileByteLimit,
  MCP_CACHE_FILE_PREFIX,
  readBodyFromFile,
} from "../dist/src/cache.js";
import { normalizeLabelNames, computeLabelDiff } from "../dist/src/tools.js";

test("readBodyFromFile rejects non-absolute path", () => {
  assert.throws(() => readBodyFromFile("relative/path.xhtml", 0), /must be absolute/);
});

test("readBodyFromFile enforces max body file size", () => {
  const previous = process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
  process.env.CONFLUENCE_BODY_FILE_MAX_BYTES = "1024";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-test-"));
  const file = path.join(dir, "large.xhtml");
  fs.writeFileSync(file, "x".repeat(getBodyFileByteLimit() + 1), "utf8");
  try {
    assert.throws(() => readBodyFromFile(file, getBodyFileByteLimit()), /too large/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
    else process.env.CONFLUENCE_BODY_FILE_MAX_BYTES = previous;
  }
});

test("normalizeLabelNames trims, deduplicates and removes blanks", () => {
  const labels = normalizeLabelNames(["  alpha ", "alpha", "", "beta", "   "]);
  assert.deepEqual(labels, ["alpha", "beta"]);
});

test("computeLabelDiff supports add and remove idempotency", () => {
  const existing = ["alpha", "beta"];
  const requested = ["alpha", "gamma"];
  assert.deepEqual(computeLabelDiff(existing, requested, "add"), {
    action: ["gamma"],
    skipped: ["alpha"],
  });
  assert.deepEqual(computeLabelDiff(existing, requested, "remove"), {
    action: ["alpha"],
    skipped: ["gamma"],
  });
});

test("cleanupOldCacheFiles removes only MCP-managed stale xhtml files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-cleanup-"));
  const now = Date.now();
  const staleTs = new Date(now - 10_000);

  const managedStale = path.join(dir, `${MCP_CACHE_FILE_PREFIX}get-1-v1-stale.xhtml`);
  const managedFresh = path.join(dir, `${MCP_CACHE_FILE_PREFIX}get-2-v1-fresh.xhtml`);
  const foreignStale = path.join(dir, "notes.xhtml");
  const managedWrongExt = path.join(dir, `${MCP_CACHE_FILE_PREFIX}tmp.log`);

  fs.writeFileSync(managedStale, "old", "utf8");
  fs.writeFileSync(managedFresh, "new", "utf8");
  fs.writeFileSync(foreignStale, "keep", "utf8");
  fs.writeFileSync(managedWrongExt, "keep", "utf8");

  fs.utimesSync(managedStale, staleTs, staleTs);
  fs.utimesSync(foreignStale, staleTs, staleTs);
  fs.utimesSync(managedWrongExt, staleTs, staleTs);

  try {
    cleanupOldCacheFiles(dir, 1_000);

    assert.equal(fs.existsSync(managedStale), false);
    assert.equal(fs.existsSync(managedFresh), true);
    assert.equal(fs.existsSync(foreignStale), true);
    assert.equal(fs.existsSync(managedWrongExt), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
