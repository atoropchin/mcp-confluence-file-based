import test from "node:test";
import assert from "node:assert/strict";
import { parseConfluencePageRef, resolvePageRef } from "../dist/src/page-ref.js";
import { ToolError } from "../dist/src/tool-error.js";

test("parseConfluencePageRef parses query pageId", () => {
  const parsed = parseConfluencePageRef(
    "https://confluence.example.com/pages/viewpage.action?pageId=191004076",
    "https://confluence.example.com"
  );
  assert.deepEqual(parsed, { kind: "id", pageId: "191004076" });
});

test("parseConfluencePageRef rejects non-numeric query pageId with an InvalidParams ToolError", () => {
  assert.throws(
    () =>
      parseConfluencePageRef(
        "https://confluence.example.com/pages/viewpage.action?pageId=abc",
        "https://confluence.example.com"
      ),
    (err) =>
      err instanceof ToolError &&
      err.code === "InvalidParams" &&
      /Invalid pageId in pageUrl query string/.test(err.message)
  );
});

test("parseConfluencePageRef rejects mixed alphanumeric query pageId with an InvalidParams ToolError", () => {
  assert.throws(
    () =>
      parseConfluencePageRef(
        "https://confluence.example.com/pages/viewpage.action?pageId=12abc",
        "https://confluence.example.com"
      ),
    (err) =>
      err instanceof ToolError &&
      err.code === "InvalidParams" &&
      /Invalid pageId in pageUrl query string/.test(err.message)
  );
});

test("parseConfluencePageRef parses display URL", () => {
  const parsed = parseConfluencePageRef(
    "/display/LOYAL/audit-service",
    "https://confluence.example.com"
  );
  assert.deepEqual(parsed, { kind: "display", spaceKey: "LOYAL", title: "audit-service" });
});

test("parseConfluencePageRef decodes percent-encoding and + in display URL", () => {
  const parsed = parseConfluencePageRef(
    "/display/DOC/Rollout%20100%25%20Complete",
    "https://confluence.example.com"
  );
  assert.deepEqual(parsed, { kind: "display", spaceKey: "DOC", title: "Rollout 100% Complete" });
});

test("parseConfluencePageRef throws InvalidParams (not InternalError) for malformed percent-encoding in display URL", () => {
  assert.throws(
    () => parseConfluencePageRef("/display/DOC/Rollout+100%+Complete", "https://confluence.example.com"),
    (err) =>
      err instanceof ToolError &&
      err.code === "InvalidParams" &&
      /invalid percent-encoding/.test(err.message)
  );
});

test("parseConfluencePageRef throws InvalidParams for malformed percent-encoding in a full same-origin URL", () => {
  assert.throws(
    () =>
      parseConfluencePageRef(
        "https://confluence.example.com/display/DOC/Rollout+100%+Complete",
        "https://confluence.example.com"
      ),
    (err) =>
      err instanceof ToolError &&
      err.code === "InvalidParams" &&
      /invalid percent-encoding/.test(err.message)
  );
});

test("parseConfluencePageRef rejects foreign host with an InvalidParams ToolError", () => {
  assert.throws(
    () => parseConfluencePageRef("https://evil.example.com/display/LOYAL/audit-service", "https://confluence.example.com"),
    (err) =>
      err instanceof ToolError &&
      err.code === "InvalidParams" &&
      /pageUrl origin must match baseUrl origin/.test(err.message)
  );
});

const noopDeps = { fetchPageJsonByDisplay: async () => ({ status: 200, text: "", results: [] }) };

test("resolvePageRef returns pageId directly when provided", async () => {
  const out = await resolvePageRef("", "191004076", "https://confluence.example.com", "PAT", false, noopDeps);
  assert.deepEqual(out, { resolvedId: "191004076" });
});

test("resolvePageRef throws InvalidParams when neither pageId nor pageUrl is provided", async () => {
  await assert.rejects(
    () => resolvePageRef("", "", "https://confluence.example.com", "PAT", false, noopDeps),
    (err) => err instanceof ToolError && err.code === "InvalidParams"
  );
});

test("resolvePageRef throws InvalidParams for an unparseable pageUrl", async () => {
  await assert.rejects(
    () => resolvePageRef("not-a-confluence-url", "", "https://confluence.example.com", "PAT", false, noopDeps),
    (err) => err instanceof ToolError && err.code === "InvalidParams" && /Could not parse/.test(err.message)
  );
});

test("resolvePageRef throws InvalidParams for a non-numeric query pageId without calling the REST dep", async () => {
  const deps = {
    fetchPageJsonByDisplay: async () => {
      throw new Error("must not be called for an invalid pageId");
    },
  };
  await assert.rejects(
    () =>
      resolvePageRef(
        "https://confluence.example.com/pages/viewpage.action?pageId=12abc",
        "",
        "https://confluence.example.com",
        "PAT",
        false,
        deps
      ),
    (err) =>
      err instanceof ToolError &&
      err.code === "InvalidParams" &&
      /Invalid pageId in pageUrl query string/.test(err.message)
  );
});

test("resolvePageRef throws UpstreamError when display-resolve HTTP call fails", async () => {
  const deps = { fetchPageJsonByDisplay: async () => ({ status: 500, text: "boom", results: [] }) };
  await assert.rejects(
    () => resolvePageRef("/display/LOYAL/audit-service", "", "https://confluence.example.com", "PAT", false, deps),
    (err) => err instanceof ToolError && err.code === "UpstreamError" && /HTTP 500/.test(err.message)
  );
});

test("resolvePageRef throws UpstreamError when display-resolve finds no page", async () => {
  await assert.rejects(
    () => resolvePageRef("/display/LOYAL/audit-service", "", "https://confluence.example.com", "PAT", false, noopDeps),
    (err) => err instanceof ToolError && err.code === "UpstreamError" && /No page found/.test(err.message)
  );
});

test("resolvePageRef throws UpstreamError when display-resolve finds multiple pages", async () => {
  const deps = { fetchPageJsonByDisplay: async () => ({ status: 200, text: "", results: [{ id: "1" }, { id: "2" }] }) };
  await assert.rejects(
    () => resolvePageRef("/display/LOYAL/audit-service", "", "https://confluence.example.com", "PAT", false, deps),
    (err) => err instanceof ToolError && err.code === "UpstreamError" && /Multiple pages matched/.test(err.message)
  );
});
