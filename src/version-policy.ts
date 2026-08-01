import { ToolError } from "./tool-error.js";

/**
 * Optimistic-concurrency guard shared by every write tool: the caller must echo back the page
 * version it read (`expectedVersion`), and the write is refused when Confluence meanwhile
 * reports a different one. This is what prevents silently overwriting a concurrent edit.
 */
export function parseExpectedVersion(value: unknown): number {
  const expectedVersion = Number(value);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new ToolError(
      "InvalidParams",
      "expectedVersion is required (integer >= 1, the page version you read with get_confluence_page)"
    );
  }
  return expectedVersion;
}

/**
 * The message is addressed to the calling LLM, not just a human: it spells out the recovery
 * procedure and explicitly forbids a blind retry, because retrying with the same
 * `expectedVersion` (or the freshly reported one, without re-reading the content) would
 * overwrite the other author's edit - the exact failure this check exists to prevent.
 */
export function buildVersionMismatchError(expectedVersion: number, actualVersion: number): string {
  return (
    `Version mismatch: expectedVersion=${expectedVersion}, but Confluence now reports version=${actualVersion}. ` +
    `The page has been modified since you last read it. STOP - do NOT retry blindly. ` +
    `Ask the user how to proceed (typically: re-read the page with get_confluence_page, ` +
    `re-apply the intended changes on top of the new content, and retry with the new expectedVersion).`
  );
}
