# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-08-01

### Breaking changes

- All tools now return JSON-only results instead of text responses; the old text format (`Title:`, `BodyFile:`, `PageId:`, ...) has been removed. On success, `structuredContent` is a flat object matching the tool's `outputSchema` and the MCP `content` array is empty. On failure, the result has `isError: true` and a single `content` text block with serialized JSON `{ error: { code, message } }`; there is no `structuredContent` on errors.
- `update_confluence_page`: the `newContentFile` argument was renamed to `bodyFile`.
- `create_confluence_page`: the `bodyStorageFile` argument was renamed to `bodyFile`.
- `list_confluence_pages` and `list_confluence_child_pages`: the `limit` argument was renamed to `pageSize` (it controls the Confluence REST pagination batch size per request, not the overall result cap, which remains `CONFLUENCE_MAX_TOTAL_PAGES`).
- Strict input validation: unknown argument fields are now rejected (`additionalProperties: false`) and reported as an `InvalidParams` error.
- Tool errors (invalid arguments, version mismatches, file errors, upstream Confluence errors, internal errors) are now returned as `isError: true` with the unified error contract described above instead of text messages or protocol-level errors.
- Reading `structuredContent` requires an MCP client that supports structured tool results (MCP protocol version 2025-06-18 or later); see the new `CONFLUENCE_TEXT_CONTENT_COMPAT` option below for older clients.

### Added

- New tools: `list_confluence_pages`, `list_confluence_page_attachments`, `upload_confluence_page_attachment`.
- `outputSchema`, `annotations`, and `title` metadata for every tool, loaded from a per-tool folder structure (`tools/<name>/{tool.json,input.schema.json,output.schema.json}`); every output schema field now has a `description`.
- New ENV variables: `CONFLUENCE_MAX_TOTAL_PAGES` (general pagination hard cap, default `5000`), `CONFLUENCE_ATTACHMENT_MAX_BYTES` (attachment upload size limit, default `5242880`), and `CONFLUENCE_TEXT_CONTENT_COMPAT` (default `false`; when enabled, successful responses additionally carry a serialized JSON text block in `content` for legacy clients that only read `content`, with no effect on error responses).
- New metadata fields on existing tool responses, for example `type`, `status`, `spaceName`, `versionMinorEdit`, `versionMessage`, `versionWhen`, `currentVersion`, `createdDate`, `ancestors`, and `labelId`.

### Fixed

- `list_confluence_pages` date filters (`modifiedFrom`, `modifiedTo`, `createdFrom`, `createdTo`) now generate CQL datetime literals in the `yyyy-MM-dd HH:mm` UTC format instead of full ISO 8601 strings, which the Confluence Data Center CQL parser rejects with HTTP 400 (confirmed on a live instance). Bounds are applied at minute precision; seconds are truncated. The timezone-less literal is interpreted in the Confluence account's timezone, so bounds shift by that account's UTC offset when it is not UTC.
- List and page results no longer substitute empty strings for decorative metadata fields (`versionWhen`, `createdDate`, `spaceName`, and similar) that Confluence did not return; such fields are now omitted, and only fields critical to the result (`pageId`, `version`, ...) remain required.
- HTTP 429 responses from Confluence now honor a valid `Retry-After` header (capped at 15s) instead of always falling back to exponential backoff.
- `move_confluence_page` no longer silently overwrites page content when Confluence's response is missing `body.storage.value`; the move now fails with an `UpstreamError` instead.

### Changed

- The per-operation circuit breaker now counts failed calls rather than every retry attempt before opening, avoiding premature trips caused by a single call's internal retries.

### Migration notes

- Rename `newContentFile` to `bodyFile` in `update_confluence_page` calls, and `bodyStorageFile` to `bodyFile` in `create_confluence_page` calls.
- Rename `limit` to `pageSize` in `list_confluence_pages` and `list_confluence_child_pages` calls.
- Read tool results from `structuredContent` instead of parsing text output; on failure, check `isError` and parse the JSON in the `content` text block for `error.code` / `error.message` (there is no `structuredContent` on errors).
- Handle the five stable error codes: `InvalidParams`, `VersionMismatch`, `FileError`, `UpstreamError`, `InternalError`.
- If the MCP client does not support `structuredContent`, set `CONFLUENCE_TEXT_CONTENT_COMPAT=true` to also receive successful results as a serialized JSON text block in `content`.
- `CONFLUENCE_MAX_TOTAL_CHILD_PAGES` still works as a backward-compatible alias for `CONFLUENCE_MAX_TOTAL_PAGES`; if both are set, `CONFLUENCE_MAX_TOTAL_PAGES` takes precedence.

## [1.0.0] - 2026-05-28

### Added

- TypeScript-first runtime (`dist` entrypoint) with TS-only source flow.
- CI/governance baseline: CodeQL, Dependabot, templates, CODEOWNERS, release workflow.
- Structured translation alignment tests for EN/RU/ES/ZH README files.

### Changed

- Build and test flow now compiles before runtime tests.
- Security and runtime docs expanded for body-file and TLS operator behavior.
