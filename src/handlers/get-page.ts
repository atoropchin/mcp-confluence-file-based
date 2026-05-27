import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { fetchPageJsonById, formatFetchError } from "../confluence-api.js";
import { formatPageToolText } from "../tools.js";
import { errorContent, textContent } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

export async function handleGetConfluencePage(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const { resolvedId, earlyReturn, firstResult } = await resolvePageIdFromArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      resolveDeps
    );
    if (earlyReturn) return earlyReturn;
    if (firstResult) {
      return textContent(formatPageToolText(cfg.cacheDir, cfg.bodyFileMaxBytes, firstResult as unknown as Record<string, unknown>));
    }

    const { status, text, json } = await fetchPageJsonById(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls);
    if (status !== 200) return errorContent(`Error fetching page: HTTP ${status}\n\n${text}`);
    if (!json || typeof json !== "object") return errorContent("Error fetching page: empty or invalid JSON payload");
    return textContent(formatPageToolText(cfg.cacheDir, cfg.bodyFileMaxBytes, json as Record<string, unknown>));
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Fetch error: ${formatFetchError(e).message}`);
  }
}
