import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { readBodyFromFile } from "../cache.js";
import { fetchPageJsonById, formatFetchError, publicErrorSnippet, updatePage } from "../confluence-api.js";
import { errorContent, textContent } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { buildVersionMismatchError, parseExpectedVersion } from "../version-policy.js";
import { firstNonEmpty } from "../env.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface ConfluencePage {
  id: string;
  type: string;
  title: string;
  space: { key: string };
  version?: { number?: number };
  _links?: { webui?: string };
}

export async function handleUpdateConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const newContentFile = firstNonEmpty(args?.newContentFile);
  if (!newContentFile) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "newContentFile is required (absolute path to a file with storage XHTML body)"
    );
  }

  const expectedVersion = parseExpectedVersion(args?.expectedVersion);
  const minorEdit = args?.minorEdit === true;
  const versionComment = firstNonEmpty(args?.versionComment);

  let newContent: string;
  try {
    newContent = readBodyFromFile(newContentFile, cfg.bodyFileMaxBytes);
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Failed to read newContentFile: ${formatFetchError(e).message}`);
  }

  try {
    const { resolvedId, earlyReturn, firstResult } = await resolvePageIdFromArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      resolveDeps
    );
    if (earlyReturn?.isError) return earlyReturn;

    let currentPage = (firstResult as unknown as ConfluencePage) ?? null;
    if (!currentPage) {
      const { status, text, json } = await fetchPageJsonById(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls);
      if (status !== 200 || !json) return errorContent(`Failed to fetch current page state: HTTP ${status}\n\n${text}`);
      currentPage = json as ConfluencePage;
    }

    const actualVersion = currentPage.version?.number ?? 0;
    if (actualVersion !== expectedVersion) {
      return errorContent(buildVersionMismatchError(expectedVersion, actualVersion));
    }

    const newVersion = actualVersion + 1;
    const pageId = currentPage.id || String(resolvedId);
    const putResult = await updatePage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
      pageId,
      pageType: currentPage.type,
      title: currentPage.title,
      spaceKey: currentPage.space.key,
      bodyStorage: newContent,
      versionNumber: newVersion,
      minorEdit,
      versionMessage: versionComment || "",
    });
    if (putResult.status !== 200 || !putResult.json) {
      return errorContent(
        `Failed to update page: HTTP ${putResult.status}\n\nUpstream details: ${publicErrorSnippet(putResult.text)}`
      );
    }

    const resData = putResult.json as ConfluencePage;
    const link = `${cfg.baseUrl}${resData._links?.webui || `/pages/viewpage.action?pageId=${pageId}`}`;
    return textContent(`Successfully updated page to version ${newVersion}.\nMinor edit: ${minorEdit}\nLink: ${link}`);
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Update error: ${formatFetchError(e).message}`);
  }
}
