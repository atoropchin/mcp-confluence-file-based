import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ToolError } from "./tool-error.js";

export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const MCP_CACHE_FILE_PREFIX = "mcpcfb-";
export const DEFAULT_BODY_FILE_MAX_BYTES = 0;
export const DEFAULT_ATTACHMENT_MAX_BYTES = 5_242_880;
const CACHE_DIR_MODE = 0o700;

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

/** Unlike body-file limits, "no limit" is not supported for attachment uploads: 0 or invalid values fall back to the default. */
export function parseAttachmentByteLimit(raw: unknown): number {
  const s = String(raw ?? "").trim();
  if (!s) return DEFAULT_ATTACHMENT_MAX_BYTES;
  const parsed = Number(s);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_ATTACHMENT_MAX_BYTES;
  return Math.floor(parsed);
}

export function ensureCacheDir(cacheDir: string): void {
  try {
    // mkdirSync's `mode` option is masked by umask, so an explicit chmod is needed to guarantee
    // 0700. But we must only chmod a directory we actually created: mkdirSync returns the path
    // of the first directory it created (or undefined if cacheDir already existed), so a defined
    // return value is our signal that we own it. Chmod-ing a pre-existing, operator-owned
    // directory (e.g. a shared 0755 dir) would silently break other consumers of that path.
    const created = fs.mkdirSync(cacheDir, { recursive: true, mode: CACHE_DIR_MODE });
    if (created !== undefined) {
      fs.chmodSync(cacheDir, CACHE_DIR_MODE);
    }
  } catch {
    // Best-effort: chmod can fail on filesystems without POSIX permissions, and a truly
    // unusable directory surfaces as a FileError on the first cache write anyway.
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
        // A file can disappear between readdir and stat/unlink (concurrent cleanup or manual
        // deletion); one inaccessible file must not stop the sweep over the rest.
      }
    }
  } catch {
    // Cleanup is best-effort housekeeping: an unreadable cache directory must never fail the
    // tool call that happened to trigger it; stale files are retried on the next sweep.
  }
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
    throw new ToolError("InvalidParams", `content body is too large: ${bodyBytes} bytes (limit ${limitBytes})`);
  }

  ensureCacheDir(cacheDir);
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const safeId = String(pageId || "x").replace(/[^0-9A-Za-z_-]/g, "_");
  const name = `${MCP_CACHE_FILE_PREFIX}${prefix}-${safeId}-v${version ?? 0}-${ts}-${randomToken()}.xhtml`;
  const full = path.join(cacheDir, name);
  try {
    // Explicit 0o600 mode: page bodies must stay readable only by the owning process, even if
    // the cache directory's own permission hardening (see ensureCacheDir) is ever bypassed.
    fs.writeFileSync(full, body, { encoding: "utf8", mode: 0o600 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ToolError("FileError", `cannot write body cache file: ${msg}`);
  }
  return full;
}

interface LocalFileErrorMessages {
  emptyPath: string;
  notAbsolute: (rawPath: string) => string;
  symlink: (rawPath: string) => string;
  statFailed: (msg: string) => string;
  notRegularFile: (resolvedPath: string) => string;
  tooLarge: (size: number, limitBytes: number) => string;
}

/**
 * Shared local-file access policy for `readBodyFromFile` and `readBinaryFile`: validates that
 * `absPath` is a non-empty absolute path, rejects symlinks, resolves the real path, and enforces
 * `maxBytes` (0 = no limit). Returns the resolved path so callers can perform their own
 * (text vs. binary) read step. Error wording is fully parameterized via `messages` so each
 * caller's existing FileError/InvalidParams texts are preserved verbatim.
 */
function resolveLocalFile(absPath: string, maxBytes: number, messages: LocalFileErrorMessages): string {
  const s = String(absPath ?? "").trim();
  if (!s) {
    throw new ToolError("InvalidParams", messages.emptyPath);
  }
  if (!path.isAbsolute(s)) {
    throw new ToolError("InvalidParams", messages.notAbsolute(s));
  }

  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(s);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ToolError("FileError", messages.statFailed(msg));
  }
  if (lst.isSymbolicLink()) {
    throw new ToolError("InvalidParams", messages.symlink(s));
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
    throw new ToolError("FileError", messages.statFailed(msg));
  }

  if (!st.isFile()) {
    throw new ToolError("InvalidParams", messages.notRegularFile(resolved));
  }
  const limitBytes = Math.max(0, Math.floor(Number(maxBytes) || 0));
  if (limitBytes > 0 && st.size > limitBytes) {
    throw new ToolError("InvalidParams", messages.tooLarge(st.size, limitBytes));
  }

  return resolved;
}

export function readBodyFromFile(absPath: string, maxBytes: number): string {
  const resolved = resolveLocalFile(absPath, maxBytes, {
    emptyPath: "content file path must be a non-empty string",
    notAbsolute: (s) => `content file path must be absolute: ${s}`,
    symlink: (s) => `content path must not be a symlink: ${s}`,
    statFailed: (msg) => `cannot stat content file: ${msg}`,
    notRegularFile: (resolvedPath) => `content path is not a regular file: ${resolvedPath}`,
    tooLarge: (size, limitBytes) => `content file is too large: ${size} bytes (limit ${limitBytes})`,
  });

  let content: string;
  try {
    content = fs.readFileSync(resolved, "utf8");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ToolError("FileError", `cannot read content file: ${msg}`);
  }
  if (content.charCodeAt(0) === 0xfeff) content = content.slice(1);
  return content;
}

/**
 * Binary counterpart to `readBodyFromFile`: same absolute-path/symlink/regular-file/size-limit
 * policy, but returns a raw `Buffer` with no UTF-8 decoding or BOM stripping (attachment uploads
 * are arbitrary binary data, not XHTML text).
 */
export function readBinaryFile(absPath: string, maxBytes: number): Buffer {
  const resolved = resolveLocalFile(absPath, maxBytes, {
    emptyPath: "attachment file path must be a non-empty string",
    notAbsolute: (s) => `attachment file path must be absolute: ${s}`,
    symlink: (s) => `attachment file path must not be a symlink: ${s}`,
    statFailed: (msg) => `cannot stat attachment file: ${msg}`,
    notRegularFile: (resolvedPath) => `attachment file path is not a regular file: ${resolvedPath}`,
    tooLarge: (size, limitBytes) => `attachment file is too large: ${size} bytes (limit ${limitBytes})`,
  });

  try {
    return fs.readFileSync(resolved);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ToolError("FileError", `cannot read attachment file: ${msg}`);
  }
}

export function sha256Hex(s: string): string {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}
