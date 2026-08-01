import { readBodyFromFile } from "../cache.js";
import { createPage, fetchPageJsonById, publicErrorSnippet } from "../confluence-api.js";
import { errorResult, structuredSuccess } from "../responses.js";
import { resolvePageIdFromCustomArgs } from "../page-ref.js";
import { buildPageUiUrl } from "../links.js";
import { firstNonEmpty } from "../env.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface RestAncestor {
  id?: unknown;
  title?: unknown;
}

interface ParentPageInfo {
  space?: { key?: string };
}

interface CreatedPageInfo {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  status?: unknown;
  space?: { key?: unknown; name?: unknown };
  version?: { number?: unknown };
  ancestors?: RestAncestor[];
  _links?: { webui?: unknown };
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function handleCreateConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const title = firstNonEmpty(args?.title);
  if (!title) throw new ToolError("InvalidParams", "title is required");

  const bodyFile = firstNonEmpty(args?.bodyFile);
  if (!bodyFile) {
    throw new ToolError(
      "InvalidParams",
      "bodyFile is required (absolute path to a file with storage XHTML body; write `<p></p>` to a file if you need an empty page)"
    );
  }

  const bodyStorage = readBodyFromFile(bodyFile, cfg.bodyFileMaxBytes);

  const { resolvedId: parentId } = await resolvePageIdFromCustomArgs(
    args,
    cfg.baseUrl,
    cfg.pat,
    cfg.insecureTls,
    "parentPageUrl",
    "parentPageId",
    resolveDeps
  );

  const parentPageResult = await fetchPageJsonById(cfg.baseUrl, parentId, cfg.pat, cfg.insecureTls);
  const parentJson = parentPageResult.json as ParentPageInfo | null;
  const spaceKey = parentJson?.space?.key;
  if (parentPageResult.status !== 200 || !spaceKey) {
    return errorResult(
      "UpstreamError",
      `Failed to fetch parent page state: HTTP ${parentPageResult.status}\n\n${publicErrorSnippet(parentPageResult.text)}`
    );
  }

  const createResult = await createPage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
    title,
    parentId,
    spaceKey,
    bodyStorage,
  });
  if ((createResult.status !== 200 && createResult.status !== 201) || !createResult.json) {
    return errorResult(
      "UpstreamError",
      `Failed to create page: HTTP ${createResult.status}\n\n${publicErrorSnippet(createResult.text)}`
    );
  }

  const created = createResult.json as CreatedPageInfo;

  // Critical field: this is the only way to learn the id of the page that was just created.
  const createdId = optionalString(created.id);
  if (createdId === undefined) {
    return errorResult("UpstreamError", "Confluence response is missing id (created page id)");
  }

  const link = buildPageUiUrl(cfg.baseUrl, String(created._links?.webui ?? ""), createdId);

  // title and spaceKey are already known from validated inputs (the caller's title, and the
  // parent's space we just confirmed above), so we fall back to them if the create response omits them.
  const createdTitle = optionalString(created.title) ?? title;
  const createdSpaceKey = optionalString(created.space?.key) ?? spaceKey;
  const createdSpaceName = optionalString(created.space?.name);
  const type = optionalString(created.type);
  const status = optionalString(created.status);

  const createdVersionRaw = created.version?.number;
  const version =
    typeof createdVersionRaw === "number" && Number.isFinite(createdVersionRaw) && createdVersionRaw >= 1
      ? createdVersionRaw
      : 1; // Confluence always creates new content starting at version 1.

  const ancestors = Array.isArray(created.ancestors)
    ? created.ancestors.reduce<Array<{ pageId: string; title?: string }>>((acc, ancestor) => {
        const ancestorId = optionalString(ancestor?.id);
        if (ancestorId === undefined) return acc;
        const ancestorTitle = optionalString(ancestor?.title);
        acc.push(ancestorTitle !== undefined ? { pageId: ancestorId, title: ancestorTitle } : { pageId: ancestorId });
        return acc;
      }, [])
    : undefined;

  return structuredSuccess({
    pageId: createdId,
    parentPageId: String(parentId),
    title: createdTitle,
    spaceKey: createdSpaceKey,
    version,
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(createdSpaceName !== undefined ? { spaceName: createdSpaceName } : {}),
    ...(ancestors !== undefined ? { ancestors } : {}),
    link,
  });
}
