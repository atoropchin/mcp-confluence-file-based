# Runtime Configuration Reference

All configuration is passed through environment variables (usually via the `env` block of your MCP client config; see the Quick Start section of the [README](../README.md)). Two variables are required, everything else has a safe default.

Boolean variables (`CONFLUENCE_INSECURE_TLS`, `CONFLUENCE_TEXT_CONTENT_COMPAT`) accept `yes`, `true`, or `1` (case-insensitive); any other value — or an unset variable — is treated as `false`.

## `CONFLUENCE_BASE_URL`

Required. No default.

### Description

Root URL of your Confluence Data Center / Server instance, including the scheme — for example `https://confluence.example.com`. A single trailing slash is stripped automatically. All REST API requests are built on top of this URL.

### Practical use

Use the same address you open in the browser to reach Confluence, without any page path. If your instance lives behind a reverse proxy under a context path (for example `https://intranet.example.com/confluence`), include that path.

## `CONFLUENCE_PAT`

Required. No default.

### Description

Confluence Personal Access Token. The server sends it as a Bearer token with every REST request; no username or password is used.

### Practical use

Create it in Confluence under your profile → **Personal Access Tokens**, or ask your administrator for one. The token inherits your permissions, so pages you cannot edit in the browser cannot be edited through this server either. Keep it in environment variables only — never commit it to a repository. Rotate it per your company policy; when it expires, tool calls start failing with `UpstreamError` (HTTP 401).

## `CONFLUENCE_INSECURE_TLS`

Optional. Default: `false`.

### Description

When enabled (`yes`/`true`/`1`), disables TLS certificate verification for requests to Confluence. The server logs a one-time warning at startup when this is active.

### Practical use

For corporate Confluence instances behind self-signed or internal-CA certificates that Node.js does not trust out of the box. Enable it only inside a trusted private network; on the public internet it would expose your PAT to man-in-the-middle attacks. If you can instead add the internal CA to the Node trust store (`NODE_EXTRA_CA_CERTS`), prefer that.

## `CONFLUENCE_CACHE_DIR`

Optional. Default: `<system temp>/mcp-confluence-file-based-cache`.

### Description

Absolute path of the directory where the server stores page bodies as local `.xhtml` files (the `bodyFile` paths returned by read tools). The directory is created automatically with `0700` permissions.

### Practical use

Point it at a project-local or encrypted location if you want the cached page bodies easy to find or better protected — they may contain private Confluence content and should be treated as sensitive. The default in the system temp directory works fine for everyday use. See [SECURITY.md](../SECURITY.md) for operator guidance.

## `CONFLUENCE_CACHE_CLEANUP_INTERVAL_MS`

Optional. Default: `60000` (1 minute).

### Description

How often, in milliseconds, the server scans the cache directory and deletes its own stale files. Only files managed by this server (named `mcpcfb-*.xhtml`) are ever touched, and only when they are older than 24 hours; anything else in the directory is left alone.

### Practical use

The default is right for almost everyone: an editing session works with fresh files, and yesterday's bodies get cleaned up in the background. Increase the interval if the directory holds tens of thousands of files and the periodic scan becomes noticeable; the 24-hour file lifetime itself is fixed and does not depend on this setting.

## `CONFLUENCE_BODY_FILE_MAX_BYTES`

Optional. Default: `0` (no limit).

### Description

Symmetric size limit, in bytes, for page body files — applied both when saving a fetched page body to the cache and when reading a `bodyFile` for `create`/`update`. `0` (the default) or an invalid value means no limit.

### Practical use

An operator guardrail. Set it, for example, to `10485760` (10 MiB) to stop an agent from accidentally publishing a runaway file or pulling an absurdly large page into the local disk. When the limit is exceeded, the tool fails with a clear "too large" error instead of proceeding.

## `CONFLUENCE_MAX_TOTAL_PAGES`

Optional. Default: `5000`.

### Description

Hard cap on the total number of results collected by the paginated list tools (`list_confluence_pages`, `list_confluence_child_pages`) and by internal label pagination. When the cap is hit, results are trimmed to exactly this count.

### Practical use

Protects against unbounded listings in very large spaces — thousands of results are rarely useful to a model anyway. Lower it (for example to `500`) if your assistant only ever needs recent or narrow listings and you want tighter latency and memory bounds.

## `CONFLUENCE_MAX_TOTAL_CHILD_PAGES`

Optional. Deprecated.

### Description

Backward-compatible alias for `CONFLUENCE_MAX_TOTAL_PAGES`, kept for configs written against 1.x. If both variables are set, `CONFLUENCE_MAX_TOTAL_PAGES` takes precedence.

### Practical use

Only relevant if you are migrating an existing 1.x configuration. Rename it to `CONFLUENCE_MAX_TOTAL_PAGES` at the next convenient moment; new setups should not use this variable.

## `CONFLUENCE_ATTACHMENT_MAX_BYTES`

Optional. Default: `5242880` (5 MiB).

### Description

Maximum file size, in bytes, accepted by `upload_confluence_page_attachment`. Unlike the body-file limit, "no limit" is not supported here: `0` or an invalid value falls back to the default.

### Practical use

Raise it if your team routinely attaches larger artifacts (exported diagrams, PDFs) — for example `20971520` for 20 MiB. Keep in mind Confluence enforces its own server-side attachment limit, so match or stay below what your instance allows.

## `CONFLUENCE_TEXT_CONTENT_COMPAT`

Optional. Default: `false`.

### Description

When enabled (`yes`/`true`/`1`), successful tool results additionally carry the serialized `structuredContent` JSON as a text block in `content`, for MCP clients that do not read `structuredContent` (protocol versions older than 2025-06-18). Has no effect on error responses, which always carry a text block. See [Tool result contracts](contracts.md) for the full result shapes.

### Practical use

Turn it on if successful tool calls look "empty" in your client while errors display fine — that is the telltale symptom of a legacy client. Leave it off with modern clients (Cursor, Claude Desktop): the default avoids sending the same payload twice and keeps token usage lower.
