# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-08-01

### Breaking changes

- All tools now return JSON-only `structuredContent` instead of text responses; the old text format (`Title:`, `BodyFile:`, `PageId:`, ...) has been removed, and the MCP `content` array is always empty.
- `update_confluence_page`: the `newContentFile` argument was renamed to `bodyFile`.
- `create_confluence_page`: the `bodyStorageFile` argument was renamed to `bodyFile`.
- Strict input validation: unknown argument fields are now rejected (`additionalProperties: false`) and reported as an `InvalidParams` error.
- Tool errors (invalid arguments, version mismatches, file errors, upstream Confluence errors, internal errors) are now returned as `isError: true` with `structuredContent: { error: { code, message } }` instead of text messages or protocol-level errors.

### Added

- New tools: `list_confluence_pages`, `list_confluence_page_attachments`, `upload_confluence_page_attachment`.
- `outputSchema`, `annotations`, and `title` metadata for every tool, loaded from a per-tool folder structure (`tools/<name>/{tool.json,input.schema.json,output.schema.json}`).
- New ENV variables: `CONFLUENCE_MAX_TOTAL_PAGES` (general pagination hard cap, default `5000`) and `CONFLUENCE_ATTACHMENT_MAX_BYTES` (attachment upload size limit, default `5242880`).
- New metadata fields on existing tool responses, for example `type`, `status`, `spaceName`, `versionMinorEdit`, `versionMessage`, `versionWhen`, `currentVersion`, `createdDate`, `ancestors`, and `labelId`.

### Migration notes

- Rename `newContentFile` to `bodyFile` in `update_confluence_page` calls, and `bodyStorageFile` to `bodyFile` in `create_confluence_page` calls.
- Read tool results from `structuredContent` instead of parsing text output; on failure, check `isError` and read `structuredContent.error.code` / `structuredContent.error.message`.
- Handle the five stable error codes: `InvalidParams`, `VersionMismatch`, `FileError`, `UpstreamError`, `InternalError`.
- `CONFLUENCE_MAX_TOTAL_CHILD_PAGES` still works as a backward-compatible alias for `CONFLUENCE_MAX_TOTAL_PAGES`; if both are set, `CONFLUENCE_MAX_TOTAL_PAGES` takes precedence.

## [1.0.0] - 2026-05-28

### Added

- TypeScript-first runtime (`dist` entrypoint) with TS-only source flow.
- CI/governance baseline: CodeQL, Dependabot, templates, CODEOWNERS, release workflow.
- Structured translation alignment tests for EN/RU/ES/ZH README files.

### Changed

- Build and test flow now compiles before runtime tests.
- Security and runtime docs expanded for body-file and TLS operator behavior.
