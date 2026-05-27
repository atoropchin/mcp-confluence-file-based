import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

export function parseExpectedVersion(value: unknown): number {
  const expectedVersion = Number(value);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new McpError(
      ErrorCode.InvalidParams,
      "expectedVersion is required (integer >= 1, the page version you read with get_confluence_page)"
    );
  }
  return expectedVersion;
}

export function buildVersionMismatchError(expectedVersion: number, actualVersion: number): string {
  return (
    `Version mismatch: expectedVersion=${expectedVersion}, but Confluence now reports version=${actualVersion}. ` +
    `The page has been modified since you last read it. STOP - do NOT retry blindly. ` +
    `Ask the user how to proceed (typically: re-read the page with get_confluence_page, ` +
    `re-apply the intended changes on top of the new content, and retry with the new expectedVersion).`
  );
}
