import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  cleanupOldCacheFiles,
  ensureCacheDir,
  MCP_CACHE_FILE_PREFIX,
  parseAttachmentByteLimit,
  parseBodyFileByteLimit,
  readBinaryFile,
  readBodyFromFile,
  writeBodyToCache,
} from "../dist/src/cache.js";
import { normalizeLabelNames, computeLabelDiff } from "../dist/src/tools.js";
import { ToolError } from "../dist/src/tool-error.js";

test("readBodyFromFile rejects non-absolute path with InvalidParams", () => {
  assert.throws(
    () => readBodyFromFile("relative/path.xhtml", 0),
    (err) => err instanceof ToolError && err.code === "InvalidParams" && /must be absolute/.test(err.message)
  );
});

test("readBodyFromFile reports a missing file as FileError", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-missing-"));
  const missing = path.join(dir, "missing.xhtml");
  try {
    assert.throws(
      () => readBodyFromFile(missing, 0),
      (err) => err instanceof ToolError && err.code === "FileError" && /cannot stat content file/.test(err.message)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readBodyFromFile enforces max body file size with InvalidParams", () => {
  const previous = process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
  process.env.CONFLUENCE_BODY_FILE_MAX_BYTES = "1024";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-test-"));
  const file = path.join(dir, "large.xhtml");
  fs.writeFileSync(file, "x".repeat(parseBodyFileByteLimit(process.env.CONFLUENCE_BODY_FILE_MAX_BYTES) + 1), "utf8");
  try {
    assert.throws(
      () => readBodyFromFile(file, parseBodyFileByteLimit(process.env.CONFLUENCE_BODY_FILE_MAX_BYTES)),
      (err) => err instanceof ToolError && err.code === "InvalidParams" && /too large/.test(err.message)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
    else process.env.CONFLUENCE_BODY_FILE_MAX_BYTES = previous;
  }
});

test("readBinaryFile rejects a symlink with InvalidParams", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-symlink-"));
  const real = path.join(dir, "real.png");
  const link = path.join(dir, "link.png");
  fs.writeFileSync(real, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.symlinkSync(real, link);
  try {
    assert.throws(
      () => readBinaryFile(link, 0),
      (err) => err instanceof ToolError && err.code === "InvalidParams" && /must not be a symlink/.test(err.message)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readBinaryFile enforces the byte limit with InvalidParams", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-attachment-limit-"));
  const file = path.join(dir, "large.bin");
  fs.writeFileSync(file, Buffer.alloc(2048, 1));
  try {
    assert.throws(
      () => readBinaryFile(file, 1024),
      (err) => err instanceof ToolError && err.code === "InvalidParams" && /too large/.test(err.message)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readBinaryFile returns an exact Buffer without UTF-8 decoding or BOM stripping", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-binary-"));
  const file = path.join(dir, "image.png");
  // PNG magic header, prefixed with UTF-8 BOM bytes: readBodyFromFile would strip a leading
  // BOM from decoded text, but readBinaryFile must return the raw bytes untouched.
  const bytes = Buffer.from([0xef, 0xbb, 0xbf, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  fs.writeFileSync(file, bytes);
  try {
    const result = readBinaryFile(file, 0);
    assert.ok(Buffer.isBuffer(result));
    assert.deepEqual(result, bytes);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readBinaryFile reports a missing file as FileError", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-attachment-missing-"));
  const missing = path.join(dir, "missing.bin");
  try {
    assert.throws(
      () => readBinaryFile(missing, 0),
      (err) => err instanceof ToolError && err.code === "FileError" && /cannot stat attachment file/.test(err.message)
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseAttachmentByteLimit defaults to 5 MiB when unset, zero, or invalid", () => {
  const previous = process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES;
  try {
    delete process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES;
    assert.equal(parseAttachmentByteLimit(process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES), 5_242_880);
    process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES = "0";
    assert.equal(parseAttachmentByteLimit(process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES), 5_242_880);
    process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES = "not-a-number";
    assert.equal(parseAttachmentByteLimit(process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES), 5_242_880);
    process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES = "1024";
    assert.equal(parseAttachmentByteLimit(process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES), 1024);
  } finally {
    if (previous === undefined) delete process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES;
    else process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES = previous;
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

test(
  "ensureCacheDir creates a fresh directory with mode 0700",
  { skip: process.platform === "win32" && "POSIX permissions only" },
  () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-fresh-"));
    const dir = path.join(parent, "nested", "cache");
    try {
      ensureCacheDir(dir);
      const mode = fs.statSync(dir).mode & 0o777;
      assert.equal(mode, 0o700);
    } finally {
      fs.rmSync(parent, { recursive: true, force: true });
    }
  }
);

test(
  "ensureCacheDir leaves a pre-existing directory's mode unchanged",
  { skip: process.platform === "win32" && "POSIX permissions only" },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-preexisting-"));
    fs.chmodSync(dir, 0o755);
    try {
      ensureCacheDir(dir);
      const mode = fs.statSync(dir).mode & 0o777;
      assert.equal(mode, 0o755);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

test(
  "writeBodyToCache writes body files with mode 0600",
  { skip: process.platform === "win32" && "POSIX permissions only" },
  () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cache-body-mode-"));
    try {
      const full = writeBodyToCache(dir, 0, "get", "123", 1, "<p>hello</p>");
      const mode = fs.statSync(full).mode & 0o777;
      assert.equal(mode, 0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);
