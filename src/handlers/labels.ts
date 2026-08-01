import { addPageLabels, fetchAllPageLabels, publicErrorSnippet, removePageLabel } from "../confluence-api.js";
import { computeLabelDiff, normalizeLabelNames } from "../tools.js";
import { errorResult, structuredSuccess } from "../responses.js";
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
  name: string;
  labelId?: string;
  prefix?: string;
}

/** Decorative/metadata fields are only included when Confluence actually returned them; we never fabricate a value. */
function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Critical field: labels are addressed by name (add/remove/diff all key off of it), not by the
 * numeric `id`, so an item without a usable name is dropped rather than emitted with a stubbed
 * name (consistent with the id-based filtering pattern used by the list tools).
 */
function mapLabels(labels: unknown[]): MappedLabel[] {
  return (labels as RestLabel[]).reduce<MappedLabel[]>((acc, label) => {
    const name = optionalString(label?.name);
    if (name === undefined) return acc;

    const labelId = optionalString(label?.id);
    const prefix = optionalString(label?.prefix);

    acc.push({
      name,
      ...(labelId !== undefined ? { labelId } : {}),
      ...(prefix !== undefined ? { prefix } : {}),
    });
    return acc;
  }, []);
}

export async function handleListConfluencePageLabels(
  ctx: ToolContext,
  args: Record<string, unknown> | undefined
): Promise<ToolResult> {
  const { cfg, resolveDeps } = ctx;
  const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  const { status, text, labels } = await fetchAllPageLabels(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    undefined,
    cfg.maxTotalPages
  );
  if (status !== 200) {
    return errorResult("UpstreamError", `Error listing page labels: HTTP ${status}\n\n${publicErrorSnippet(text)}`);
  }

  const mapped = mapLabels(labels);
  return structuredSuccess({
    pageId: resolvedId,
    labelCount: mapped.length,
    pageLink: buildPageUiUrl(cfg.baseUrl, "", resolvedId),
    labels: mapped,
  });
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

  const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  const before = await fetchAllPageLabels(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    undefined,
    cfg.maxTotalPages
  );
  if (before.status !== 200) {
    return errorResult(
      "UpstreamError",
      `Failed to read existing labels: HTTP ${before.status}\n\n${publicErrorSnippet(before.text)}`
    );
  }

  const existingNames = (before.labels as RestLabel[])
    .map((label) => String(label?.name ?? "").trim())
    .filter(Boolean);
  const { action: toAdd, skipped } = computeLabelDiff(existingNames, labels, "add");

  let createdLabels: MappedLabel[] = [];
  if (toAdd.length > 0) {
    const addResult = await addPageLabels(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls, toAdd);
    if (addResult.status !== 200 && addResult.status !== 201) {
      return errorResult(
        "UpstreamError",
        `Failed to add labels: HTTP ${addResult.status}\n\n${publicErrorSnippet(addResult.text)}`
      );
    }
    createdLabels = mapLabels(addResult.createdLabels);
  }

  const after = await fetchAllPageLabels(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    undefined,
    cfg.maxTotalPages
  );
  if (after.status !== 200) {
    return errorResult(
      "UpstreamError",
      `Failed to read labels after add: HTTP ${after.status}\n\n${publicErrorSnippet(after.text)}`
    );
  }

  return structuredSuccess({
    pageId: resolvedId,
    requestedLabels: labels,
    addedLabels: toAdd,
    alreadyPresentLabels: skipped,
    createdLabels,
    labels: mapLabels(after.labels),
  });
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

  const { resolvedId } = await resolvePageIdFromArgs(args, cfg.baseUrl, cfg.pat, cfg.insecureTls, resolveDeps);

  const before = await fetchAllPageLabels(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    undefined,
    cfg.maxTotalPages
  );
  if (before.status !== 200) {
    return errorResult(
      "UpstreamError",
      `Failed to read existing labels: HTTP ${before.status}\n\n${publicErrorSnippet(before.text)}`
    );
  }
  const existingNames = (before.labels as RestLabel[])
    .map((label) => String(label?.name ?? "").trim())
    .filter(Boolean);
  const { action: toRemove, skipped } = computeLabelDiff(existingNames, labels, "remove");

  const removedSoFar: string[] = [];
  for (const label of toRemove) {
    const removeResult = await removePageLabel(cfg.baseUrl, resolvedId, cfg.pat, cfg.insecureTls, label);
    if (removeResult.status !== 200 && removeResult.status !== 204 && removeResult.status !== 404) {
      const removedSummary = removedSoFar.length > 0
        ? `Removed before failure: ${JSON.stringify(removedSoFar)}.`
        : "Removed before failure: none.";
      return errorResult(
        "UpstreamError",
        `Failed to remove label ${JSON.stringify(label)}: HTTP ${removeResult.status}\n\n${removedSummary}\n\n${publicErrorSnippet(removeResult.text)}`
      );
    }
    removedSoFar.push(label);
  }

  const after = await fetchAllPageLabels(
    cfg.baseUrl,
    resolvedId,
    cfg.pat,
    cfg.insecureTls,
    undefined,
    cfg.maxTotalPages
  );
  if (after.status !== 200) {
    return errorResult(
      "UpstreamError",
      `Failed to read labels after remove: HTTP ${after.status}\n\n${publicErrorSnippet(after.text)}`
    );
  }

  return structuredSuccess({
    pageId: resolvedId,
    requestedLabels: labels,
    removedLabels: toRemove,
    alreadyAbsentLabels: skipped,
    labels: mapLabels(after.labels),
  });
}
