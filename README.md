# mcp-confluence-file-based

[![CI](https://github.com/atoropchin/mcp-confluence-file-based/actions/workflows/ci.yml/badge.svg)](https://github.com/atoropchin/mcp-confluence-file-based/actions/workflows/ci.yml)
[![CodeQL](https://github.com/atoropchin/mcp-confluence-file-based/actions/workflows/codeql.yml/badge.svg)](https://github.com/atoropchin/mcp-confluence-file-based/actions/workflows/codeql.yml)
[![npm version](https://img.shields.io/npm/v/mcp-confluence-file-based.svg)](https://www.npmjs.com/package/mcp-confluence-file-based)

Translations: [Russian](docs/README.ru.md), [Spanish](docs/README.es.md), [Chinese](docs/README.zh.md).

This MCP server is designed for safe reading and editing of large Confluence pages in storage XHTML. Instead of sending the full `body.storage.value` directly into the LLM context, the server saves the XHTML body to a local file and returns only metadata plus the file path to the model.

This file-based flow reduces context overflow risk, helps with large tables and `ac:structured-macro`, and lowers the chance of accidentally breaking XML/macros during page updates. Writes are performed only from local XHTML files and protected with an `expectedVersion` check to avoid silent overwrites during concurrent edits.

The approach is especially useful for Confluence Data Center / On-Premise and corporate environments where PAT, self-signed TLS, and complex macro-heavy pages are common. If you need broad read-only search across Confluence Cloud, comments, or integration with Atlassian cloud capabilities, a broader MCP server may be a better fit.

## Main Workflow

1. MCP client calls a tool, for example `get_confluence_page`, with `pageId` or `pageUrl`.
2. The server fetches page data from Confluence REST API.
3. For read operations, storage XHTML is saved into local cache (`CONFLUENCE_CACHE_DIR` or system temp), and the response `structuredContent` returns metadata plus a `bodyFile` path.
4. LLM reads and edits XHTML in local files instead of inline payloads.
5. For writes, the client calls `update_confluence_page` or `create_confluence_page` with a local `bodyFile` path (`update_confluence_page` also requires `expectedVersion`).

Every tool call returns JSON only. On success, `structuredContent` is a flat object matching the tool's `outputSchema`, and the MCP `content` array is always empty. On failure, the tool result has `isError: true` and `structuredContent` is `{ "error": { "code", "message" } }`, where `code` is one of `InvalidParams`, `VersionMismatch`, `FileError`, `UpstreamError`, or `InternalError`.

### End-to-End Example

```text
1) get_confluence_page(pageId="123")
   -> structuredContent: {
        "pageId": "123",
        "version": 17,
        "bodyFile": "/.../mcpcfb-get-123-v17-....xhtml",
        "bodySha256": "..."
      }

2) Edit that XHTML file locally (preserve valid storage XHTML/macros)

3) update_confluence_page(
     pageId="123",
     bodyFile="/.../mcpcfb-get-123-v17-....xhtml",
     expectedVersion=17
   )
   -> structuredContent: { "pageId": "123", "currentVersion": 17, "version": 18, ... }
```

If Confluence version changed in the meantime, the update is rejected with a `VersionMismatch` error; re-read the page and re-apply changes.

## Why Storage XHTML in a File

- Confluence storage format reference: [Confluence Storage Format (Atlassian)](https://confluence.atlassian.com/doc/confluence-storage-format-790796544.html)
- This MCP stores large XHTML bodies in local files so the model can inspect and edit focused fragments such as `table`, `tr`, and `ac:structured-macro` without pushing the whole page body into the chat context.

## Tools

| Tool | Description |
| --- | --- |
| `add_confluence_page_labels` | Add labels to a page idempotently. |
| `create_confluence_page` | Create a page from a local storage XHTML `bodyFile`. |
| `get_confluence_page` | Fetch a page and store its body in a local `bodyFile`. |
| `list_confluence_child_pages` | List direct child pages. |
| `list_confluence_page_attachments` | List attachment metadata for a page (up to 100, no binary or download URLs). |
| `list_confluence_page_labels` | List labels on a page. |
| `list_confluence_pages` | List pages via structured allowlist filters (space, dates, title, label, parent/ancestor) with server-built CQL. |
| `move_confluence_page` | Move a page under a new parent with strict version check. |
| `remove_confluence_page_labels` | Remove labels from a page idempotently. |
| `update_confluence_page` | Update a page from a local `bodyFile` with strict version check. |
| `upload_confluence_page_attachment` | Upload a local file as a page attachment, creating it or a new version of an existing filename. |

## Runtime Configuration (ENV)

| Variable | Required | Description |
| --- | --- | --- |
| `CONFLUENCE_BASE_URL` | Yes | Base URL, for example `https://confluence.example.com`. |
| `CONFLUENCE_PAT` | Yes | Confluence Personal Access Token. |
| `CONFLUENCE_INSECURE_TLS` | No | Set to `yes`, `true`, or `1` only in trusted self-signed TLS environments. Any other value (or unset) is treated as `false`. The server logs a one-time startup warning when enabled. |
| `CONFLUENCE_CACHE_DIR` | No | Absolute path for cached storage XHTML files. |
| `CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS` | No | Cache cleanup interval in milliseconds. Defaults to `60000`. |
| `CONFLUENCE_BODY_FILE_MAX_BYTES` | No | Symmetric read/write body-file limit in bytes. Default `0` means no hard cap (operator opt-in). |
| `CONFLUENCE_MAX_TOTAL_PAGES` | No | Hard cap for total results returned by paginated list tools (`list_confluence_child_pages`, `list_confluence_pages`). Defaults to `5000`. |
| `CONFLUENCE_MAX_TOTAL_CHILD_PAGES` | No | Deprecated alias for `CONFLUENCE_MAX_TOTAL_PAGES`. If both are set, `CONFLUENCE_MAX_TOTAL_PAGES` takes precedence. |
| `CONFLUENCE_ATTACHMENT_MAX_BYTES` | No | Maximum file size in bytes accepted by `upload_confluence_page_attachment`. Defaults to `5242880` (5 MiB). |

## Client Setup

### npx (recommended)

```json
{
  "mcpServers": {
    "confluence": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "mcp-confluence-file-based"],
      "env": {
        "CONFLUENCE_BASE_URL": "https://confluence.example.com",
        "CONFLUENCE_PAT": "YOUR_PAT",
        "CONFLUENCE_INSECURE_TLS": "false",
        "CONFLUENCE_CACHE_DIR": "/tmp/mcp-confluence-cache",
        "CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS": "60000"
      }
    }
  }
}
```

### Local run from sources

```bash
npm ci
npm start
```

Requires Node.js `>=20`.

For explicit client config, run `dist/server.js` with `node` and pass the same ENV values.

## Architecture

- `dist/server.js` - runtime entrypoint (compiled from TypeScript).
- `src/*.ts` - primary TypeScript source.
- `dist/` - compiled TS runtime artifacts.

`dist/` is a build artifact and is intentionally not committed to git. It is generated by `npm run build` and validated in CI/release checks.

## Security Considerations

- Keep `CONFLUENCE_PAT` in environment variables only.
- Use `CONFLUENCE_INSECURE_TLS=yes/true/1` only in trusted private environments; any other value is treated as `false`.
- Treat cache files as sensitive because they may contain private Confluence data.
- `create/update` read page bodies only from local files, not inline tool params.
- Default read/write body policy has no hard cap (`CONFLUENCE_BODY_FILE_MAX_BYTES=0`); operators can set an explicit limit when needed.
- `update_confluence_page` and `move_confluence_page` require `expectedVersion` and block mismatched writes.
- See [SECURITY.md](SECURITY.md) for detailed operator notes.

## Documentation

- [README.ru.md](docs/README.ru.md)
- [README.es.md](docs/README.es.md)
- [README.zh.md](docs/README.zh.md)
- [SECURITY.md](SECURITY.md)
- [CONTRIBUTING.md](CONTRIBUTING.md)
- [CHANGELOG.md](CHANGELOG.md)

