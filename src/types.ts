export interface RuntimeConfig {
  baseUrl: string;
  pat: string;
  insecureTls: boolean;
  textContentCompat: boolean;
  cacheDir: string;
  cacheCleanupIntervalMs: number;
  bodyFileMaxBytes: number;
  maxTotalPages: number;
  attachmentMaxBytes: number;
}

export interface ToolTextContent {
  type: "text";
  text: string;
}

export interface ToolSuccessResult {
  content: ToolTextContent[];
  isError?: false;
  structuredContent: Record<string, unknown>;
}

export interface ToolErrorResult {
  content: ToolTextContent[];
  isError: true;
}

export type ToolResult = ToolSuccessResult | ToolErrorResult;
