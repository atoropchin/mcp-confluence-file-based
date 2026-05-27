export interface RuntimeConfig {
  baseUrl: string;
  pat: string;
  defaultPageId: string;
  insecureTls: boolean;
  cacheDir: string;
  cacheCleanupIntervalMs: number;
  bodyFileMaxBytes: number;
  maxTotalChildPages: number;
}

export interface ToolTextContent {
  type: "text";
  text: string;
}

export interface ToolSuccessResult {
  content: ToolTextContent[];
  isError?: false;
}

export interface ToolErrorResult {
  content: ToolTextContent[];
  isError: true;
}

export type ToolResult = ToolSuccessResult | ToolErrorResult;

export interface ErrorEnvelope {
  code?: string;
  message: string;
  details?: unknown;
}
