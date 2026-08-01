import test from "node:test";
import assert from "node:assert/strict";

import { parseIsoDateTimeWithTz, assertFromBeforeTo } from "../dist/src/dates.js";
import { ToolError } from "../dist/src/tool-error.js";

function assertInvalidParams(fn) {
  assert.throws(fn, (err) => err instanceof ToolError && err.code === "InvalidParams");
}

test("parseIsoDateTimeWithTz accepts a Z-suffixed ISO datetime", () => {
  const parsed = parseIsoDateTimeWithTz("2026-08-01T00:00:00Z", "modifiedFrom");
  assert.equal(parsed.raw, "2026-08-01T00:00:00Z");
  assert.equal(parsed.epochMs, Date.parse("2026-08-01T00:00:00Z"));
});

test("parseIsoDateTimeWithTz accepts a numeric-offset ISO datetime", () => {
  const parsed = parseIsoDateTimeWithTz("2026-08-01T00:00:00+04:00", "modifiedFrom");
  assert.equal(parsed.raw, "2026-08-01T00:00:00+04:00");
  assert.equal(parsed.epochMs, Date.parse("2026-08-01T00:00:00+04:00"));
});

test("parseIsoDateTimeWithTz accepts fractional seconds with timezone", () => {
  const parsed = parseIsoDateTimeWithTz("2026-08-01T00:00:00.123Z", "modifiedFrom");
  assert.equal(parsed.raw, "2026-08-01T00:00:00.123Z");
});

test("parseIsoDateTimeWithTz rejects a datetime without a timezone", () => {
  assertInvalidParams(() => parseIsoDateTimeWithTz("2026-08-01T00:00:00", "modifiedFrom"));
});

test("parseIsoDateTimeWithTz rejects garbage input", () => {
  assertInvalidParams(() => parseIsoDateTimeWithTz("not-a-date", "modifiedFrom"));
  assertInvalidParams(() => parseIsoDateTimeWithTz("", "modifiedFrom"));
  assertInvalidParams(() => parseIsoDateTimeWithTz(undefined, "modifiedFrom"));
});

test("parseIsoDateTimeWithTz rejects a date-only value", () => {
  assertInvalidParams(() => parseIsoDateTimeWithTz("2026-08-01", "modifiedFrom"));
});

test("assertFromBeforeTo is a no-op when either side is absent", () => {
  assert.doesNotThrow(() => assertFromBeforeTo("modifiedFrom", undefined, "modifiedTo", undefined));
  assert.doesNotThrow(() => assertFromBeforeTo("modifiedFrom", "2026-08-01T00:00:00Z", "modifiedTo", undefined));
  assert.doesNotThrow(() => assertFromBeforeTo("modifiedFrom", undefined, "modifiedTo", "2026-08-01T00:00:00Z"));
});

test("assertFromBeforeTo accepts from < to", () => {
  assert.doesNotThrow(() =>
    assertFromBeforeTo("modifiedFrom", "2026-07-01T00:00:00Z", "modifiedTo", "2026-08-01T00:00:00Z")
  );
});

test("assertFromBeforeTo rejects from == to and from > to", () => {
  assertInvalidParams(() =>
    assertFromBeforeTo("modifiedFrom", "2026-08-01T00:00:00Z", "modifiedTo", "2026-08-01T00:00:00Z")
  );
  assertInvalidParams(() =>
    assertFromBeforeTo("modifiedFrom", "2026-08-02T00:00:00Z", "modifiedTo", "2026-08-01T00:00:00Z")
  );
});
