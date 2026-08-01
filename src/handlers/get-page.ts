import { fetchPageJsonById, publicErrorSnippet } from "../confluence-api.js";
import { errorResult, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { sha256Hex, writeBodyToCache } from "../cache.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface RestAncestor {
  id?: unknown;
  title?: unknown;
}

interface RestPage {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  status?: unknown;
  space?: { key?: unknown; name?: unknown };
  version?: { number?: unknown; minorEdit?: unknown; message?: unknown; when?: unknown };
  history?: { createdDate?: unknown };
  ancestors?: RestAncestor[];
  body?: { storage?: { value?: unknown } };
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

export async function handleGetConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;

  const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  const { status, text, json } = await fetchPageJsonById(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
  if (status !== 200) {
    return errorResult("UpstreamError", `Error fetching page: HTTP ${status}\n\n${publicErrorSnippet(text)}`);
  }
  if (!json || typeof json !== "object") {
    return errorResult("UpstreamError", "Error fetching page: empty or invalid JSON payload");
  }

  const page = json as RestPage;

  // Critical fields: without these the result would be meaningless or unsafe to act on,
  // so we fail fast with a clear message instead of letting a stubbed value slip through
  // (and instead of relying on output-schema validation to catch it after the fact).
  const spaceKey = optionalString(page.space?.key);
  if (spaceKey === undefined) {
    return errorResult("UpstreamError", "Confluence response is missing space.key (page space)");
  }

  const versionNumberRaw = page.version?.number;
  if (typeof versionNumberRaw !== "number" || !Number.isFinite(versionNumberRaw) || versionNumberRaw < 1) {
    return errorResult("UpstreamError", "Confluence response is missing version.number (page version)");
  }
  const versionNumber = versionNumberRaw;

  const bodyValue = page.body?.storage?.value;
  if (typeof bodyValue !== "string") {
    return errorResult("UpstreamError", "Confluence response is missing body.storage.value (page content)");
  }

  // pageId falls back to the already-resolved/validated request id, not a fabricated
  // placeholder: resolvePageIdFromArgs guarantees resolvedId is a non-empty real id.
  const pageId = String(page.id ?? resolvedId);

  const ancestors = Array.isArray(page.ancestors)
    ? page.ancestors.reduce<Array<{ pageId: string; title?: string }>>((acc, ancestor) => {
        const ancestorId = optionalString(ancestor?.id);
        if (ancestorId === undefined) return acc;
        const ancestorTitle = optionalString(ancestor?.title);
        acc.push(ancestorTitle !== undefined ? { pageId: ancestorId, title: ancestorTitle } : { pageId: ancestorId });
        return acc;
      }, [])
    : undefined;

  const bodyFile = writeBodyToCache(cfg.cacheDir, cfg.bodyFileMaxBytes, "get", pageId, versionNumber, bodyValue);

  const title = optionalString(page.title);
  const type = optionalString(page.type);
  const pageStatus = optionalString(page.status);
  const spaceName = optionalString(page.space?.name);
  const versionMinorEdit = optionalBoolean(page.version?.minorEdit);
  const versionMessage = optionalString(page.version?.message);
  const versionWhen = optionalNonEmptyString(page.version?.when);
  const createdDate = optionalNonEmptyString(page.history?.createdDate);

  return structuredSuccess({
    pageId,
    spaceKey,
    version: versionNumber,
    ...(title !== undefined ? { title } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(pageStatus !== undefined ? { status: pageStatus } : {}),
    ...(spaceName !== undefined ? { spaceName } : {}),
    ...(versionMinorEdit !== undefined ? { versionMinorEdit } : {}),
    ...(versionMessage !== undefined ? { versionMessage } : {}),
    ...(versionWhen !== undefined ? { versionWhen } : {}),
    ...(createdDate !== undefined ? { createdDate } : {}),
    ...(ancestors !== undefined ? { ancestors } : {}),
    bodyFile,
    bodyBytes: Buffer.byteLength(bodyValue, "utf8"),
    bodySha256: sha256Hex(bodyValue),
  });
}
