import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { cleanupOldCacheFiles, ensureCacheDir } from "./cache.js";
import { fetchPageJsonByDisplay } from "./confluence-api.js";
import { readRuntimeConfig } from "./env.js";
import { handleToolCall } from "./handlers/dispatch.js";
import { loadToolDescriptors } from "./tools.js";
import { compileToolValidators } from "./validation.js";
import type { RuntimeConfig } from "./types.js";
import type { ToolContext } from "./app-types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLS_DIR_CANDIDATES = [path.resolve(__dirname, "..", "tools"), path.resolve(__dirname, "..", "..", "tools")];
const PACKAGE_JSON_CANDIDATES = [
  path.resolve(__dirname, "..", "package.json"),
  path.resolve(__dirname, "..", "..", "package.json"),
];

function firstExistingPath(kind: string, paths: string[]): string {
  for (const p of paths) {
    if (fs.existsSync(p)) return p;
  }
  throw new McpError(
    ErrorCode.InternalError,
    `Cannot resolve ${kind}. Tried: ${paths.join(", ")}. Ensure build output and package layout are valid.`
  );
}

// Resolved lazily (on first use, inside createApp()) rather than at module load time,
// so that merely importing this module can never throw. Only actually building/starting
// the app can fail if the tools directory or package.json are genuinely missing.
let toolsDirCache: string | undefined;
function getToolsDir(): string {
  if (toolsDirCache === undefined) {
    toolsDirCache = firstExistingPath("tools directory", TOOLS_DIR_CANDIDATES);
  }
  return toolsDirCache;
}

let packageJsonPathCache: string | undefined;
function getPackageJsonPath(): string {
  if (packageJsonPathCache === undefined) {
    packageJsonPathCache = firstExistingPath("package.json", PACKAGE_JSON_CANDIDATES);
  }
  return packageJsonPathCache;
}

function readServerVersion(): string {
  // Path resolution (and its McpError on failure) stays outside the try/catch below,
  // which is only meant to tolerate an unreadable/malformed package.json, not to mask
  // a genuinely missing one.
  const packageJsonPath = getPackageJsonPath();
  try {
    const raw = fs.readFileSync(packageJsonPath, "utf8");
    const json = JSON.parse(raw) as { version?: string };
    return typeof json.version === "string" && json.version ? json.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function assertRuntimeConfigForToolCall(cfg: RuntimeConfig): void {
  if (!cfg.baseUrl) {
    throw new McpError(ErrorCode.InternalError, "baseUrl is missing. Set CONFLUENCE_BASE_URL env var.");
  }
  if (!cfg.pat) {
    throw new McpError(
      ErrorCode.InternalError,
      "pat (Personal Access Token) is missing. Set CONFLUENCE_PAT env var. Only PAT is supported by this MCP."
    );
  }
  try {
    const u = new URL(cfg.baseUrl);
    if (!u.protocol || !u.hostname) throw new Error("missing protocol or host");
  } catch {
    throw new McpError(ErrorCode.InternalError, `Invalid CONFLUENCE_BASE_URL: ${cfg.baseUrl}`);
  }
}

export interface AppInstance {
  server: Server;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

export function createApp(cfg = readRuntimeConfig()): AppInstance {
  ensureCacheDir(cfg.cacheDir);
  cleanupOldCacheFiles(cfg.cacheDir);

  const toolDescriptors = loadToolDescriptors(getToolsDir());
  const validators = compileToolValidators(toolDescriptors);
  const server = new Server(
    { name: "mcp-confluence-file-based", version: readServerVersion() },
    { capabilities: { tools: {} } }
  );
  let lastCacheCleanupAt = Date.now();

  const ctx: ToolContext = {
    cfg,
    resolveDeps: {
      fetchPageJsonByDisplay,
    },
    validators,
  };

  if (cfg.insecureTls) {
    console.error("[WARN] CONFLUENCE_INSECURE_TLS is enabled; use only in trusted private environments.");
  }

  function maybeCleanupOldCache(): void {
    const now = Date.now();
    if (now - lastCacheCleanupAt >= cfg.cacheCleanupIntervalMs) {
      cleanupOldCacheFiles(cfg.cacheDir);
      lastCacheCleanupAt = now;
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolDescriptors }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    maybeCleanupOldCache();
    assertRuntimeConfigForToolCall(cfg);
    const { name, arguments: args } = request.params;
    return (await handleToolCall(name, args as Record<string, unknown> | undefined, ctx)) as unknown as Record<
      string,
      unknown
    >;
  });

  return {
    server,
    start: async () => {
      const transport = new StdioServerTransport();
      await server.connect(transport);
      console.error("Confluence MCP Server running on stdio");
    },
    stop: async () => {
      await server.close();
    },
  };
}

let app: AppInstance | null = null;

export async function startServer(): Promise<void> {
  if (!app) {
    app = createApp();
  }
  await app.start();
}

export async function stopServer(): Promise<void> {
  if (!app) return;
  await app.stop();
  app = null;
}
