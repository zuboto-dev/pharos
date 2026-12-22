# Contributing to Pharos

Thank you for contributing to Pharos. Pharos is built around a calm, local-first architecture for non-technical builders working alongside AI agents.

## Requirements

- Node.js `22.13+`, `24.x`, or `26+` (for built-in `node:sqlite`)
- `pnpm` (version pinned via `packageManager` in `package.json`)

## Local Development

```bash
pnpm install
pnpm dev
```

- Web viewer: `http://localhost:5173`
- Local API, CSP report server, and Streamable HTTP MCP: `http://127.0.0.1:4310`
- Local workspace data defaults to `~/.pharos-v2/` (use `PHAROS_HOME=/tmp/pharos-dev` for an isolated test workspace).

## Architecture Guardrails

1. **8-tool MCP cap:** The agent-facing MCP surface stays locked at 8 tools (`list_projects`, `project_snapshot`, `list_inbox`, `upsert_progress`, `publish_document`, `attach_file`, `ask_decision`, `read_document`). Extend existing tool payloads rather than adding new top-level tools.
2. **Self-contained, CSP-safe visual reports:** Reports must never make external network calls or load external scripts/fonts/stylesheets. All published HTML passes `validateVisualReportHtml` and `lintVisualReportHtml`.
3. **Plain language for owners:** User-facing UI copy and report check notes must avoid software-development jargon and internal identifiers.
4. **No personal or private data in git:** Keep all starter fixtures, tests, and documentation strictly fictional and generic. Never commit `.db` files or local data directories.
5. **Tests must be isolated:** Never read or write `~/.pharos-v2/` inside tests; always use temporary directories.

## Verification Before Opening a Pull Request

Run the full check suite from the repository root:

```bash
pnpm build
pnpm typecheck
pnpm test
```

Format any files you modified with Prettier:

```bash
npx prettier --write <changed-files>
```

## License

By contributing to Pharos, you agree that your contributions will be licensed under the [Apache License, Version 2.0](./LICENSE).
