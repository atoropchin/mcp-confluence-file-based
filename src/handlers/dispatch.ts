import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { handleGetConfluencePage } from "./get-page.js";
import { handleListConfluenceChildPages } from "./list-children.js";
import { handleListConfluencePages } from "./list-pages.js";
import { handleListConfluencePageAttachments } from "./list-attachments.js";
import { handleUploadConfluencePageAttachment } from "./upload-attachment.js";
import {
  handleAddConfluencePageLabels,
  handleListConfluencePageLabels,
  handleRemoveConfluencePageLabels,
} from "./labels.js";
import { handleUpdateConfluencePage } from "./update-page.js";
import { handleCreateConfluencePage } from "./create-page.js";
import { handleMoveConfluencePage } from "./move-page.js";
import { errorResult } from "../responses.js";
import { formatAjvErrors } from "../validation.js";
import { publicErrorSnippet, UpstreamFetchError } from "../confluence-api.js";
import { ToolError, type ToolErrorCode } from "../tool-error.js";
import type { ToolContext, ToolHandler } from "../app-types.js";
import type { ToolResult } from "../types.js";

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  get_confluence_page: handleGetConfluencePage,
  list_confluence_child_pages: handleListConfluenceChildPages,
  list_confluence_pages: handleListConfluencePages,
  list_confluence_page_attachments: handleListConfluencePageAttachments,
  upload_confluence_page_attachment: handleUploadConfluencePageAttachment,
  list_confluence_page_labels: handleListConfluencePageLabels,
  add_confluence_page_labels: handleAddConfluencePageLabels,
  remove_confluence_page_labels: handleRemoveConfluencePageLabels,
  update_confluence_page: handleUpdateConfluencePage,
  create_confluence_page: handleCreateConfluencePage,
  move_confluence_page: handleMoveConfluencePage,
};

function mcpErrorToToolErrorCode(e: McpError): ToolErrorCode {
  return e.code === ErrorCode.InvalidParams ? "InvalidParams" : "InternalError";
}

export async function handleToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: ToolContext
): Promise<ToolResult> {
  const handler = TOOL_HANDLERS[name];
  if (!handler) throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);

  const validatorPair = ctx.validators.get(name);
  if (validatorPair) {
    const valid = validatorPair.validateInput(args ?? {});
    if (!valid) {
      return errorResult("InvalidParams", formatAjvErrors(validatorPair.validateInput.errors));
    }
  }

  let result: ToolResult;
  try {
    result = await handler(ctx, args);
  } catch (e) {
    // Most specific first: ToolError already carries one of the five public codes; McpError is
    // narrowed to InvalidParams/InternalError; UpstreamFetchError (network/breaker) becomes
    // UpstreamError with its message sanitized via publicErrorSnippet so upstream details never
    // leak verbatim; anything else is an unexpected bug and surfaces as InternalError.
    if (e instanceof ToolError) return errorResult(e.code, e.message);
    if (e instanceof McpError) return errorResult(mcpErrorToToolErrorCode(e), e.message);
    if (e instanceof UpstreamFetchError) return errorResult("UpstreamError", publicErrorSnippet(e.message));
    const message = e instanceof Error ? e.message : String(e);
    return errorResult("InternalError", message);
  }

  if (validatorPair && !result.isError) {
    const validOutput = validatorPair.validateOutput(result.structuredContent);
    if (!validOutput) {
      return errorResult(
        "InternalError",
        `tool result does not match output schema: ${formatAjvErrors(validatorPair.validateOutput.errors)}`
      );
    }
  }

  if (ctx.cfg.textContentCompat && !result.isError && result.structuredContent) {
    return {
      ...result,
      content: [...result.content, { type: "text", text: JSON.stringify(result.structuredContent) }],
      structuredContent: result.structuredContent,
    };
  }

  return result;
}
