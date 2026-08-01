# Tool Result Contracts

This document is the reference for how `mcp-confluence-file-based` tools accept input and return results. It is aimed at integrators and AI agents that need to handle responses programmatically. The behavior described here is a stable public API: breaking changes to these contracts only happen in major releases (SemVer).

## Overview

Every tool call returns JSON only. There are exactly two result shapes:

- **Success** — data in `structuredContent`, the MCP `content` array is empty.
- **Error** — `isError: true` with a serialized JSON error envelope in a single `content` text block, and no `structuredContent`.

The old text-formatted responses (`Title:`, `PageId:`, ...) were removed in 2.0.0 and must not be reintroduced.

One exception: this contract applies to tool results, not to protocol-level failures. If the server itself is misconfigured (missing `CONFLUENCE_BASE_URL` or `CONFLUENCE_PAT`), the call fails with a JSON-RPC error at the MCP protocol level instead of either shape above — fix the environment variables and restart the client.

## Success Contract

On success, `structuredContent` is a flat JSON object matching the tool's `outputSchema`:

```json
{
  "content": [],
  "structuredContent": {
    "pageId": "123",
    "version": 17,
    "bodyFile": "/.../mcpcfb-get-123-v17-....xhtml",
    "bodySha256": "..."
  }
}
```

- The schema for each tool lives in `tools/<name>/output.schema.json` (JSON Schema draft 2020-12) and every field has a `description`. MCP clients receive these schemas at connection time; they are the formal source of truth for the success shape.
- Results are validated against the output schema at runtime before being returned. If a handler produces a result that does not match its schema, the call fails with an `InternalError` instead of returning malformed data.

### Field policy: critical vs. optional

Only fields critical to the result (`pageId`, `version`, and similar) are guaranteed and listed in the schema's `required`. Decorative metadata fields such as `versionWhen`, `createdDate`, or `spaceName` are simply **omitted** when Confluence's response does not include them — they are never filled in with empty strings or zeros. Consumers must treat non-required fields as optional.

If Confluence's response is missing a field that is critical to the result, the tool fails with an `UpstreamError` rather than fabricating a value.

## Error Contract

On failure, the tool result has `isError: true` and a single `content` text block containing serialized JSON; there is no `structuredContent` on errors:

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"error\":{\"code\":\"VersionMismatch\",\"message\":\"expectedVersion 17 does not match current version 18; re-read the page and re-apply changes\"}}"
    }
  ],
  "isError": true
}
```

To handle an error: check `isError`, parse the JSON in the text block, and read `error.code` / `error.message`. Messages are written to be actionable for the calling model; upstream response bodies are truncated to short sanitized snippets and never leak full HTML error pages.

Why this shape: per the MCP specification, `outputSchema` describes successful results, and conforming SDK clients validate `structuredContent` against it. Returning a different structured shape on errors would fail that validation before the model ever saw the error, so errors are delivered as a serialized-JSON text block — the spec's canonical error form — while remaining machine-parseable.

### Error codes

| Code | Meaning | Typical causes | What the caller should do |
| --- | --- | --- | --- |
| `InvalidParams` | Arguments failed input validation. | Missing required argument, wrong type/format, unknown field (`additionalProperties: false`), invalid `pageUrl`. | Fix the arguments; do not retry unchanged. |
| `VersionMismatch` | `expectedVersion` does not match the current page version. | Someone edited the page after it was read. | Re-read the page (`get_confluence_page`), re-apply changes, then retry with the fresh version. For writes, stop and ask the user rather than retrying blindly. |
| `FileError` | A local file operation failed. | `bodyFile` missing or not an absolute path, file exceeds `CONFLUENCE_BODY_FILE_MAX_BYTES` / `CONFLUENCE_ATTACHMENT_MAX_BYTES`, unreadable file. | Fix the file path or size, then retry. |
| `UpstreamError` | Confluence did not return a usable response. | HTTP 4xx/5xx from the REST API, network failure, open circuit breaker, a response missing critical fields. | Safe to retry after a delay for transient failures; check permissions/PAT for 401/403; report persistent failures to the operator. |
| `InternalError` | Unexpected server-side failure. | Bug in the server, or a handler result that failed output-schema validation. | Not retryable; report it (ideally with the message) as a bug. |

The set of codes is closed: these five values are the complete list.

### Retries and idempotency

The server automatically retries transient upstream failures: HTTP 429 (honoring `Retry-After`), plus 502/503/504 and connection timeouts for writes. For the non-idempotent operations — `create_confluence_page` and `upload_confluence_page_attachment` — a retry can, in rare cases, apply the request twice: if Confluence processed the original call but the response was lost in transit (for example, a proxy returned 502), the retried call may create a duplicate page or an extra attachment version. `update_confluence_page` and `move_confluence_page` are protected by the `expectedVersion` check, but not always with a clean `VersionMismatch` on the same call: if a retry hits the version Confluence already applied, that call surfaces as `UpstreamError` (an upstream HTTP conflict), and it is the next invocation — now holding a stale `expectedVersion` — that fails fast with `VersionMismatch`; either way, a double-applied write never succeeds silently. If a create or upload fails with `UpstreamError` on an unreliable network, verify the result first (for example with `list_confluence_pages` or `list_confluence_page_attachments`) before retrying.

## Input Validation

Tool arguments are validated against `tools/<name>/input.schema.json` (JSON Schema draft 2020-12) with `ajv` + `ajv-formats` before the handler runs:

- Unknown argument fields are rejected (`additionalProperties: false`).
- Any validation failure returns an `InvalidParams` error with a message listing the offending fields.

## Compatibility Mode for Legacy Clients

Reading `structuredContent` requires an MCP client that supports structured tool results (MCP protocol version 2025-06-18 or later). For older clients that only read the `content` array, set `CONFLUENCE_TEXT_CONTENT_COMPAT=true` (or `yes`/`1`): successful responses then **additionally** carry the serialized `structuredContent` JSON as a text block in `content`:

```json
{
  "content": [{ "type": "text", "text": "{\"pageId\":\"123\",\"version\":18}" }],
  "structuredContent": { "pageId": "123", "version": 18 }
}
```

This setting has no effect on error responses — they always carry a text block regardless. The default is `false` (empty `content` on success), which avoids paying for the same payload twice on modern clients.

A telltale symptom that a client needs this flag: successful tool calls look "empty" in the chat while errors show up fine. See the [troubleshooting guide](troubleshooting.md).
