import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { readBodyFromFile } from "../cache.js";
import { createPage, fetchPageJsonById, formatFetchError } from "../confluence-api.js";
import { errorContent, textContent } from "../responses.js";
import { resolvePageIdFromCustomArgs } from "../page-ref.js";
import { firstNonEmpty } from "../env.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface ParentPageInfo {
  space?: { key?: string };
}

interface CreatedPageInfo {
  id: string;
  title: string;
  _links?: { webui?: string };
}

export async function handleCreateConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const title = firstNonEmpty(args?.title);
  if (!title) throw new McpError(ErrorCode.InvalidParams, "title is required");

  const bodyStorageFile = firstNonEmpty(args?.bodyStorageFile);
  if (!bodyStorageFile) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "bodyStorageFile is required (absolute path to a file with storage XHTML body; write `<p></p>` to a file if you need an empty page)"
    );
  }

  let bodyStorage: string;
  try {
    bodyStorage = readBodyFromFile(bodyStorageFile, cfg.bodyFileMaxBytes);
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Failed to read bodyStorageFile: ${formatFetchError(e).message}`);
  }

  try {
    const parentResolved = await resolvePageIdFromCustomArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      "parentPageUrl",
      "parentPageId",
      false,
      resolveDeps
    );
    if (parentResolved.earlyReturn?.isError) return parentResolved.earlyReturn;
    const parentId = parentResolved.resolvedId;
    if (!parentId) throw new McpError(ErrorCode.InvalidParams, "parentPageId is required (or provide parentPageUrl)");

    const parentPageResult = await fetchPageJsonById(cfg.baseUrl, parentId, cfg.pat, cfg.insecureTls);
    const parentJson = parentPageResult.json as ParentPageInfo | null;
    const spaceKey = parentJson?.space?.key;
    if (parentPageResult.status !== 200 || !spaceKey) {
      return errorContent(`Failed to fetch parent page state: HTTP ${parentPageResult.status}\n\n${parentPageResult.text}`);
    }

    const createResult = await createPage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
      title,
      parentId,
      spaceKey,
      bodyStorage,
    });
    if ((createResult.status !== 200 && createResult.status !== 201) || !createResult.json) {
      return errorContent(`Failed to create page: HTTP ${createResult.status}\n\n${createResult.text}`);
    }

    const created = createResult.json as CreatedPageInfo;
    const createdId = created.id;
    const webui = created._links?.webui || `/pages/viewpage.action?pageId=${createdId}`;
    return textContent(
      `Successfully created page.\nTitle: ${created.title}\nPageId: ${createdId}\nLink: ${cfg.baseUrl}${webui}`
    );
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Create error: ${formatFetchError(e).message}`);
  }
}
