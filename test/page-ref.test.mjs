import test from "node:test";
import assert from "node:assert/strict";
import { parseConfluencePageRef } from "../dist/src/page-ref.js";

test("parseConfluencePageRef parses query pageId", () => {
  const parsed = parseConfluencePageRef(
    "https://confluence.example.com/pages/viewpage.action?pageId=191004076",
    "https://confluence.example.com"
  );
  assert.deepEqual(parsed, { kind: "id", pageId: "191004076" });
});

test("parseConfluencePageRef parses display URL", () => {
  const parsed = parseConfluencePageRef(
    "/display/LOYAL/audit-service",
    "https://confluence.example.com"
  );
  assert.deepEqual(parsed, { kind: "display", spaceKey: "LOYAL", title: "audit-service" });
});

test("parseConfluencePageRef rejects foreign host", () => {
  assert.throws(
    () => parseConfluencePageRef("https://evil.example.com/display/LOYAL/audit-service", "https://confluence.example.com"),
    /pageUrl origin must match baseUrl origin/
  );
});
