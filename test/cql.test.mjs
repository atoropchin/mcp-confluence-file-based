import test from "node:test";
import assert from "node:assert/strict";

import {
  escapeCqlString,
  toCqlDateTime,
  toCqlDateTimeUtcFallback,
  buildListPagesCql,
} from "../dist/src/cql.js";
import { ToolError } from "../dist/src/tool-error.js";

function assertInvalidParams(fn) {
  assert.throws(fn, (err) => err instanceof ToolError && err.code === "InvalidParams");
}

test("escapeCqlString wraps a plain value in double quotes", () => {
  assert.equal(escapeCqlString("DOCS", "spaceKey"), '"DOCS"');
});

test("escapeCqlString escapes double quotes", () => {
  assert.equal(escapeCqlString('say "hi"', "titleContains"), '"say \\"hi\\""');
});

test("escapeCqlString escapes backslashes before quotes (backslash first, then quote)", () => {
  assert.equal(escapeCqlString('a\\"b', "label"), '"a\\\\\\"b"');
});

test("escapeCqlString handles a value with only backslashes", () => {
  assert.equal(escapeCqlString("a\\b\\c", "label"), '"a\\\\b\\\\c"');
});

test("escapeCqlString rejects control characters", () => {
  assertInvalidParams(() => escapeCqlString("bad\u0000value", "label"));
  assertInvalidParams(() => escapeCqlString("bad\tvalue", "label"));
  assertInvalidParams(() => escapeCqlString("bad\u001fvalue", "label"));
});

test("escapeCqlString allows a 255-character value but rejects 256", () => {
  const ok = "a".repeat(255);
  assert.equal(escapeCqlString(ok, "label"), `"${ok}"`);
  const tooLong = "a".repeat(256);
  assertInvalidParams(() => escapeCqlString(tooLong, "label"));
});

test("toCqlDateTime (active/base mode) quotes the ISO string unchanged", () => {
  assert.equal(toCqlDateTime("2026-07-01T00:00:00+04:00"), '"2026-07-01T00:00:00+04:00"');
  assert.equal(toCqlDateTime("2026-08-01T00:00:00Z"), '"2026-08-01T00:00:00Z"');
});

test("toCqlDateTimeUtcFallback (unverified fallback mode) formats as UTC yyyy-MM-dd HH:mm", () => {
  assert.equal(toCqlDateTimeUtcFallback("2026-07-01T00:00:00+04:00"), '"2026-06-30 20:00"');
  assert.equal(toCqlDateTimeUtcFallback("2026-08-01T00:00:00Z"), '"2026-08-01 00:00"');
});

test("buildListPagesCql: only space + label", () => {
  const cql = buildListPagesCql({ spaceKey: "DOCS", label: "release" });
  assert.equal(cql, 'type = page AND space = "DOCS" AND label = "release"');
});

test("buildListPagesCql: space + modified date range", () => {
  const cql = buildListPagesCql({
    spaceKey: "DOCS",
    modifiedFrom: "2026-07-01T00:00:00Z",
    modifiedTo: "2026-08-01T00:00:00Z",
  });
  assert.equal(
    cql,
    'type = page AND space = "DOCS" AND lastmodified >= "2026-07-01T00:00:00Z" AND lastmodified < "2026-08-01T00:00:00Z"'
  );
});

test("buildListPagesCql: space + created date range", () => {
  const cql = buildListPagesCql({
    spaceKey: "DOCS",
    createdFrom: "2026-01-01T00:00:00Z",
    createdTo: "2026-02-01T00:00:00Z",
  });
  assert.equal(
    cql,
    'type = page AND space = "DOCS" AND created >= "2026-01-01T00:00:00Z" AND created < "2026-02-01T00:00:00Z"'
  );
});

test("buildListPagesCql: parentId takes the parent clause, unquoted numeric", () => {
  const cql = buildListPagesCql({ spaceKey: "DOCS", parentId: "123" });
  assert.equal(cql, 'type = page AND space = "DOCS" AND parent = 123');
});

test("buildListPagesCql: ancestorId takes the ancestor clause, unquoted numeric", () => {
  const cql = buildListPagesCql({ spaceKey: "DOCS", ancestorId: "456" });
  assert.equal(cql, 'type = page AND space = "DOCS" AND ancestor = 456');
});

test("buildListPagesCql: type=blogpost is inserted unquoted", () => {
  const cql = buildListPagesCql({ spaceKey: "DOCS", type: "blogpost", label: "news" });
  assert.equal(cql, 'type = blogpost AND space = "DOCS" AND label = "news"');
});

test("buildListPagesCql: titleContains is escaped and uses the ~ operator", () => {
  const cql = buildListPagesCql({ spaceKey: "DOCS", titleContains: 'a "quoted" word' });
  assert.equal(cql, 'type = page AND space = "DOCS" AND title ~ "a \\"quoted\\" word"');
});

test("buildListPagesCql: clause order is deterministic across every filter", () => {
  const cql = buildListPagesCql({
    spaceKey: "DOCS",
    modifiedFrom: "2026-07-01T00:00:00Z",
    modifiedTo: "2026-08-01T00:00:00Z",
    createdFrom: "2026-01-01T00:00:00Z",
    createdTo: "2026-02-01T00:00:00Z",
    titleContains: "release",
    label: "foo",
    parentId: "123",
  });
  assert.equal(
    cql,
    'type = page AND space = "DOCS" AND lastmodified >= "2026-07-01T00:00:00Z" AND lastmodified < "2026-08-01T00:00:00Z" ' +
      'AND created >= "2026-01-01T00:00:00Z" AND created < "2026-02-01T00:00:00Z" AND title ~ "release" AND label = "foo" AND parent = 123'
  );
});

test("buildListPagesCql: propagates escapeCqlString InvalidParams for an overlong label", () => {
  assertInvalidParams(() => buildListPagesCql({ spaceKey: "DOCS", label: "a".repeat(256) }));
});
