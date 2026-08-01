import { readBodyFromFile } from "../cache.js";
import { fetchPageJsonById, publicErrorSnippet, updatePage } from "../confluence-api.js";
import { errorResult, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { buildVersionMismatchError, parseExpectedVersion } from "../version-policy.js";
import { buildPageUiUrl } from "../links.js";
import { firstNonEmpty } from "../env.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface ConfluencePage {
  id?: unknown;
  type?: unknown;
  status?: string;
  title?: unknown;
  space?: { key?: string };
  version?: { number?: unknown; minorEdit?: unknown; message?: unknown; when?: unknown };
  _links?: { webui?: unknown };
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Same as optionalString, but for fields constrained by a non-empty format (e.g. `format: date-time`
 * in the output schema): an empty string from Confluence is treated as "not returned" rather than a
 * value to pass through, since "" would fail the format check and blow up output validation.
 */
function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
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

  const { resolvedId, firstResult } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  let currentPage = (firstResult as unknown as ConfluencePage) ?? null;
  if (!currentPage) {
    const { status, text, json } = await fetchPageJsonById(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (status !== 200 || !json) {
      return errorResult(
        "UpstreamError",
        `Failed to fetch current page state: HTTP ${status}\n\n${publicErrorSnippet(text)}`
      );
    }
    currentPage = json as ConfluencePage;
  }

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
  const pageId = typeof currentPage.id === "string" && currentPage.id !== "" ? currentPage.id : resolvedId;
  const putResult = await updatePage(cfg.baseUrl, cfg.pat, cfg.insecureTls, {
    pageId,
    pageType,
    title: pageTitle,
    spaceKey: pageSpaceKey,
    bodyStorage: newContent,
    versionNumber: newVersion,
    minorEdit,
    versionMessage: versionComment || "",
  });
  if (putResult.status !== 200 || !putResult.json) {
    return errorResult(
      "UpstreamError",
      `Failed to update page: HTTP ${putResult.status}\n\nUpstream details: ${publicErrorSnippet(putResult.text)}`
    );
  }

  const resData = putResult.json as ConfluencePage;
  // The PUT response to a write can be truncated (no expand), so link/pageId/version are derived
  // from values we already know are correct (the request we just sent successfully), not from resData.
  const link = buildPageUiUrl(cfg.baseUrl, String(resData._links?.webui ?? ""), String(pageId));

  const title = optionalString(resData.title);
  const type = optionalString(resData.type);
  const status = optionalString(resData.status);
  const spaceKey = optionalString(resData.space?.key);
  const versionMinorEdit = optionalBoolean(resData.version?.minorEdit);
  const versionMessage = optionalString(resData.version?.message);
  const versionWhen = optionalNonEmptyString(resData.version?.when);

  return structuredSuccess({
    pageId: String(pageId),
    currentVersion: actualVersion,
    version: newVersion,
    ...(title !== undefined ? { title } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(spaceKey !== undefined ? { spaceKey } : {}),
    ...(versionMinorEdit !== undefined ? { minorEdit: versionMinorEdit } : {}),
    ...(versionMessage !== undefined ? { versionMessage } : {}),
    ...(versionWhen !== undefined ? { versionWhen } : {}),
    link,
  });
}
