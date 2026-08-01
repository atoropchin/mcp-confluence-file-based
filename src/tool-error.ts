export type ToolErrorCode = "InvalidParams" | "VersionMismatch" | "FileError" | "UpstreamError" | "InternalError";

export class ToolError extends Error {
  public readonly code: ToolErrorCode;

  constructor(code: ToolErrorCode, message: string) {
    super(message);
    this.name = "ToolError";
    this.code = code;
  }
}
