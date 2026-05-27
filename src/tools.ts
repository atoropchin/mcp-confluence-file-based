import fs from "node:fs";
import path from "node:path";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { sha256Hex, writeBodyToCache } from "./cache.js";
import { firstNonEmpty } from "./env.js";

interface DescriptorRecord {
  name?: unknown;
  title?: unknown;
  description?: unknown;
  arguments?: unknown;
  annotations?: unknown;
  outputSchema?: unknown;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  title?: string;
  annotations?: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

function normalizeObjectSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  return schema as Record<string, unknown>;
}

export function formatPageToolText(cacheDir: string, bodyFileMaxBytes: number, data: Record<string, unknown>): string {
  const body =
    data.body && typeof data.body === "object" && (data.body as { storage?: { value?: string } }).storage?.value
      ? String((data.body as { storage?: { value?: string } }).storage?.value ?? "")
      : "";
  const pageId = firstNonEmpty((data as { id?: unknown }).id);
  const version =
    data.version && typeof data.version === "object"
      ? firstNonEmpty((data.version as { number?: unknown }).number)
      : "";
  const bytes = Buffer.byteLength(body, "utf8");
  const filePath = writeBodyToCache(cacheDir, bodyFileMaxBytes, "get", pageId, Number(version || 0), body);
  return [
    `Title: ${firstNonEmpty((data as { title?: unknown }).title)}`,
    `Space: ${
      data.space && typeof data.space === "object" ? firstNonEmpty((data.space as { key?: unknown }).key) : ""
    }`,
    `PageId: ${pageId}`,
    `Version: ${version}`,
    `BodyFile: ${filePath}`,
    `BodyBytes: ${bytes}`,
    `BodySha256: ${sha256Hex(body)}`,
    "",
    "--- Content saved to file (storage XHTML) ---",
    "Read the file with your file tools. Do NOT split the file by byte/character length -",
    "you will cut XML tags and break the document. Search with Grep and extract whole",
    "blocks: <tr>...</tr>, <table>...</table>, <ac:structured-macro>...</ac:structured-macro>.",
    `To update this page call update_confluence_page with newContentFile and expectedVersion=${version}.`,
    "If page version at update time differs from expectedVersion, the tool will refuse the write.",
  ].join("\n");
}

export function formatChildPagesList(baseUrl: string, parentId: string, pages: Array<Record<string, unknown>>): string {
  const lines = [`Parent pageId: ${parentId}`, `Child count: ${pages.length}`, ""];
  for (const p of pages) {
    const id = firstNonEmpty(p.id);
    const title = firstNonEmpty(p.title);
    const space = p.space && typeof p.space === "object" ? firstNonEmpty((p.space as { key?: unknown }).key) : "";
    const webui = p._links && typeof p._links === "object" && firstNonEmpty((p._links as { webui?: unknown }).webui)
      ? `${baseUrl}${firstNonEmpty((p._links as { webui?: unknown }).webui)}`
      : `${baseUrl}/pages/viewpage.action?pageId=${id}`;
    lines.push(`- ${title} (id=${id}, space=${space})`);
    lines.push(`  ${webui}`);
  }
  return lines.join("\n");
}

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

export function formatPageLabelsList(baseUrl: string, pageId: string, labels: Array<Record<string, unknown>>): string {
  const lines = [`PageId: ${pageId}`, `Label count: ${labels.length}`, `Page link: ${baseUrl}/pages/viewpage.action?pageId=${pageId}`, ""];
  if (labels.length === 0) {
    lines.push("(no labels)");
    return lines.join("\n");
  }
  for (const label of labels) {
    const prefix = firstNonEmpty(label.prefix) || "global";
    const name = firstNonEmpty(label.name);
    lines.push(`- ${name} (prefix=${prefix})`);
  }
  return lines.join("\n");
}

export function loadToolDescriptors(toolsDir: string): ToolDescriptor[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(toolsDir).filter((name) => name.endsWith(".json")).sort();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new McpError(ErrorCode.InternalError, `Cannot read tools directory: ${msg}`);
  }

  const tools: ToolDescriptor[] = [];
  const seen = new Set<string>();
  for (const fileName of names) {
    const fullPath = path.join(toolsDir, fileName);
    let raw = "";
    try {
      raw = fs.readFileSync(fullPath, "utf8");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new McpError(ErrorCode.InternalError, `Cannot read tool descriptor ${fileName}: ${msg}`);
    }
    if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);

    let parsed: DescriptorRecord;
    try {
      parsed = JSON.parse(raw) as DescriptorRecord;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new McpError(ErrorCode.InternalError, `Invalid JSON in ${fileName}: ${msg}`);
    }

    const name = firstNonEmpty(parsed?.name);
    const title = firstNonEmpty(parsed?.title);
    const description = firstNonEmpty(parsed?.description);
    const inputSchema = normalizeObjectSchema(parsed?.arguments);

    if (!name) {
      throw new McpError(ErrorCode.InternalError, `Tool descriptor ${fileName} is missing "name"`);
    }
    if (seen.has(name)) {
      throw new McpError(ErrorCode.InternalError, `Duplicate tool name in descriptors: ${name}`);
    }
    seen.add(name);

    const tool: ToolDescriptor = { name, description, inputSchema };
    if (title) tool.title = title;
    if (parsed.annotations && typeof parsed.annotations === "object" && !Array.isArray(parsed.annotations)) {
      tool.annotations = parsed.annotations as Record<string, unknown>;
    }
    if (parsed.outputSchema && typeof parsed.outputSchema === "object" && !Array.isArray(parsed.outputSchema)) {
      tool.outputSchema = parsed.outputSchema as Record<string, unknown>;
    }
    tools.push(tool);
  }

  return tools;
}
