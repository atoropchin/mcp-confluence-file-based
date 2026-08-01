import { fetchAttachmentById } from "./confluence-api.js";

export interface RestAttachmentRecord {
  id?: unknown;
  title?: unknown;
  metadata?: { mediaType?: unknown };
  extensions?: { fileSize?: unknown };
  version?: { number?: unknown; when?: unknown };
  history?: { createdDate?: unknown };
}

export interface MappedAttachment {
  attachmentId: string;
  filename: string;
  mediaType: string;
  fileSize: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * R3: the create-attachment endpoint responds with `{results: [attachment]}`, while the
 * new-version `/data` endpoint responds with a bare attachment object. Parse both shapes
 * defensively instead of assuming one envelope.
 */
export function extractAttachmentRecord(json: unknown): RestAttachmentRecord | null {
  if (!json || typeof json !== "object") return null;
  const obj = json as { results?: unknown; id?: unknown };
  if (Array.isArray(obj.results)) {
    const first = obj.results[0];
    return first && typeof first === "object" ? (first as RestAttachmentRecord) : null;
  }
  if ("id" in obj) return obj as RestAttachmentRecord;
  return null;
}

function hasHistoryAndVersion(record: RestAttachmentRecord): boolean {
  return Boolean(record.history?.createdDate) && record.version?.number !== undefined && Boolean(record.version?.when);
}

/**
 * Maps a raw REST attachment record to the tool-facing `Attachment` metadata contract. If the
 * record is missing `history`/`version` (seen on some upload responses, R3), performs a
 * follow-up GET with `expand=history,version` before mapping.
 */
export async function mapAttachmentRecord(
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  record: RestAttachmentRecord
): Promise<MappedAttachment> {
  let resolved = record;
  if (!hasHistoryAndVersion(resolved)) {
    const attachmentId = String(resolved.id ?? "");
    if (attachmentId) {
      const followUp = await fetchAttachmentById(baseUrl, attachmentId, pat, insecureTls);
      if (followUp.status === 200 && followUp.json) {
        resolved = followUp.json as RestAttachmentRecord;
      }
    }
  }

  return {
    attachmentId: String(resolved.id ?? ""),
    filename: String(resolved.title ?? ""),
    mediaType: String(resolved.metadata?.mediaType ?? ""),
    fileSize: Number(resolved.extensions?.fileSize ?? 0),
    version: Number(resolved.version?.number ?? 1),
    createdAt: String(resolved.history?.createdDate ?? ""),
    updatedAt: String(resolved.version?.when ?? ""),
  };
}
