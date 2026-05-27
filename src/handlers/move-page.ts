import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { fetchPageJsonById, formatFetchError, movePage, publicErrorSnippet } from "../confluence-api.js";
import { errorContent, textContent } from "../responses.js";
import { resolvePageIdFromCustomArgs } from "../page-ref.js";
import { buildVersionMismatchError, parseExpectedVersion } from "../version-policy.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface ConfluencePage {
  id: string;
  type: string;
  title: string;
  space: { key: string };
  body?: { storage?: { value?: string } };
  version?: { number?: number };
  _links?: { webui?: string };
}

export async function handleMoveConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const expectedVersion = parseExpectedVersion(args?.expectedVersion);
    const pageResolved = await resolvePageIdFromCustomArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      "pageUrl",
      "pageId",
      false,
      resolveDeps
    );
    if (pageResolved.earlyReturn?.isError) return pageResolved.earlyReturn;
    const pageId = pageResolved.resolvedId;
    if (!pageId) throw new McpError(ErrorCode.InvalidParams, "pageId is required (or provide pageUrl)");

    const newParentResolved = await resolvePageIdFromCustomArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      "newParentPageUrl",
      "newParentPageId",
      false,
      resolveDeps
    );
    if (newParentResolved.earlyReturn?.isError) return newParentResolved.earlyReturn;
    const newParentId = newParentResolved.resolvedId;
    if (!newParentId) {
      throw new McpError(ErrorCode.InvalidParams, "newParentPageId is required (or provide newParentPageUrl)");
    }
    if (String(pageId) === String(newParentId)) {
      throw new McpError(ErrorCode.InvalidParams, "pageId and newParentPageId must be different");
    }

    const pageResult = await fetchPageJsonById(cfg.baseUrl, pageId, cfg.pat, cfg.insecureTls);
    if (pageResult.status !== 200 || !pageResult.json) {
      return errorContent(`Failed to fetch page to move: HTTP ${pageResult.status}\n\n${pageResult.text}`);
    }

    const currentPage = pageResult.json as ConfluencePage;
    const actualVersion = currentPage.version?.number ?? 0;
    if (actualVersion !== expectedVersion) {
      return errorContent(buildVersionMismatchError(expectedVersion, actualVersion));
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
      return errorContent(
        `Failed to move page: HTTP ${movedResult.status}\n\nUpstream details: ${publicErrorSnippet(movedResult.text)}`
      );
    }

    const moved = movedResult.json as ConfluencePage;
    const webui = moved._links?.webui || `/pages/viewpage.action?pageId=${pageId}`;
    return textContent(
      `Successfully moved page. Attachments remain with the same page.\n` +
        `Title: ${moved.title}\nPageId: ${pageId}\nNewParentPageId: ${newParentId}\nLink: ${cfg.baseUrl}${webui}`
    );
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Move error: ${formatFetchError(e).message}`);
  }
}
