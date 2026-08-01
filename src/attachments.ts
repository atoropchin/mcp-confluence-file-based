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
  filename?: string;
  mediaType?: string;
  fileSize?: number;
  version?: number;
  createdAt?: string;
  updatedAt?: string;
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Same as optionalString, but for fields constrained by a non-empty format (e.g. `format: date-time`
 * or `minLength: 1` in the output schema): an empty string from Confluence is treated as "not
 * returned" rather than a value to pass through, since "" would fail the format/length check and
 * blow up output validation.
 */
function optionalNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function optionalPositiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.trunc(value) : undefined;
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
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
 *
 * Critical field: `attachmentId` is what other calls (e.g. new-version upload) address the
 * attachment by, so a record without a usable id returns `null` instead of a stubbed id; callers
 * decide whether that means dropping the item (list) or failing the call (upload).
 */
export async function mapAttachmentRecord(
  baseUrl: string,
  pat: string,
  insecureTls: boolean,
  record: RestAttachmentRecord
): Promise<MappedAttachment | null> {
  let resolved = record;
  if (!hasHistoryAndVersion(resolved)) {
    const initialId = optionalString(resolved.id);
    if (initialId !== undefined) {
      const followUp = await fetchAttachmentById(baseUrl, initialId, pat, insecureTls);
      if (followUp.status === 200 && followUp.json) {
        resolved = followUp.json as RestAttachmentRecord;
      }
    }
  }

  const attachmentId = optionalString(resolved.id);
  if (attachmentId === undefined) return null;

  const filename = optionalNonEmptyString(resolved.title);
  const mediaType = optionalNonEmptyString(resolved.metadata?.mediaType);
  const fileSize = optionalNonNegativeInteger(resolved.extensions?.fileSize);
  const version = optionalPositiveInteger(resolved.version?.number);
  const createdAt = optionalNonEmptyString(resolved.history?.createdDate);
  const updatedAt = optionalNonEmptyString(resolved.version?.when);

  return {
    attachmentId,
    ...(filename !== undefined ? { filename } : {}),
    ...(mediaType !== undefined ? { mediaType } : {}),
    ...(fileSize !== undefined ? { fileSize } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
}
