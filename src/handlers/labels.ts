import { addPageLabels, fetchAllPageLabels, formatFetchError, removePageLabel } from "../confluence-api.js";
import { computeLabelDiff, normalizeLabelNames } from "../tools.js";
import { structuredError, structuredSuccess } from "../responses.js";
import { resolvePageIdFromArgs } from "../page-ref.js";
import { buildPageUiUrl } from "../links.js";
import { ToolError } from "../tool-error.js";
import type { ToolContext } from "../app-types.js";
import type { ToolResult } from "../types.js";

interface RestLabel {
  id?: unknown;
  name?: unknown;
  prefix?: unknown;
}

interface MappedLabel {
  labelId: string;
  name: string;
  prefix: string;
}

function mapLabels(labels: unknown[]): MappedLabel[] {
  return (labels as RestLabel[]).map((label) => ({
    labelId: String(label.id ?? ""),
    name: String(label.name ?? ""),
    prefix: String(label.prefix ?? "global"),
  }));
}

export async function handleListConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    const { status, text, labels } = await fetchAllPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (status !== 200) return structuredError("UpstreamError", `Error listing page labels: HTTP ${status}\n\n${text}`);

    const mapped = mapLabels(labels);
    return structuredSuccess({
      pageId: resolvedId,
      labelCount: mapped.length,
      pageLink: buildPageUiUrl(cfg.baseUrl, "", resolvedId),
      labels: mapped,
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `List-labels error: ${formatFetchError(e).message}`);
  }
}

export async function handleAddConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const labels = normalizeLabelNames(args?.labels);
  if (labels.length === 0) {
    throw new ToolError("InvalidParams", "labels is required (string or array of non-empty label names)");
  }

  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    const before = await fetchAllPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (before.status !== 200) {
      return structuredError("UpstreamError", `Failed to read existing labels: HTTP ${before.status}\n\n${before.text}`);
    }

    const existingNames = (before.labels as RestLabel[])
      .map((label) => String(label?.name ?? "").trim())
      .filter(Boolean);
    const { action: toAdd, skipped } = computeLabelDiff(existingNames, labels, "add");

    let createdLabels: MappedLabel[] = [];
    if (toAdd.length > 0) {
      const addResult = await addPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls, toAdd);
      if (addResult.status !== 200 && addResult.status !== 201) {
        return structuredError("UpstreamError", `Failed to add labels: HTTP ${addResult.status}\n\n${addResult.text}`);
      }
      createdLabels = mapLabels(addResult.createdLabels);
    }

    const after = await fetchAllPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (after.status !== 200) {
      return structuredError("UpstreamError", `Failed to read labels after add: HTTP ${after.status}\n\n${after.text}`);
    }

    return structuredSuccess({
      pageId: resolvedId,
      requestedLabels: labels,
      addedLabels: toAdd,
      alreadyPresentLabels: skipped,
      createdLabels,
      labels: mapLabels(after.labels),
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Add-labels error: ${formatFetchError(e).message}`);
  }
}

export async function handleRemoveConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const labels = normalizeLabelNames(args?.labels);
  if (labels.length === 0) {
    throw new ToolError("InvalidParams", "labels is required (string or array of non-empty label names)");
  }

  try {
    const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

    const before = await fetchAllPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (before.status !== 200) {
      return structuredError("UpstreamError", `Failed to read existing labels: HTTP ${before.status}\n\n${before.text}`);
    }
    const existingNames = (before.labels as RestLabel[])
      .map((label) => String(label?.name ?? "").trim())
      .filter(Boolean);
    const { action: toRemove, skipped } = computeLabelDiff(existingNames, labels, "remove");

    for (const label of toRemove) {
      const removeResult = await removePageLabel(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls, label);
      if (removeResult.status !== 200 && removeResult.status !== 204 && removeResult.status !== 404) {
        return structuredError(
          "UpstreamError",
          `Failed to remove label ${JSON.stringify(label)}: HTTP ${removeResult.status}\n\n${removeResult.text}`
        );
      }
    }

    const after = await fetchAllPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls);
    if (after.status !== 200) {
      return structuredError("UpstreamError", `Failed to read labels after remove: HTTP ${after.status}\n\n${after.text}`);
    }

    return structuredSuccess({
      pageId: resolvedId,
      requestedLabels: labels,
      removedLabels: toRemove,
      alreadyAbsentLabels: skipped,
      labels: mapLabels(after.labels),
    });
  } catch (e) {
    if (e instanceof ToolError) throw e;
    return structuredError("UpstreamError", `Remove-labels error: ${formatFetchError(e).message}`);
  }
}
