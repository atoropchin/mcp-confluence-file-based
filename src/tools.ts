import fs from "node:fs";
import path from "node:path";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { firstNonEmpty } from "./env.js";

const SCHEMA_VERSION_SEGMENT = "v2.0.0";
const REQUIRED_ANNOTATION_KEYS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const;
const REQUIRED_TOOL_FILES = ["tool.json", "input.schema.json", "output.schema.json"] as const;

export interface ToolDescriptor {
  name: string;
  title: string;
  description: string;
  annotations: Record<string, boolean>;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

interface ToolJsonRecord {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  annotations?: unknown;
}

function fail(message: string): never {
  throw new McpError(ErrorCode.InternalError, message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readJsonFile(fullPath: string, label: string): unknown {
  let raw: string;
  try {
    raw = fs.readFileSync(fullPath, "utf8");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(`Cannot read ${label}: ${msg}`);
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  try {
    return JSON.parse(raw);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(`Invalid JSON in ${label}: ${msg}`);
  }
}

function assertSchemaId(
  schema: Record<string, unknown>,
  toolName: string,
  kind: "input" | "output",
  label: string
): void {
  const expected = `urn:mcp-confluence-file-based:schema:${SCHEMA_VERSION_SEGMENT}:tools:${toolName}:${kind}`;
  if (schema.$id !== expected) {
    fail(`${label} has an invalid "$id": expected ${JSON.stringify(expected)}, got ${JSON.stringify(schema.$id)}`);
  }
}

function assertAnnotations(annotations: unknown, label: string): Record<string, boolean> {
  if (!isPlainObject(annotations)) {
    return fail(`${label} is missing an "annotations" object`);
  }
  const keys = Object.keys(annotations).sort();
  const expectedKeys = [...REQUIRED_ANNOTATION_KEYS].sort();
  if (keys.length !== expectedKeys.length || keys.some((key, i) => key !== expectedKeys[i])) {
    fail(`${label} "annotations" must contain exactly the keys: ${REQUIRED_ANNOTATION_KEYS.join(", ")}`);
  }
  const result: Record<string, boolean> = {};
  for (const key of REQUIRED_ANNOTATION_KEYS) {
    const value = annotations[key];
    if (typeof value !== "boolean") {
      fail(`${label} "annotations.${key}" must be a boolean`);
    }
    result[key] = value;
  }
  return result;
}

export function loadToolDescriptors(toolsDir: string): ToolDescriptor[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(toolsDir, { withFileTypes: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return fail(`Cannot read tools directory: ${msg}`);
  }

  const dirNames = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const tools: ToolDescriptor[] = [];
  const seen = new Set<string>();

  for (const dirName of dirNames) {
    const toolDir = path.join(toolsDir, dirName);

    for (const fileName of REQUIRED_TOOL_FILES) {
      if (!fs.existsSync(path.join(toolDir, fileName))) {
        fail(`Tool directory "${dirName}" is missing required file: ${fileName}`);
      }
    }

    const toolJsonLabel = `${dirName}/tool.json`;
    const toolJson = readJsonFile(path.join(toolDir, "tool.json"), toolJsonLabel);
    if (!isPlainObject(toolJson)) fail(`${toolJsonLabel} must contain a JSON object`);
    const parsed = toolJson as ToolJsonRecord;

    const name = firstNonEmpty(parsed.name);
    const title = firstNonEmpty(parsed.title);
    const description = firstNonEmpty(parsed.description);
    if (!name) fail(`${toolJsonLabel} is missing a non-empty "name"`);
    if (!title) fail(`${toolJsonLabel} is missing a non-empty "title"`);
    if (!description) fail(`${toolJsonLabel} is missing a non-empty "description"`);
    if (name !== dirName) fail(`${toolJsonLabel} "name" (${JSON.stringify(name)}) must match its folder name`);
    if (seen.has(name)) fail(`Duplicate tool name in descriptors: ${name}`);
    seen.add(name);

    const annotations = assertAnnotations(parsed.annotations, toolJsonLabel);

    const inputSchemaLabel = `${dirName}/input.schema.json`;
    const inputSchema = readJsonFile(path.join(toolDir, "input.schema.json"), inputSchemaLabel);
    if (!isPlainObject(inputSchema)) fail(`${inputSchemaLabel} must contain a JSON object`);
    assertSchemaId(inputSchema, name, "input", inputSchemaLabel);

    const outputSchemaLabel = `${dirName}/output.schema.json`;
    const outputSchema = readJsonFile(path.join(toolDir, "output.schema.json"), outputSchemaLabel);
    if (!isPlainObject(outputSchema)) fail(`${outputSchemaLabel} must contain a JSON object`);
    assertSchemaId(outputSchema, name, "output", outputSchemaLabel);

    tools.push({ name, title, description, annotations, inputSchema, outputSchema });
  }

  return tools;
}

/**
 * Normalizes the `labels` tool argument into a clean list of names: accepts either an array or a
 * single scalar (a lone string is wrapped, not rejected), trims each entry, drops blanks, and
 * deduplicates while preserving first-occurrence order.
 */
export function normalizeLabelNames(input: unknown): string[] {
  const raw = Array.isArray(input) ? input : [input];
  const unique = new Set<string>();
  for (const item of raw) {
    const label = String(item ?? "").trim();
    if (!label) continue;
    unique.add(label);
  }
  return [...unique];
}

/**
 * Splits requested labels into `action` (what will actually be sent to Confluence) and `skipped`
 * (already in the desired state). The split inverts with `mode`: for "add", labels the page
 * already has are skipped; for "remove", labels the page does not have are skipped. This is what
 * makes both label tools idempotent - repeating a call performs no upstream writes.
 */
export function computeLabelDiff(
  existingLabelNames: string[],
  requestedLabels: string[],
  mode: "add" | "remove"
): { action: string[]; skipped: string[] } {
  const existing = new Set(existingLabelNames.map((name) => String(name ?? "").trim()).filter(Boolean));
  if (mode === "add") {
    return {
      action: requestedLabels.filter((label) => !existing.has(label)),
      skipped: requestedLabels.filter((label) => existing.has(label)),
    };
  }
  return {
    action: requestedLabels.filter((label) => existing.has(label)),
    skipped: requestedLabels.filter((label) => !existing.has(label)),
  };
}
