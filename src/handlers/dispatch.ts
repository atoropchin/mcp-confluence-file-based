import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { handleGetConfluencePage } from "./get-page.js";
import { handleListConfluenceChildPages } from "./list-children.js";
import {
  handleAddConfluencePageLabels,
  handleListConfluencePageLabels,
  handleRemoveConfluencePageLabels,
} from "./labels.js";
import { handleUpdateConfluencePage } from "./update-page.js";
import { handleCreateConfluencePage } from "./create-page.js";
import { handleMoveConfluencePage } from "./move-page.js";
import type { ToolContext, ToolHandler } from "../app-types.js";
import type { ToolResult } from "../types.js";

export const TOOL_HANDLERS: Record<string, ToolHandler> = {
  get_confluence_page: handleGetConfluencePage,
  list_confluence_child_pages: handleListConfluenceChildPages,
  list_confluence_page_labels: handleListConfluencePageLabels,
  add_confluence_page_labels: handleAddConfluencePageLabels,
  remove_confluence_page_labels: handleRemoveConfluencePageLabels,
  update_confluence_page: handleUpdateConfluencePage,
  create_confluence_page: handleCreateConfluencePage,
  move_confluence_page: handleMoveConfluencePage,
};

export async function handleToolCall(
  name: string,
  args: Record<string, unknown> | undefined,
  ctx: ToolContext
): Promise<ToolResult> {
  const handler = TOOL_HANDLERS[name];
  if (!handler) throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  return handler(ctx, args);
}
