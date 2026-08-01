import { fetchAllChildPages, publicErrorSnippet } from "../confluence-api.js";
import { errorResult, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { buildPageUiUrl } from "../links.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface RestChildPage {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  status?: unknown;
  space?: { key?: unknown };
  version?: { number?: unknown };
  extensions?: { position?: unknown };
  _links?: { webui?: unknown };
}

interface ChildPageOutput {
  pageId: string;
  title?: string;
  spaceKey?: string;
  type?: string;
  status?: string;
  position?: number;
  version?: number;
  url: string;
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Unlike get/create/update, a list result's version is informational only (nothing downstream uses it
 * to guard a write), so an invalid or missing version.number is omitted rather than failing the item.
 */
function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? value : undefined;
}

/**
 * Position 0 is a legitimate sibling index, so a missing/non-numeric extensions.position must be
 * omitted rather than defaulted to 0 - a default would be indistinguishable from a real first position.
 */
function optionalInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

export async function handleListConfluenceChildPages(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  const rawPageSize = Number(args?.pageSize);
  const pageSize = Number.isFinite(rawPageSize) ? rawPageSize : 50;
  const { status, text, pages } = await fetchAllChildPages(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    pageSize,
    cfg.maxTotalPages
  );
  if (status !== 200) {
    return errorResult("UpstreamError", `Error listing child pages: HTTP ${status}\n\n${publicErrorSnippet(text)}`);
  }

  // Critical field: a result item without an id is not addressable by any other tool, so it is
  // dropped from the list rather than emitted with a stubbed id (consistent with the ancestors
  // filtering pattern used by get_confluence_page/create_confluence_page).
  const children = (pages as RestChildPage[]).reduce<ChildPageOutput[]>((acc, page) => {
    const pageId = optionalString(page.id);
    if (pageId === undefined) return acc;

    const title = optionalString(page.title);
    const spaceKey = optionalString(page.space?.key);
    const type = optionalString(page.type);
    const pageStatus = optionalString(page.status);
    const position = optionalInteger(page.extensions?.position);
    const version = optionalPositiveInteger(page.version?.number);

    acc.push({
      pageId,
      ...(title !== undefined ? { title } : {}),
      ...(spaceKey !== undefined ? { spaceKey } : {}),
      ...(type !== undefined ? { type } : {}),
      ...(pageStatus !== undefined ? { status: pageStatus } : {}),
      ...(position !== undefined ? { position } : {}),
      ...(version !== undefined ? { version } : {}),
      url: buildPageUiUrl(cfg.baseUrl, String(page._links?.webui ?? ""), pageId),
    });
    return acc;
  }, []);

  return structuredSuccess({
    parentPageId: resolvedId,
    childCount: children.length,
    children,
  });
}
