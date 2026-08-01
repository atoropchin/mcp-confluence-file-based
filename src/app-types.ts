import type { RuntimeConfig, ToolResult } from "./types.js";
import type { ToolValidators } from "./validation.js";

export interface ResolveDeps {
  fetchPageJsonByDisplay: (
    baseUrl: string,
    spaceKey: string,
    title: string,
    pat: string,
    insecureTls: boolean
  ) => Promise<{ status: number; text: string; results: unknown[] }>;
}

export interface ToolContext {
  cfg: RuntimeConfig;
  resolveDeps: ResolveDeps;
  validators: ToolValidators;
}

export type ToolHandler = (ctx: ToolContext, args: Record<string, unknown> | undefined) => Promise<ToolResult>;
