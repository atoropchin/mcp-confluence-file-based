import { searchContent, publicErrorSnippet } from "../confluence-api.js";
import { errorResult, structuredSuccess } from "../responses.js";
import { buildPageUiUrl } from "../links.js";
import { buildListPagesCql } from "../cql.js";
import { assertFromBeforeTo, parseIsoDateTimeWithTz } from "../dates.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface RestPageSummary {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  status?: unknown;
  space?: { key?: unknown; name?: unknown };
  version?: { number?: unknown; when?: unknown };
  history?: { createdDate?: unknown };
  _links?: { webui?: unknown };
}

interface PageSummaryOutput {
  pageId: string;
  title?: string;
  type?: string;
  status?: string;
  spaceKey?: string;
  spaceName?: string;
  version?: number;
  versionWhen?: string;
  createdDate?: string;
  url: string;
}

/** Request-argument helper: a blank string is treated as "not provided". */
function optionalArgString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Same as optionalString, but for fields constrained by a non-empty format (e.g. `format: date-time`
 * in the output schema): an empty string from Confluence is treated as "not returned" rather than a
 * value to pass through, since "" would fail the format check and blow up output validation.
 */
function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Unlike get/create/update, a list result's version is informational only (nothing downstream uses it
 * to guard a write), so an invalid or missing version.number is omitted rather than failing the item.
 */
function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? value : undefined;
}

export async function handleListConfluencePages(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg } = ctx;
  const a = args ?? {};

  const spaceKey = String(a.spaceKey ?? "").trim();
  const modifiedFrom = optionalArgString(a.modifiedFrom);
  const modifiedTo = optionalArgString(a.modifiedTo);
  const createdFrom = optionalArgString(a.createdFrom);
  const createdTo = optionalArgString(a.createdTo);
  const titleContains = optionalArgString(a.titleContains);
  const label = optionalArgString(a.label);
  const parentId = optionalArgString(a.parentId);
  const ancestorId = optionalArgString(a.ancestorId);
  const type = a.type === "blogpost" ? "blogpost" : "page";
  const rawPageSize = Number(a.pageSize);
  const pageSize = Number.isFinite(rawPageSize) ? rawPageSize : 50;

  // Schema already enforces "spaceKey + at least one limiting filter" and the
  // parentId/ancestorId mutual exclusion (input.schema.json allOf/anyOf/not) - not duplicated here.
  // Each provided date bound is validated individually: ajv's `format: date-time` accepts a few
  // values `new Date` cannot parse (e.g. a leap second), which would otherwise turn into a
  // garbage CQL literal instead of a clean InvalidParams error.
  const dateBounds = [
    ["modifiedFrom", modifiedFrom],
    ["modifiedTo", modifiedTo],
    ["createdFrom", createdFrom],
    ["createdTo", createdTo],
  ] as const;
  for (const [field, value] of dateBounds) {
    if (value !== undefined) parseIsoDateTimeWithTz(value, field);
  }
  assertFromBeforeTo("modifiedFrom", modifiedFrom, "modifiedTo", modifiedTo);
  assertFromBeforeTo("createdFrom", createdFrom, "createdTo", createdTo);

  const cql = buildListPagesCql({
    spaceKey,
    type,
    modifiedFrom,
    modifiedTo,
    createdFrom,
    createdTo,
    titleContains,
    label,
    parentId,
    ancestorId,
  });

  const { status, text, results } = await searchContent(
    cfg.baseUrl,
    cfg.pat,
    cfg.insecureTls,
    cql,
    pageSize,
    cfg.maxTotalPages
  );
  // The generated CQL is intentionally never included in a response, success or error.
  if (status !== 200) {
    return errorResult("UpstreamError", `Error searching pages: HTTP ${status}\n\n${publicErrorSnippet(text)}`);
  }

  // Critical field: a result item without an id is not addressable by any other tool, so it is
  // dropped from the list rather than emitted with a stubbed id (consistent with the ancestors
  // filtering pattern used by get_confluence_page/create_confluence_page).
  const pages = (results as RestPageSummary[]).reduce<PageSummaryOutput[]>((acc, page) => {
    const pageId = optionalString(page.id);
    if (pageId === undefined) return acc;

    const title = optionalString(page.title);
    const pageType = optionalString(page.type);
    const pageStatus = optionalString(page.status);
    const itemSpaceKey = optionalString(page.space?.key);
    const spaceName = optionalString(page.space?.name);
    const version = optionalPositiveInteger(page.version?.number);
    const versionWhen = optionalNonEmptyString(page.version?.when);
    const createdDate = optionalNonEmptyString(page.history?.createdDate);

    acc.push({
      pageId,
      ...(title !== undefined ? { title } : {}),
      ...(pageType !== undefined ? { type: pageType } : {}),
      ...(pageStatus !== undefined ? { status: pageStatus } : {}),
      ...(itemSpaceKey !== undefined ? { spaceKey: itemSpaceKey } : {}),
      ...(spaceName !== undefined ? { spaceName } : {}),
      ...(version !== undefined ? { version } : {}),
      ...(versionWhen !== undefined ? { versionWhen } : {}),
      ...(createdDate !== undefined ? { createdDate } : {}),
      url: buildPageUiUrl(cfg.baseUrl, String(page._links?.webui ?? ""), pageId),
    });
    return acc;
  }, []);

  return structuredSuccess({ spaceKey, pageCount: pages.length, pages });
}
