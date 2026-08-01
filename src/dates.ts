import { ToolError } from "./tool-error.js";

// Ajv's `format: date-time` already rejects most malformed strings; this regex additionally
// enforces the timezone-required rule from D6/R2 (research allows bare "Z" or numeric offsets only).
const ISO_DATETIME_WITH_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export interface ParsedDateTime {
  /** Original, validated ISO 8601 string (kept as-is for CQL literal construction). */
  raw: string;
  /** Epoch milliseconds, for from/to comparisons. */
  epochMs: number;
}

/** Validates an ISO 8601 datetime string with a mandatory timezone (Z or ±HH:MM). Throws InvalidParams otherwise. */
export function parseIsoDateTimeWithTz(value: unknown, fieldName: string): ParsedDateTime {
  const raw = String(value ?? "").trim();
  if (!ISO_DATETIME_WITH_TZ.test(raw)) {
    throw new ToolError(
      "InvalidParams",
      `${fieldName} must be an ISO 8601 datetime with an explicit timezone (Z or \u00b1HH:MM), e.g. 2026-08-01T00:00:00Z`
    );
  }
  const epochMs = Date.parse(raw);
  if (!Number.isFinite(epochMs)) {
    throw new ToolError("InvalidParams", `${fieldName} is not a valid datetime`);
  }
  return { raw, epochMs };
}

/**
 * Cross-field bound check for a from/to pair. `From` is inclusive, `To` is exclusive (research decision),
 * so the pair is only valid when `from < to`. No-op when either side is absent.
 */
export function assertFromBeforeTo(
  fromField: string,
  fromValue: string | undefined,
  toField: string,
  toValue: string | undefined
): void {
  if (fromValue === undefined || toValue === undefined) return;
  const from = parseIsoDateTimeWithTz(fromValue, fromField);
  const to = parseIsoDateTimeWithTz(toValue, toField);
  if (from.epochMs >= to.epochMs) {
    throw new ToolError("InvalidParams", `${fromField} must be earlier than ${toField}`);
  }
}
