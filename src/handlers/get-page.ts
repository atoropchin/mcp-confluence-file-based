import { fetchPageJsonById, formatFetchError } from "../confluence-api.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { sha256Hex, writeBodyToCache } from "../cache.js";
import { ToolError } from "../tool-error.js";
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

export async function handleGetConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;

  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    const { status, text, json } = await fetchPageJsonById(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (status !== 200) return structuredError("UpstreamError", `Error fetching page: HTTP ${status}\n\n${text}`);
    if (!json || typeof json !== "object") {
      return structuredError("UpstreamError", "Error fetching page: empty or invalid JSON payload");
    }

    const page = json as RestPage;
    const body = page.body?.storage?.value ? String(page.body.storage.value) : "";
    const pageId = String(page.id ?? resolvedId);
    const versionNumber = Number(page.version?.number ?? 0);
    const ancestors = Array.isArray(page.ancestors)
      ? page.ancestors.map((ancestor) => ({
          pageId: String(ancestor?.id ?? ""),
          title: String(ancestor?.title ?? ""),
        }))
      : [];

    const bodyFile = writeBodyToCache(cfg.cacheDir, cfg.bodyFileMaxBytes, "get", pageId, versionNumber, body);

    return structuredSuccess({
      pageId,
      title: String(page.title ?? ""),
      type: String(page.type ?? ""),
      status: String(page.status ?? ""),
      spaceKey: String(page.space?.key ?? ""),
      spaceName: String(page.space?.name ?? ""),
      version: versionNumber,
      versionMinorEdit: Boolean(page.version?.minorEdit ?? false),
      versionMessage: String(page.version?.message ?? ""),
      versionWhen: String(page.version?.when ?? ""),
      createdDate: String(page.history?.createdDate ?? ""),
      ancestors,
      bodyFile,
      bodyBytes: Buffer.byteLength(body, "utf8"),
      bodySha256: sha256Hex(body),
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Fetch error: ${formatFetchError(e).message}`);
  }
}
