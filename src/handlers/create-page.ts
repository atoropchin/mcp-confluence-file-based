import { readBodyFromFile } from "../cache.js";
import { createPage, fetchPageJsonById, formatFetchError } from "../confluence-api.js";
import { structuredError, structuredSuccess } from "../responses.js";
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
  id: string;
  title: string;
  type?: string;
  status?: string;
  space?: { key?: string; name?: string };
  version?: { number?: number };
  ancestors?: RestAncestor[];
  _links?: { webui?: string };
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

  try {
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
      return structuredError("UpstreamError", `Failed to fetch parent page state: HTTP ${parentPageResult.status}\n\n${parentPageResult.text}`);
    }

    const createResult = await createPage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
      title,
      parentId,
      spaceKey,
      bodyStorage,
    });
    if ((createResult.status !== 200 && createResult.status !== 201) || !createResult.json) {
      return structuredError("UpstreamError", `Failed to create page: HTTP ${createResult.status}\n\n${createResult.text}`);
    }

    const created = createResult.json as CreatedPageInfo;
    const createdId = String(created.id);
    const link = buildPageUiUrl(cfg.baseUrl, String(created._links?.webui ?? ""), createdId);
    const ancestors = Array.isArray(created.ancestors)
      ? created.ancestors.map((ancestor) => ({ pageId: String(ancestor?.id ?? ""), title: String(ancestor?.title ?? "") }))
      : [];

    return structuredSuccess({
      pageId: createdId,
      parentPageId: String(parentId),
      title: String(created.title ?? title),
      type: String(created.type ?? ""),
      status: String(created.status ?? ""),
      spaceKey: String(created.space?.key ?? spaceKey),
      spaceName: String(created.space?.name ?? ""),
      version: Number(created.version?.number ?? 1),
      ancestors,
      link,
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Create error: ${formatFetchError(e).message}`);
  }
}
