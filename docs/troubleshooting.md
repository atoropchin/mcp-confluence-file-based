# Troubleshooting

Common first-run and everyday issues, each with the symptom, the cause, and the fix. Error payloads mentioned below follow the [tool result contracts](contracts.md); configuration variables are described in the [runtime configuration reference](configuration.md).

## Successful tool results look empty

**Symptom.** Tool calls succeed, but the client shows nothing — while errors display fine.

**Cause.** The client only reads the MCP `content` array and does not support `structuredContent` (MCP protocol versions older than 2025-06-18).

**Fix.** Set `CONFLUENCE_TEXT_CONTENT_COMPAT=true` so successful responses also include a serialized JSON text block in `content`. Error responses already include a text block regardless of this setting.

## TLS certificate errors when connecting to Confluence

**Symptom.** Every tool call fails with an `UpstreamError` mentioning a certificate problem (for example "self-signed certificate" or "unable to verify the first certificate").

**Cause.** Your Confluence instance uses a self-signed or internal-CA certificate that Node.js does not trust out of the box.

**Fix.** Preferably, add your internal CA to the Node trust store by setting `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` in the same `env` block. In a trusted private network you can instead set `CONFLUENCE_INSECURE_TLS=true`, which disables certificate verification entirely (the server logs a startup warning while it is active).

## Every call fails with HTTP 401

**Symptom.** Tool calls fail with an `UpstreamError` carrying HTTP status 401.

**Cause.** The Personal Access Token is missing, mistyped, revoked, or expired.

**Fix.** Check `CONFLUENCE_PAT` in your client config, or create a fresh token in Confluence under your profile → **Personal Access Tokens**. Remember the token inherits your account's permissions — HTTP 403 on specific pages means your account lacks access to them.

## Updates rejected with `VersionMismatch`

**Symptom.** `update_confluence_page` or `move_confluence_page` fails with a `VersionMismatch` error.

**Cause.** This is protection, not a malfunction: someone edited the page after your assistant read it, and blindly writing would overwrite their changes.

**Fix.** Ask the assistant to re-read the page (`get_confluence_page`) and re-apply the edit on top of the fresh version. Do not retry the same call with the old `expectedVersion`.

## The server does not start via npx

**Symptom.** The MCP client reports that the server process exited immediately, or `npx` prints an engine error.

**Cause.** Node.js older than 20 is not supported (`engines` requires `>=20`), or `npx` cannot download the package due to restricted network access.

**Fix.** Check `node --version` and upgrade to Node.js 20+ if needed. In offline or proxy-restricted environments, install the package explicitly through your registry mirror and point the client at the installed `dist/server.js` instead of `npx`.
