import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MCP_CACHE_FILE_PREFIX = "mcpcfb-";
export const DEFAULT_BODY_FILE_MAX_BYTES = 0;
const CACHE_DIR_MODE = 0o700;
let cleanupInProgress: Promise<void> | null = null;

function randomToken(): string {
  return crypto.randomBytes(4).toString("hex");
}

export function parseBodyFileByteLimit(raw: unknown): number {
  const s = String(raw ?? "").trim();
  if (!s) return DEFAULT_BODY_FILE_MAX_BYTES;
  const parsed = Number(s);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_BODY_FILE_MAX_BYTES;
  return Math.floor(parsed);
}

export function getBodyFileByteLimit(): number {
  const raw = process.env.CONFLUENCE_BODY_FILE_MAX_BYTES;
  if (!raw) return DEFAULT_BODY_FILE_MAX_BYTES;
  return parseBodyFileByteLimit(raw);
}

export function ensureCacheDir(cacheDir: string): void {
  try {
    fs.mkdirSync(cacheDir, { recursive: true, mode: CACHE_DIR_MODE });
    fs.chmodSync(cacheDir, CACHE_DIR_MODE);
  } catch {
    // ignore
  }
}

function isManagedCacheFileName(name: string): boolean {
  return name.startsWith(MCP_CACHE_FILE_PREFIX) && name.endsWith(".xhtml");
}

export function cleanupOldCacheFiles(cacheDir: string, ttlMs = CACHE_TTL_MS): void {
  try {
    ensureCacheDir(cacheDir);
    const now = Date.now();
    const entries = fs.readdirSync(cacheDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!isManagedCacheFileName(ent.name)) continue;
      const full = path.join(cacheDir, ent.name);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > ttlMs) fs.unlinkSync(full);
      } catch {
        // ignore single-file errors
      }
    }
  } catch {
    // ignore
  }
}

export async function cleanupOldCacheFilesAsync(cacheDir: string, ttlMs = CACHE_TTL_MS): Promise<void> {
  if (cleanupInProgress) return cleanupInProgress;
  cleanupInProgress = (async () => {
    try {
      ensureCacheDir(cacheDir);
      const now = Date.now();
      const entries = await fs.promises.readdir(cacheDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        if (!isManagedCacheFileName(ent.name)) continue;
        const full = path.join(cacheDir, ent.name);
        try {
          const st = await fs.promises.stat(full);
          if (now - st.mtimeMs > ttlMs) {
            await fs.promises.unlink(full);
          }
        } catch {
          // ignore single-file errors
        }
      }
    } catch {
      // ignore
    } finally {
      cleanupInProgress = null;
    }
  })();
  return cleanupInProgress;
}

export function writeBodyToCache(
  cacheDir: string,
  maxBytes: number,
  prefix: string,
  pageId: string | number | null | undefined,
  version: number | null | undefined,
  body: string,
): string {
  const limitBytes = Math.max(0, Math.floor(Number(maxBytes) || 0));
  const bodyBytes = Buffer.byteLength(body, "utf8");
  if (limitBytes > 0 && bodyBytes > limitBytes) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `content body is too large: ${bodyBytes} bytes (limit ${limitBytes})`
    );
  }

  ensureCacheDir(cacheDir);
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const safeId = String(pageId || "x").replace(/[^0-9A-Za-z_-]/g, "_");
  const name = `${MCP_CACHE_FILE_PREFIX}${prefix}-${safeId}-v${version ?? 0}-${ts}-${randomToken()}.xhtml`;
  const full = path.join(cacheDir, name);
  fs.writeFileSync(full, body, "utf8");
  return full;
}

export function readBodyFromFile(absPath: string, maxBytes: number): string {
  const s = String(absPath ?? "").trim();
  if (!s) {
    throw new McpError(ErrorCode.InvalidParams, "content file path must be a non-empty string");
  }
  if (!path.isAbsolute(s)) {
    throw new McpError(ErrorCode.InvalidParams, `content file path must be absolute: ${s}`);
  }

  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(s);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new McpError(ErrorCode.InvalidParams, `cannot stat content file: ${msg}`);
  }
  if (lst.isSymbolicLink()) {
    throw new McpError(ErrorCode.InvalidParams, `content path must not be a symlink: ${s}`);
  }

  let resolved = s;
  try {
    resolved = fs.realpathSync(s);
  } catch {
    // keep original path, next stat call will surface error
  }

  let st: fs.Stats;
  try {
    st = fs.statSync(resolved);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new McpError(ErrorCode.InvalidParams, `cannot stat content file: ${msg}`);
  }

  if (!st.isFile()) {
    throw new McpError(ErrorCode.InvalidParams, `content path is not a regular file: ${resolved}`);
  }
  const limitBytes = Math.max(0, Math.floor(Number(maxBytes) || 0));
  if (limitBytes > 0 && st.size > limitBytes) {
    throw new McpError(
      ErrorCode.InvalidParams,
      `content file is too large: ${st.size} bytes (limit ${limitBytes})`
    );
  }

  let content = fs.readFileSync(resolved, "utf8");
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
  return content;
}

export function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}
