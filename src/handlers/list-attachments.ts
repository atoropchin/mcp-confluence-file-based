import { fetchPageAttachments, formatFetchError } from "../confluence-api.js";
import { mapAttachmentRecord, type RestAttachmentRecord } from "../attachments.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

/** Tool-level hard cap for returned attachments (D5); not configurable via ENV (see plan 04). */
const ATTACHMENT_HARD_CAP = 100;

export async function handleListConfluencePageAttachments(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    const { status, text, attachments } = await fetchPageAttachments(
      cfg.baseUrl,
      resolvedId,
      cfg.pat,
      cfg.insecureTls,
      ATTACHMENT_HARD_CAP
    );
    if (status !== 200) {
      return structuredError("UpstreamError", `Error listing attachments: HTTP ${status}\n\n${text}`);
    }

    const mapped = await Promise.all(
      (attachments as RestAttachmentRecord[]).map((record) =>
        mapAttachmentRecord(cfg.baseUrl, cfg.pat, cfg.insecureTls, record)
      )
    );

    return structuredSuccess({
      pageId: resolvedId,
      attachmentCount: mapped.length,
      attachments: mapped,
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Fetch error: ${formatFetchError(e).message}`);
  }
}
