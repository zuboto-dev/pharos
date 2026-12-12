# Security Policy

## Supported Versions

Pharos is currently in active open-source pre-1.0 development (`v0.3.0`). Security fixes are applied to the latest commit on `main`.

| Version | Supported |
| :------ | :-------- |
| `main` (`0.3.x`) | Yes |
| Earlier snapshots | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue with exploit details.

Instead, report security vulnerabilities privately using GitHub Security Advisories:

- **Private Security Advisory:** https://github.com/zuboto-dev/pharos/security/advisories/new

Include as much of the following as practical so we can reproduce and fix the issue quickly:

- Affected component (HTTP server, MCP endpoint, report CSP sandbox, Desktop Electron wrapper, `.mcpb` bundle, or docs/site)
- Pharos commit SHA or version (`GET /api/health` or `pnpm pharos --version`) and Node.js version
- Minimal reproduction steps or proof-of-concept payload
- Expected vs. observed impact

We aim to acknowledge reports within **72 hours** and coordinate a fix before public disclosure.

## Security Architecture Highlights

- **Loopback default:** `PHAROS_HOST` defaults to `127.0.0.1`. Set `PHAROS_AUTH_TOKEN` and terminate TLS at a reverse proxy or encrypted mesh whenever binding beyond loopback (see [docs/SELF-HOSTING.md](./docs/SELF-HOSTING.md)).
- **Report CSP sandbox:** Visual reports under `/reports/:docId` enforce `default-src 'none'`, blocking external network loads, nested frames, and parent-window DOM access.
- **Desktop sandboxing:** The Electron wrapper runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `<webview>` disabled, and zero raw `ipcRenderer` bindings (see [docs/DESKTOP-APP.md](./docs/DESKTOP-APP.md)).
