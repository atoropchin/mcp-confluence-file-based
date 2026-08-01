import { fetchPageAttachments, publicErrorSnippet } from "../confluence-api.js";
import { mapAttachmentRecord, type MappedAttachment, type RestAttachmentRecord } from "../attachments.js";
import { errorResult, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

/** Tool-level hard cap for returned attachments; intentionally a fixed constant, not configurable via ENV. */
const ATTACHMENT_HARD_CAP = 100;

export async function handleListConfluencePageAttachments(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  const { status, text, attachments } = await fetchPageAttachments(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    ATTACHMENT_HARD_CAP
  );
  if (status !== 200) {
    return errorResult("UpstreamError", `Error listing attachments: HTTP ${status}\n\n${publicErrorSnippet(text)}`);
  }

  const mappedResults = await Promise.all(
    (attachments as RestAttachmentRecord[]).map((record) =>
      mapAttachmentRecord(cfg.baseUrl, cfg.pat, cfg.insecureTls, record)
    )
  );
  // Critical field: an attachment without a usable id is not addressable by other calls (e.g.
  // uploading a new version), so it is dropped from the list rather than emitted with a stubbed
  // id (consistent with the id-based filtering pattern used by the page list tools).
  const mapped = mappedResults.filter((a): a is MappedAttachment => a !== null);

  return structuredSuccess({
    pageId: resolvedId,
    attachmentCount: mapped.length,
    attachments: mapped,
  });
}
