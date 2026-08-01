import { fetchAllChildPages, formatFetchError } from "../confluence-api.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { buildPageUiUrl } from "../links.js";
import { ToolError } from "../tool-error.js";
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

/** Confluence DC may omit `extensions.position` or report a non-numeric value; the output contract requires an integer. */
function mapPosition(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export async function handleListConfluenceChildPages(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    const rawLimit = Number(args?.limit);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    const { status, text, pages } = await fetchAllChildPages(
      cfg.baseUrl,
      resolvedId,
      cfg.pat,
      cfg.insecureTls,
      limit,
      cfg.maxTotalPages
    );
    if (status !== 200) return structuredError("UpstreamError", `Error listing child pages: HTTP ${status}\n\n${text}`);

    const children = (pages as RestChildPage[]).map((page) => {
      const pageId = String(page.id ?? "");
      return {
        pageId,
        title: String(page.title ?? ""),
        spaceKey: String(page.space?.key ?? ""),
        type: String(page.type ?? ""),
        status: String(page.status ?? ""),
        position: mapPosition(page.extensions?.position),
        version: Number(page.version?.number ?? 0),
        url: buildPageUiUrl(cfg.baseUrl, String(page._links?.webui ?? ""), pageId),
      };
    });

    return structuredSuccess({
      parentPageId: resolvedId,
      childCount: children.length,
      children,
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Fetch error: ${formatFetchError(e).message}`);
  }
}
