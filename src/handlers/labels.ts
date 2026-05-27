import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { addPageLabels, fetchAllPageLabels, formatFetchError, removePageLabel } from "../confluence-api.js";
import { computeLabelDiff, formatPageLabelsList, normalizeLabelNames } from "../tools.js";
import { errorContent, textContent } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface LabelInfo {
  name?: string;
}

export async function handleListConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const { resolvedId, earlyReturn } = await resolvePageIdFromArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      resolveDeps
    );
    if (earlyReturn?.isError) return earlyReturn;

    const { status, text, labels } = await fetchAllPageLabels(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls);
    if (status !== 200) return errorContent(`Error listing page labels: HTTP ${status}\n\n${text}`);
    return textContent(formatPageLabelsList(cfg.baseUrl, String(resolvedId), labels as Array<Record<string, unknown>>));
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`List-labels error: ${formatFetchError(e).message}`);
  }
}

export async function handleAddConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const labels = normalizeLabelNames(args?.labels);
  if (labels.length === 0) {
    throw new McpError(ErrorCode.InvalidParams, "labels is required (string or array of non-empty label names)");
  }

  try {
    const { resolvedId, earlyReturn } = await resolvePageIdFromArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      resolveDeps
    );
    if (earlyReturn?.isError) return earlyReturn;

    const before = await fetchAllPageLabels(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls);
    if (before.status !== 200) {
      return errorContent(`Failed to read existing labels: HTTP ${before.status}\n\n${before.text}`);
    }

    const existingNames = (before.labels as LabelInfo[])
      .map((label) => String(label?.name ?? "").trim())
      .filter(Boolean);
    const { action: toAdd, skipped } = computeLabelDiff(existingNames, labels, "add");

    if (toAdd.length > 0) {
      const addResult = await addPageLabels(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls, toAdd);
      if (addResult.status !== 200 && addResult.status !== 201) {
        return errorContent(`Failed to add labels: HTTP ${addResult.status}\n\n${addResult.text}`);
      }
    }

    return textContent(
      `Labels add operation finished (idempotent).\n` +
        `PageId: ${resolvedId}\n` +
        `Requested: ${labels.join(", ")}\n` +
        `Added: ${toAdd.length > 0 ? toAdd.join(", ") : "(none)"}\n` +
        `Already present (skipped): ${skipped.length > 0 ? skipped.join(", ") : "(none)"}`
    );
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Add-labels error: ${formatFetchError(e).message}`);
  }
}

export async function handleRemoveConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const labels = normalizeLabelNames(args?.labels);
  if (labels.length === 0) {
    throw new McpError(ErrorCode.InvalidParams, "labels is required (string or array of non-empty label names)");
  }

  try {
    const { resolvedId, earlyReturn } = await resolvePageIdFromArgs(
      args,
      cfg.baseUrl,
      cfg.pat,
      cfg.insecureTls,
      cfg.defaultPageId,
      resolveDeps
    );
    if (earlyReturn?.isError) return earlyReturn;

    const before = await fetchAllPageLabels(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls);
    if (before.status !== 200) {
      return errorContent(`Failed to read existing labels: HTTP ${before.status}\n\n${before.text}`);
    }
    const existingNames = (before.labels as LabelInfo[])
      .map((label) => String(label?.name ?? "").trim())
      .filter(Boolean);
    const { action: toRemove, skipped } = computeLabelDiff(existingNames, labels, "remove");

    for (const label of toRemove) {
      const removeResult = await removePageLabel(cfg.baseUrl, String(resolvedId), cfg.pat, cfg.insecureTls, label);
      if (removeResult.status !== 200 && removeResult.status !== 204 && removeResult.status !== 404) {
        return errorContent(
          `Failed to remove label ${JSON.stringify(label)}: HTTP ${removeResult.status}\n\n${removeResult.text}`
        );
      }
    }

    return textContent(
      `Labels remove operation finished (idempotent).\n` +
        `PageId: ${resolvedId}\n` +
        `Requested: ${labels.join(", ")}\n` +
        `Removed: ${toRemove.length > 0 ? toRemove.join(", ") : "(none)"}\n` +
        `Already absent (skipped): ${skipped.length > 0 ? skipped.join(", ") : "(none)"}`
    );
  } catch (e) {
    if (e instanceof McpError) throw e;
    return errorContent(`Remove-labels error: ${formatFetchError(e).message}`);
  }
}
