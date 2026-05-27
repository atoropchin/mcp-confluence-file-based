import test from "node:test";
import assert from "node:assert/strict";
import { parseExpectedVersion, buildVersionMismatchError } from "../dist/src/version-policy.js";

test("parseExpectedVersion accepts positive integer", () => {
  assert.equal(parseExpectedVersion(7), 7);
  assert.equal(parseExpectedVersion("3"), 3);
});

test("parseExpectedVersion rejects invalid values", () => {
  assert.throws(() => parseExpectedVersion(undefined), /expectedVersion is required/);
  assert.throws(() => parseExpectedVersion(0), /expectedVersion is required/);
  assert.throws(() => parseExpectedVersion("abc"), /expectedVersion is required/);
});

test("buildVersionMismatchError includes expected and actual values", () => {
  const text = buildVersionMismatchError(11, 12);
  assert.match(text, /expectedVersion=11/);
  assert.match(text, /version=12/);
  assert.match(text, /STOP/);
});
