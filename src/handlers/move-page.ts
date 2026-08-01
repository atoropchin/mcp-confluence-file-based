import { fetchPageJsonById, movePage, publicErrorSnippet } from "../confluence-api.js";
import { errorResult, structuredSuccess } from "../responses.js";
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
  id?: unknown;
  type?: unknown;
  status?: unknown;
  title?: unknown;
  space?: { key?: string };
  body?: { storage?: { value?: string } };
  version?: { number?: unknown };
  ancestors?: RestAncestor[];
  _links?: { webui?: unknown };
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function handleMoveConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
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
    return errorResult(
      "UpstreamError",
      `Failed to fetch page to move: HTTP ${pageResult.status}\n\n${publicErrorSnippet(pageResult.text)}`
    );
  }

  const currentPage = pageResult.json as ConfluencePage;

  // Critical field: without a real current version, the expectedVersion comparison below would
  // be meaningless (and could misreport a version mismatch instead of the real problem).
  const actualVersionRaw = currentPage.version?.number;
  if (typeof actualVersionRaw !== "number" || !Number.isFinite(actualVersionRaw) || actualVersionRaw < 1) {
    return errorResult("UpstreamError", "Confluence response is missing version.number (page version)");
  }
  const actualVersion = actualVersionRaw;
  if (actualVersion !== expectedVersion) {
    return errorResult("VersionMismatch", buildVersionMismatchError(expectedVersion, actualVersion));
  }

  const bodyStorage = currentPage.body?.storage?.value;
  if (!bodyStorage) {
    return errorResult(
      "UpstreamError",
      "cannot read body of the page being moved (body.storage.value missing in Confluence response); move aborted to avoid overwriting page content"
    );
  }

  // Critical fields: the write payload below cannot be built safely without these; an
  // unguarded access would throw a raw TypeError instead of a clean UpstreamError.
  const pageType = currentPage.type;
  if (typeof pageType !== "string" || pageType === "") {
    return errorResult("UpstreamError", "Confluence response is missing type (page type)");
  }
  const pageTitle = currentPage.title;
  if (typeof pageTitle !== "string" || pageTitle === "") {
    return errorResult("UpstreamError", "Confluence response is missing title (page title)");
  }
  const pageSpaceKey = currentPage.space?.key;
  if (typeof pageSpaceKey !== "string" || pageSpaceKey === "") {
    return errorResult("UpstreamError", "Confluence response is missing space.key (page space)");
  }

  const newVersion = actualVersion + 1;
  const movedResult = await movePage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
    pageId: typeof currentPage.id === "string" && currentPage.id !== "" ? currentPage.id : pageId,
    pageType,
    title: pageTitle,
    spaceKey: pageSpaceKey,
    bodyStorage,
    newParentId,
    versionNumber: newVersion,
  });
  if (movedResult.status !== 200 || !movedResult.json) {
    return errorResult(
      "UpstreamError",
      `Failed to move page: HTTP ${movedResult.status}\n\nUpstream details: ${publicErrorSnippet(movedResult.text)}`
    );
  }

  const moved = movedResult.json as ConfluencePage;
  // The PUT response to a write can be truncated (no expand), so link/pageId/version are derived
  // from values we already know are correct (the request we just sent successfully), not from moved.
  const resolvedPageId = typeof moved.id === "string" && moved.id !== "" ? moved.id : pageId;
  const link = buildPageUiUrl(cfg.baseUrl, String(moved._links?.webui ?? ""), resolvedPageId);

  const title = optionalString(moved.title);
  const type = optionalString(moved.type);
  const status = optionalString(moved.status);
  const ancestors = Array.isArray(moved.ancestors)
    ? moved.ancestors.reduce<Array<{ pageId: string; title?: string }>>((acc, ancestor) => {
        const ancestorId = optionalString(ancestor?.id);
        if (ancestorId === undefined) return acc;
        const ancestorTitle = optionalString(ancestor?.title);
        acc.push(ancestorTitle !== undefined ? { pageId: ancestorId, title: ancestorTitle } : { pageId: ancestorId });
        return acc;
      }, [])
    : undefined;

  return structuredSuccess({
    pageId: resolvedPageId,
    newParentPageId: String(newParentId),
    currentVersion: actualVersion,
    version: newVersion,
    ...(title !== undefined ? { title } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(ancestors !== undefined ? { ancestors } : {}),
    link,
  });
}
