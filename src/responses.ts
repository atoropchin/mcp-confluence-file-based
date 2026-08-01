import type { ToolErrorCode } from "./tool-error.js";
import type { ToolErrorResult, ToolSuccessResult } from "./types.js";

/** Successful tool result: content is always empty, structuredContent is a flat object matching outputSchema. */
export function structuredSuccess(payload: Record<string, unknown>): ToolSuccessResult {
  return { content: [], structuredContent: payload };
}

/** Error tool result: isError is set, structuredContent follows the unified error contract. */
export function structuredError(code: ToolErrorCode, message: string): ToolErrorResult {
  return { content: [], isError: true, structuredContent: { error: { code, message } } };
}
