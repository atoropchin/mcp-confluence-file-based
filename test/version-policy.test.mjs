import test from "node:test";
import assert from "node:assert/strict";
import { parseExpectedVersion, buildVersionMismatchError } from "../dist/src/version-policy.js";
import { ToolError } from "../dist/src/tool-error.js";

test("parseExpectedVersion accepts positive integer", () => {
  assert.equal(parseExpectedVersion(7), 7);
  assert.equal(parseExpectedVersion("3"), 3);
});

test("parseExpectedVersion rejects invalid values with an InvalidParams ToolError", () => {
  for (const value of [undefined, 0, "abc"]) {
    assert.throws(
      () => parseExpectedVersion(value),
      (err) => err instanceof ToolError && err.code === "InvalidParams" && /expectedVersion is required/.test(err.message)
    );
  }
});

test("buildVersionMismatchError includes expected and actual values", () => {
  const text = buildVersionMismatchError(11, 12);
  assert.match(text, /expectedVersion=11/);
  assert.match(text, /version=12/);
  assert.match(text, /STOP/);
});
