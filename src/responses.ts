import type { ToolErrorCode } from "./tool-error.js";
import type { ToolErrorResult, ToolSuccessResult } from "./types.js";

/** Successful tool result: content is always empty, structuredContent is a flat object matching outputSchema. */
export function structuredSuccess(payload: Record<string, unknown>): ToolSuccessResult {
  return { content: [], structuredContent: payload };
}

/** Error tool result: isError is set, the unified error contract is serialized into a single text block. */
export function errorResult(code: ToolErrorCode, message: string): ToolErrorResult {
  return { content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }], isError: true };
}
