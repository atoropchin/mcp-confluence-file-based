import { fetchPageJsonById, formatFetchError, movePage, publicErrorSnippet } from "../confluence-api.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromCustomArgs } from "../page-ref.js";
import { buildVersionMismatchError, parseExpectedVersion } from "../version-policy.js";
import { buildPageUiUrl } from "../links.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface RestAncestor {
  id?: unknown;
  title?: unknown;
}

interface ConfluencePage {
  id: string;
  type: string;
  status?: string;
  title: string;
  space: { key: string };
  body?: { storage?: { value?: string } };
  version?: { number?: number };
  ancestors?: RestAncestor[];
  _links?: { webui?: string };
}

export async function handleMoveConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const expectedVersion = parseExpectedVersion(args?.expectedVersion);
    const { resolvedId: pageId } = await resolvePageIdFromCustomArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      "pageUrl",
      "pageId",
      resolveDeps
    );

    const { resolvedId: newParentId } = await resolvePageIdFromCustomArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      "newParentPageUrl",
      "newParentPageId",
      resolveDeps
    );

    if (String(pageId) === String(newParentId)) {
      throw new ToolError("InvalidParams", "pageId and newParentPageId must be different");
    }

    const pageResult = await fetchPageJsonById(cfg.baseUrl, pageId, cfg.pat, cfg.insecureTls);
    if (pageResult.status !== 200 || !pageResult.json) {
      return structuredError("UpstreamError", `Failed to fetch page to move: HTTP ${pageResult.status}\n\n${pageResult.text}`);
    }

    const currentPage = pageResult.json as ConfluencePage;
    const actualVersion = currentPage.version?.number ?? 0;
    if (actualVersion !== expectedVersion) {
      return structuredError("VersionMismatch", buildVersionMismatchError(expectedVersion, actualVersion));
    }

    const movedResult = await movePage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
      pageId: currentPage.id || pageId,
      pageType: currentPage.type,
      title: currentPage.title,
      spaceKey: currentPage.space.key,
      bodyStorage: currentPage.body?.storage?.value || "<p></p>",
      newParentId,
      versionNumber: actualVersion + 1,
    });
    if (movedResult.status !== 200 || !movedResult.json) {
      return structuredError(
        "UpstreamError",
        `Failed to move page: HTTP ${movedResult.status}\n\nUpstream details: ${publicErrorSnippet(movedResult.text)}`
      );
    }

    const moved = movedResult.json as ConfluencePage;
    const resolvedPageId = String(moved.id || pageId);
    const link = buildPageUiUrl(cfg.baseUrl, String(moved._links?.webui ?? ""), resolvedPageId);
    const ancestors = Array.isArray(moved.ancestors)
      ? moved.ancestors.map((ancestor) => ({ pageId: String(ancestor?.id ?? ""), title: String(ancestor?.title ?? "") }))
      : [];

    return structuredSuccess({
      pageId: resolvedPageId,
      newParentPageId: String(newParentId),
      title: String(moved.title ?? currentPage.title ?? ""),
      type: String(moved.type ?? currentPage.type ?? ""),
      status: String(moved.status ?? ""),
      currentVersion: actualVersion,
      version: Number(moved.version?.number ?? actualVersion + 1),
      ancestors,
      link,
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Move error: ${formatFetchError(e).message}`);
  }
}
