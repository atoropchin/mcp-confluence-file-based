# Contributing

Thanks for contributing to `mcp-confluence-file-based`.

## Development Setup

Requirements:

- Node.js `>=20`
- npm `>=10`

Install and run checks:

```bash
npm ci
npm run check
npm run lint
npm test
```

## Project Conventions

- Runtime source of truth is TypeScript under `src/*.ts`.
- `dist/` is a build artifact and is intentionally not committed.
- Keep tool descriptors (`tools/<name>/tool.json`, `input.schema.json`, `output.schema.json`) aligned with runtime handlers.
- Tools return JSON-only `structuredContent`; do not reintroduce text-formatted responses.
- Preserve write safety guarantees (`expectedVersion`, path safety, and body-file flow).

## Pull Requests

- Keep changes focused and reviewable.
- Include a clear test plan in the PR description.
- Ensure CI is green before requesting review.

## Security

- Never commit secrets (PATs, tokens, credentials, private data).
- For vulnerabilities, use GitHub private vulnerability reporting.
