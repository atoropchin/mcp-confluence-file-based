import { searchContent, formatFetchError } from "../confluence-api.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { buildPageUiUrl } from "../links.js";
import { buildListPagesCql } from "../cql.js";
import { assertFromBeforeTo } from "../dates.js";
import { ToolError } from "../tool-error.js";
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

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export async function handleListConfluencePages(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg } = ctx;
  const a = args ?? {};

  try {
    const spaceKey = String(a.spaceKey ?? "").trim();
    const modifiedFrom = optionalString(a.modifiedFrom);
    const modifiedTo = optionalString(a.modifiedTo);
    const createdFrom = optionalString(a.createdFrom);
    const createdTo = optionalString(a.createdTo);
    const titleContains = optionalString(a.titleContains);
    const label = optionalString(a.label);
    const parentId = optionalString(a.parentId);
    const ancestorId = optionalString(a.ancestorId);
    const type = a.type === "blogpost" ? "blogpost" : "page";
    const rawLimit = Number(a.limit);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;

    // Schema already enforces "spaceKey + at least one limiting filter" and the
    // parentId/ancestorId mutual exclusion (input.schema.json allOf/anyOf/not) - not duplicated here.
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
      limit,
      cfg.maxTotalPages
    );
    // The generated CQL is intentionally never included in a response, success or error (D6).
    if (status !== 200) return structuredError("UpstreamError", `Error searching pages: HTTP ${status}\n\n${text}`);

    const pages = (results as RestPageSummary[]).map((page) => {
      const pageId = String(page.id ?? "");
      return {
        pageId,
        title: String(page.title ?? ""),
        type: String(page.type ?? ""),
        status: String(page.status ?? ""),
        spaceKey: String(page.space?.key ?? ""),
        spaceName: String(page.space?.name ?? ""),
        version: Number(page.version?.number ?? 0),
        versionWhen: String(page.version?.when ?? ""),
        createdDate: String(page.history?.createdDate ?? ""),
        url: buildPageUiUrl(cfg.baseUrl, String(page._links?.webui ?? ""), pageId),
      };
    });

    return structuredSuccess({ spaceKey, pageCount: pages.length, pages });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Fetch error: ${formatFetchError(e).message}`);
  }
}
