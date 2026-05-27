import os from "node:os";
import path from "node:path";
import { DEFAULT_BODY_FILE_MAX_BYTES, parseBodyFileByteLimit } from "./cache.js";
import type { RuntimeConfig } from "./types.js";

const DEFAULT_CACHE_CLEANUP_INTERVAL_MS = 60_000;
const DEFAULT_MAX_TOTAL_CHILD_PAGES = 5000;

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

export function resolveCacheDir(): string {
  const fromEnv = firstNonEmpty(process.env.CONFLUENCE_CACHE_DIR);
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.tmpdir(), "mcp-confluence-file-based-cache");
}

export function readRuntimeConfig(): RuntimeConfig {
  const baseUrl = firstNonEmpty(process.env.CONFLUENCE_BASE_URL).replace(/\/$/, "");
  const pat = firstNonEmpty(process.env.CONFLUENCE_PAT);
  const defaultPageId = firstNonEmpty(process.env.CONFLUENCE_DEFAULT_PAGE_ID);
  const insecureTls = insecureTlsEnabled();
  const cacheDir = resolveCacheDir();
  const cleanupRaw = firstNonEmpty(process.env.CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS);
  const cleanupParsed = Number(cleanupRaw);
  const cacheCleanupIntervalMs = Number.isFinite(cleanupParsed) && cleanupParsed >= 0
    ? cleanupParsed
    : DEFAULT_CACHE_CLEANUP_INTERVAL_MS;
  const bodyFileMaxBytes = parseBodyFileByteLimit(process.env.CONFLUENCE_BODY_FILE_MAX_BYTES);
  const maxChildPagesRaw = firstNonEmpty(process.env.CONFLUENCE_MAX_TOTAL_CHILD_PAGES);
  const maxChildPagesParsed = Number(maxChildPagesRaw);
  const maxTotalChildPages = Number.isFinite(maxChildPagesParsed) && maxChildPagesParsed >= 1
    ? Math.floor(maxChildPagesParsed)
    : DEFAULT_MAX_TOTAL_CHILD_PAGES;

  return {
    baseUrl,
    pat,
    defaultPageId,
    insecureTls,
    cacheDir,
    cacheCleanupIntervalMs,
    bodyFileMaxBytes: Math.max(0, bodyFileMaxBytes || DEFAULT_BODY_FILE_MAX_BYTES),
    maxTotalChildPages,
  };
}
