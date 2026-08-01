import { readBodyFromFile } from "../cache.js";
import { fetchPageJsonById, formatFetchError, publicErrorSnippet, updatePage } from "../confluence-api.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { buildVersionMismatchError, parseExpectedVersion } from "../version-policy.js";
import { buildPageUiUrl } from "../links.js";
import { firstNonEmpty } from "../env.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface ConfluencePage {
  id: string;
  type: string;
  status?: string;
  title: string;
  space: { key: string };
  version?: { number?: number; minorEdit?: boolean; message?: string; when?: string };
  _links?: { webui?: string };
}

export async function handleUpdateConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const bodyFile = firstNonEmpty(args?.bodyFile);
  if (!bodyFile) {
    throw new ToolError("InvalidParams", "bodyFile is required (absolute path to a file with storage XHTML body)");
  }

  const expectedVersion = parseExpectedVersion(args?.expectedVersion);
  const minorEdit = args?.minorEdit === true;
  const versionComment = firstNonEmpty(args?.versionComment);
  const newContent = readBodyFromFile(bodyFile, cfg.bodyFileMaxBytes);

  try {
    const { resolvedId, firstResult } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    let currentPage = (firstResult as unknown as ConfluencePage) ?? null;
    if (!currentPage) {
      const { status, text, json } = await fetchPageJsonById(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
      if (status !== 200 || !json) {
        return structuredError("UpstreamError", `Failed to fetch current page state: HTTP ${status}\n\n${text}`);
      }
      currentPage = json as ConfluencePage;
    }

    const actualVersion = currentPage.version?.number ?? 0;
    if (actualVersion !== expectedVersion) {
      return structuredError("VersionMismatch", buildVersionMismatchError(expectedVersion, actualVersion));
    }

    const newVersion = actualVersion + 1;
    const pageId = currentPage.id || resolvedId;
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
      return structuredError(
        "UpstreamError",
        `Failed to update page: HTTP ${putResult.status}\n\nUpstream details: ${publicErrorSnippet(putResult.text)}`
      );
    }

    const resData = putResult.json as ConfluencePage;
    const link = buildPageUiUrl(cfg.baseUrl, String(resData._links?.webui ?? ""), String(pageId));

    return structuredSuccess({
      pageId: String(pageId),
      title: String(resData.title ?? currentPage.title ?? ""),
      type: String(resData.type ?? currentPage.type ?? ""),
      status: String(resData.status ?? ""),
      spaceKey: String(resData.space?.key ?? currentPage.space.key ?? ""),
      currentVersion: actualVersion,
      version: Number(resData.version?.number ?? newVersion),
      minorEdit: Boolean(resData.version?.minorEdit ?? minorEdit),
      versionMessage: String(resData.version?.message ?? versionComment ?? ""),
      versionWhen: String(resData.version?.when ?? ""),
      link,
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Update error: ${formatFetchError(e).message}`);
  }
}
