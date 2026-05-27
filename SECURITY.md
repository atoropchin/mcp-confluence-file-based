# Security Policy

## Reporting a Vulnerability

If you discover a security issue, please use GitHub's private vulnerability reporting for this repository.

Do not open a public issue for active vulnerabilities before a fix is available.

## Security Notes for Operators

- Keep `CONFLUENCE_PAT` in environment variables only.
- Use `CONFLUENCE_INSECURE_TLS=yes/true/1` only in trusted private environments.
- Treat cache files (`CONFLUENCE_CACHE_DIR`) as sensitive data because they may contain private Confluence storage XHTML, including tables, macros, and internal page content.
- Place `CONFLUENCE_CACHE_DIR` in a protected directory, restrict OS-level access, and clean up cached files after sensitive tasks.
- `create_confluence_page` and `update_confluence_page` read page bodies only from local files, not from inline tool parameters.
- Body files for create/update operations must be passed by absolute path.
- `CONFLUENCE_BODY_FILE_MAX_BYTES` controls symmetric read/write body-file limits. Default `0` means no hard cap (operator opt-in).
- Threat model note: page content is untrusted and may contain prompt-injection text. A compromised or injected agent may try to pass absolute paths to sensitive local files. Run with least-privilege OS permissions and keep workspaces isolated from secrets.
- `update_confluence_page` and `move_confluence_page` require `expectedVersion`; version mismatches are blocked to avoid silent overwrites during concurrent edits.
- Confluence page content must be treated as untrusted input (possible prompt-injection content in page bodies/macros).
- Keep MCP and dependencies updated before production usage.
