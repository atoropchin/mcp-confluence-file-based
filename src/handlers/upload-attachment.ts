import path from "node:path";
import { readBinaryFile } from "../cache.js";
import {
  fetchAttachmentByFilename,
  formatFetchError,
  uploadAttachment,
  uploadAttachmentVersion,
} from "../confluence-api.js";
import { extractAttachmentRecord, mapAttachmentRecord, type RestAttachmentRecord } from "../attachments.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { firstNonEmpty } from "../env.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

export async function handleUploadConfluencePageAttachment(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const filePath = firstNonEmpty(args?.filePath);
  if (!filePath) {
    throw new ToolError("InvalidParams", "filePath is required (absolute path to the local file to upload)");
  }

  // Read and size-check the file before any Confluence request (acceptance criterion: reject
  // oversized files without contacting the upstream).
  const buffer = readBinaryFile(filePath, cfg.attachmentMaxBytes);
  const filename = path.basename(filePath);

  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    // D7: detect an existing attachment by exact filename before deciding create vs new-version.
    const existing = await fetchAttachmentByFilename(cfg.baseUrl, resolvedId, filename, cfg.pat, cfg.insecureTls);
    if (existing.status !== 200) {
      return structuredError(
        "UpstreamError",
        `Failed to check for an existing attachment: HTTP ${existing.status}\n\n${existing.text}`
      );
    }

    const matches = existing.results as RestAttachmentRecord[];
    if (matches.length > 1) {
      const ids = matches.map((a) => String(a.id ?? "")).join(", ");
      return structuredError(
        "UpstreamError",
        `Ambiguous filename ${JSON.stringify(filename)}: ${matches.length} attachments matched on page ${resolvedId} (IDs: ${ids}). Refusing to pick one; rename the local file or resolve the duplicate in Confluence.`
      );
    }

    const uploadResult =
      matches.length === 0
        ? await uploadAttachment(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls, { filename, buffer })
        : await uploadAttachmentVersion(
            cfg.baseUrl,
            resolvedId,
            String(matches[0].id ?? ""),
            cfg.pat,
            cfg.insecureTls,
            { filename, buffer }
          );

    if ((uploadResult.status !== 200 && uploadResult.status !== 201) || !uploadResult.json) {
      return structuredError(
        "UpstreamError",
        `Failed to upload attachment: HTTP ${uploadResult.status}\n\n${uploadResult.text}`
      );
    }

    const record = extractAttachmentRecord(uploadResult.json);
    if (!record) {
      return structuredError(
        "UpstreamError",
        "Attachment upload returned HTTP success but the response did not contain attachment data"
      );
    }

    const attachment = await mapAttachmentRecord(cfg.baseUrl, cfg.pat, cfg.insecureTls, record);

    return structuredSuccess({ pageId: resolvedId, attachment });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Upload error: ${formatFetchError(e).message}`);
  }
}
