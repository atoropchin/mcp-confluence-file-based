import test from "node:test";
import assert from "node:assert/strict";

import { parseConfluencePageRef } from "../dist/src/page-ref.js";
import { parseBodyFileByteLimit } from "../dist/src/cache.js";

test("TS dist page-ref parses /wiki URLs", () => {
  const parsed = parseConfluencePageRef(
    "https://confluence.example.com/wiki/spaces/SPACE/pages/191004076/title",
    "https://confluence.example.com"
  );
  assert.deepEqual(parsed, { kind: "id", pageId: "191004076" });
});

test("TS dist cache body limit defaults to zero", () => {
  const prev = process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
  delete process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
  try {
    assert.equal(parseBodyFileByteLimit(process.env.CONFLUENCE_BODY_FILE_MAX_BYTES), 0);
  } finally {
    if (prev !== undefined) process.env.CONFLUENCE_BODY_FILE_MAX_BYTES = prev;
  }
});
