import type { ToolErrorResult, ToolSuccessResult } from "./types.js";

export function errorContent(text: string): ToolErrorResult {
  return { content: [{ type: "text", text }], isError: true };
}

export function textContent(text: string): ToolSuccessResult {
  return { content: [{ type: "text", text }] };
}

export interface StructuredSuccessEnvelope<T> {
  ok: true;
  result: T;
}

export interface StructuredErrorEnvelope {
  ok: false;
  error: {
    message: string;
    code?: string;
    details?: unknown;
  };
}

export function successWithStructuredContent<T>(text: string, result: T): ToolSuccessResult & {
  structuredContent: StructuredSuccessEnvelope<T>;
} {
  return {
    ...textContent(text),
    structuredContent: {
      ok: true,
      result,
    },
  };
}

export function errorWithStructuredContent(
  text: string,
  error: { message: string; code?: string; details?: unknown }
): ToolErrorResult & { structuredContent: StructuredErrorEnvelope } {
  return {
    ...errorContent(text),
    structuredContent: {
      ok: false,
      error,
    },
  };
}
