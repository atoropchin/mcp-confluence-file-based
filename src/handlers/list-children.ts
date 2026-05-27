import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { fetchAllChildPages, formatFetchError } from "../confluence-api.js";
import { formatChildPagesList } from "../tools.js";
import { errorContent, textContent } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

export async function handleListConfluenceChildPages(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const { resolvedId, earlyReturn } = await resolvePageIdFromArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      resolveDeps
    );
    if (earlyReturn?.isError) return earlyReturn;

    const rawLimit = Number(args?.limit);
    const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
    const { status, text, pages } = await fetchAllChildPages(
      cfg.baseUrl,
      String(resolvedId),
      cfg.pat,
      cfg.insecureTls,
      limit,
      cfg.maxTotalChildPages
    );
    if (status !== 200) return errorContent(`Error listing child pages: HTTP ${status}\n\n${text}`);
    return textContent(formatChildPagesList(cfg.baseUrl, String(resolvedId), pages as Array<Record<string, unknown>>));
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Fetch error: ${formatFetchError(e).message}`);
  }
}
