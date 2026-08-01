import os from "node:os";
import path from "node:path";
import { DEFAULT_BODY_FILE_MAX_BYTES, parseAttachmentByteLimit, parseBodyFileByteLimit } from "./cache.js";
import type { RuntimeConfig } from "./types.js";

const DEFAULT_CACHE_CLEANUP_INTERVAL_MS = 60_000;
const DEFAULT_MAX_TOTAL_PAGES = 5000;

export function firstNonEmpty(...parts: unknown[]): string {
  for (const p of parts) {
    const s = String(p ?? "").trim();
    if (s) return s;
  }
  return "";
}

export function insecureTlsEnabled(): boolean {
  const e = String(process.env.CONFLUENCE_INSECURE_TLS || "").trim().toLowerCase();
  return e === "1" || e === "true" || e === "yes";
}

// Opt-in compatibility mode for legacy MCP clients that only read `content` and
// ignore `structuredContent`. When enabled, successful tool results also carry a
// serialized JSON TextContent block, per the MCP spec's recommended fallback shape.
export function textContentCompatEnabled(): boolean {
  const e = String(process.env.CONFLUENCE_TEXT_CONTENT_COMPAT || "").trim().toLowerCase();
  return e === "1" || e === "true" || e === "yes";
}

export function resolveCacheDir(): string {
  const fromEnv = firstNonEmpty(process.env.CONFLUENCE_CACHE_DIR);
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.tmpdir(), "mcp-confluence-file-based-cache");
}

export function readRuntimeConfig(): RuntimeConfig {
  const baseUrl = firstNonEmpty(process.env.CONFLUENCE_BASE_URL).replace(/\/$/, "");
  const pat = firstNonEmpty(process.env.CONFLUENCE_PAT);
  const insecureTls = insecureTlsEnabled();
  const textContentCompat = textContentCompatEnabled();
  const cacheDir = resolveCacheDir();
  const cleanupRaw = firstNonEmpty(process.env.CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS);
  const cleanupParsed = Number(cleanupRaw);
  const cacheCleanupIntervalMs = Number.isFinite(cleanupParsed) && cleanupParsed >= 0
    ? cleanupParsed
    : DEFAULT_CACHE_CLEANUP_INTERVAL_MS;
  const bodyFileMaxBytes = parseBodyFileByteLimit(process.env.CONFLUENCE_BODY_FILE_MAX_BYTES);
  // CONFLUENCE_MAX_TOTAL_PAGES takes priority; CONFLUENCE_MAX_TOTAL_CHILD_PAGES is a
  // backward-compatible alias for the same general pagination hard cap (D9).
  const maxTotalPagesRaw = firstNonEmpty(
    process.env.CONFLUENCE_MAX_TOTAL_PAGES,
    process.env.CONFLUENCE_MAX_TOTAL_CHILD_PAGES
  );
  const maxTotalPagesParsed = Number(maxTotalPagesRaw);
  const maxTotalPages = Number.isFinite(maxTotalPagesParsed) && maxTotalPagesParsed >= 1
    ? Math.floor(maxTotalPagesParsed)
    : DEFAULT_MAX_TOTAL_PAGES;
  const attachmentMaxBytes = parseAttachmentByteLimit(process.env.CONFLUENCE_ATTACHMENT_MAX_BYTES);

  return {
    baseUrl,
    pat,
    insecureTls,
    textContentCompat,
    cacheDir,
    cacheCleanupIntervalMs,
    bodyFileMaxBytes: Math.max(0, bodyFileMaxBytes || DEFAULT_BODY_FILE_MAX_BYTES),
    maxTotalPages,
    attachmentMaxBytes,
  };
}
