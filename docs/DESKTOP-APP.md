# Pharos Desktop App (Open-Source Electron Wrapper)

Pharos Desktop packages the local Pharos viewer, REST API, live SSE stream, sandboxed visual report reader, and 7-tool Streamable HTTP MCP server (`/mcp`) into a standalone native desktop app for macOS (`.dmg`), Windows (`.exe`), and Linux (`.AppImage`) — with zero manual Node.js setup required for end users.

## 1. End-User Installation (Prebuilt GitHub Releases)

Download the prebuilt installer for your platform from [GitHub Releases (`v0.4.0`)](https://github.com/zuboto-dev/pharos/releases/tag/v0.4.0) — no Node.js or build tools required:

| Platform | Installer Artifact | Architectures | Notes |
| :------- | :----------------- | :------------ | :---- |
| **macOS** | `Pharos-<version>-mac-<arch>.dmg` (or `.zip`) | Apple Silicon (`arm64`) & Intel (`x64`) | Drag **Pharos.app** into `/Applications`. |
| **Windows** | `Pharos-<version>-win-x64-setup.exe` | `x64` | NSIS per-user installer; preserves `~/.pharos-v2` on uninstall. |
| **Linux** | `Pharos-<version>-linux-x86_64.AppImage` / `Pharos-<version>-linux-arm64.AppImage` | `x86_64` (`x64`) & `arm64` | Mark executable (`chmod +x Pharos-*.AppImage`) and run directly. |
| **Claude Desktop** | `pharos-<version>.mcpb` | Cross-platform | Double-click to install the 7-tool MCP extension into Claude Desktop. |

Every GitHub Release also includes `SHA256SUMS.txt` so you can verify downloads before opening (`shasum -a 256 -c SHA256SUMS.txt`).

> **Unsigned open-source builds:** Community/local builds are unsigned by default unless signing credentials are configured (see Section 6). On first launch of an unsigned build, macOS Gatekeeper may require right-click → **Open** (or **System Settings → Privacy & Security → Open Anyway**), and Windows SmartScreen may show **More info → Run anyway**.

## 2. Shared Local Workspace (`~/.pharos-v2`)

Pharos Desktop reads and writes the exact same local SQLite WAL workspace (`~/.pharos-v2/pharos.db`, `files/`, and `backups/`) as:

- **Terminal CLI** (`pnpm pharos`), and
- **Claude Desktop `.mcpb` extension** (`stdio` MCP transport — see [CLAUDE-DESKTOP.md](./CLAUDE-DESKTOP.md)).

Because SQLite runs in WAL mode and the viewer polls `PRAGMA data_version`, updates published by Claude Desktop over `stdio` or by CLI/IDE agents over Streamable HTTP appear live in Pharos Desktop without restarting.

Set `PHAROS_HOME=/custom/path` before launching Pharos Desktop if you want to point it at a separate workspace directory.

## 3. Smart Loopback Attach vs. Embedded Server

On startup, Pharos Desktop resolves its local backend cleanly on loopback (`127.0.0.1`):

1. **Probe existing local Pharos (`http://127.0.0.1:4310/api/health`, or `PHAROS_PORT`):**
   - If a compatible, unauthenticated 7-tool local Pharos server is already running (for example, you started `pnpm pharos` or `pnpm dev` in a terminal), Pharos Desktop **attaches to that running server's UI** without spawning a duplicate process or taking ownership of its lifecycle.
   - Closing or quitting Pharos Desktop **never stops** an external server it attached to.
2. **Start embedded local server:**
   - If no local Pharos server is listening, Pharos Desktop starts an embedded loopback Pharos server serving the bundled web UI and `/mcp`, and shuts it down cleanly (flushing SQLite with a 3-second bounded drain so lingering MCP/SSE streams never stall quit) when you exit the app.
3. **Automatic port-conflict fallback:**
   - If `PHAROS_PORT` (`4310`) is occupied by a non-Pharos service, an auth-gated local instance, or a server pointing at a different `PHAROS_HOME`, Pharos Desktop automatically starts its embedded server on an available OS-assigned loopback port (`127.0.0.1:<ephemeral>`).

Set `PHAROS_DESKTOP_FORCE_EMBEDDED=1` to skip probing and always run an embedded instance.

## 4. Native Desktop Menu Actions

The **Workspace** (macOS) / **Pharos** (Windows & Linux) menu provides quick local-first controls:

- **Set Up Local AI Agents… (`Cmd/Ctrl+Shift+A`):** Detects installed local AI coding clients (Antigravity, Claude Code, Codex, Cursor) and connects them in 1 click without terminal commands — configuring the active loopback MCP endpoint, reporting rules, hooks, and the bundled `pharos-reporter` visual brief skill (unpacked from `skills/**` inside the app bundle).
- **Copy MCP Endpoint (`Cmd/Ctrl+Shift+M`):** Copies `http://127.0.0.1:<port>/mcp` to your clipboard for CLI and IDE MCP clients.
- **Create Backup Now (`Cmd/Ctrl+Shift+B`):** Creates a WAL-consistent SQLite snapshot via `VACUUM INTO` in `~/.pharos-v2/backups/`. In attached mode, Pharos Desktop requests the snapshot from the running server's `GET /api/backup` endpoint rather than opening a second database handle against another process's SQLite file.
- **Open Pharos Data Folder:** Opens `~/.pharos-v2` (or your active `PHAROS_HOME`) in Finder / File Explorer / file manager.
- **Open in Browser:** Opens the running local Pharos URL in your default web browser.
- **Check Health:** Verifies `/api/health`, shows whether Desktop is running embedded or attached, and reports the active MCP URL, tool count (`7`), workspace path, and backup count.
- **Check for Updates… & Check for Updates Automatically (opt-in):** Uses `electron-updater` against GitHub Releases (with a read-only HTTPS fallback when unpackaged) only when triggered by the user or explicitly opted in. Automatic startup checks are **off by default** (zero unsolicited network calls), auto-download and auto-install-on-quit stay disabled until you explicitly confirm, and `PHAROS_DISABLE_UPDATE_CHECK=1` disables update checks completely for air-gapped environments.
- **Reload (`Cmd/Ctrl+R`):** Reloads the local Pharos view.

## 5. Security Architecture

Pharos Desktop treats the renderer window as untrusted browser content:

- **Hardened `BrowserWindow`:** `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, and `<webview>` tags disabled.
- **Single-instance lock:** Second launches focus the existing window instead of spawning duplicate embedded servers.
- **Strict navigation & redirect policy:** Only exact same-origin navigation on the active loopback Pharos origin is allowed inside the window. External links open in the host OS browser only if they use `http:` or `https:` without embedded credentials — `file:`, `javascript:`, `data:`, `smb:`, and custom URL schemes are blocked.
- **Zero raw IPC escape hatches:** The sandboxed preload (`dist/preload.cjs`) exposes only a frozen, read-only `window.pharosDesktop` runtime badge (`isDesktop`, `platform`, `versions`) with no `ipcRenderer` or Node APIs.
- **Display-checked window restoration:** Saved window bounds are clamped against currently connected displays so unplugging an external monitor never strands the window off-screen.
- **Loopback-only binding:** Embedded servers bind strictly to loopback (`127.0.0.1`, `localhost`, or `::1`).

## 6. Developer Build, Staging & Packaging

### Runtime Requirement: Electron 35+ Floor, Pinned to Supported Electron 45.7.0

Pharos uses Node's built-in `node:sqlite` (`Node >= 22.13.0`), which first became available in **Electron 35+** (`Node 22.14+`). Because Electron only provides security patches for its three newest major release lines, `apps/desktop/electron-builder.yml` pins the actively supported **Electron `45.7.0`** release (bundling **Node.js `24.22+`** and **Chromium `156`**). No native C++ SQLite addon compilation or `electron-rebuild` step is needed.

To keep workspace installs, CI, and Docker builds fast and offline-friendly, `electron` and `electron-builder` are intentionally **not** installed into the core workspace `pnpm-lock.yaml`; they are invoked only when launching or packaging the desktop binary.

### Build & Verify Artifacts (Offline / CI-Safe)

```bash
pnpm install
pnpm build
pnpm desktop:check   # Verify built artifacts & electron-builder.yml contract (dry run)
pnpm desktop:stage   # Stage symlink-free bundle + production dependencies into apps/desktop/dist/stage
```

### Run Unpacked Locally with Electron 45

```bash
pnpm desktop:build
npx --yes electron@45.7.0 apps/desktop/dist/stage
```

### Package Platform Installers (`.dmg` / `.exe` / `.AppImage`)

Run from `apps/desktop` after `pnpm desktop:build` on the target OS (or use `pnpm desktop:pack:mac` / `desktop:pack:win` / `desktop:pack:linux` from the repository root) so relative `build/entitlements.mac.plist` and `directories.app: dist/stage` paths always resolve cleanly inside `apps/desktop/`:

```bash
# macOS (.dmg + .zip for arm64 and x64)
(cd apps/desktop && npx --yes electron-builder@26.0.12 --config electron-builder.yml --mac --publish never)

# Windows (.exe NSIS installer for x64)
(cd apps/desktop && npx --yes electron-builder@26.0.12 --config electron-builder.yml --win --publish never)

# Linux (.AppImage for x64 and arm64)
(cd apps/desktop && npx --yes electron-builder@26.0.12 --config electron-builder.yml --linux --publish never)
```

Packaged installers are written to `apps/desktop/dist/release/`.

### Automated GitHub Releases (`.github/workflows/release-desktop.yml`)

Pushing a version tag matching `package.json` (for example `v0.4.0`) or manually running **Actions → Release Pharos Desktop** builds macOS (`arm64` + `x64`), Windows (`x64`), Linux (`x64` + `arm64`), and the Claude Desktop `.mcpb` archive in parallel, generates `SHA256SUMS.txt`, and publishes all assets to GitHub Releases.

### Code Signing, Notarization & Unsigned Fork Fallback

`apps/desktop/electron-builder.yml` uses `appId: com.zuboto.pharos`, bundles icons from `apps/desktop/build/` (`icon.icns`, `icon.ico`, `icon.png`), configures minimal Hardened Runtime entitlements (`apps/desktop/build/entitlements.mac.plist` and `entitlements.mac.inherit.plist` — enabling only `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory` without relaxing library validation or debugger protections), unpacks `skills/**` for in-app Agent Setup, and emits `electron-updater` manifests (`latest-mac.yml`, `latest.yml`, `latest-linux.yml`, `latest-linux-arm64.yml`).

Community forks and local builds produce unsigned installers cleanly out of the box (`CSC_IDENTITY_AUTO_DISCOVERY=false`, `notarize: false` when signing secrets are absent). For signed and notarized release builds in `.github/workflows/release-desktop.yml`, add repository secrets:

- **macOS Developer ID Signing:** `CSC_LINK` (base64 `.p12`) + `CSC_KEY_PASSWORD`. Enables `-c.forceCodeSigning=true` and verifies every packaged `Pharos.app` with `codesign --verify --deep --strict`.
- **macOS Apple Notarization (choose one):**
  - **App Store Connect API Key (recommended for CI):** `APPLE_API_KEY` (`.p8` PEM or base64), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`; or
  - **Apple ID + App-Specific Password:** `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
  - When paired with `CSC_LINK`, enables `-c.mac.notarize=true` and verifies stapled tickets on every packaged `Pharos.app` bundle with `xcrun stapler validate`.
- **Windows Authenticode Signing:** `WIN_CSC_LINK` + `WIN_CSC_KEY_PASSWORD` (and optional `WIN_PUBLISHER_NAME` matching the certificate CN for `electron-updater` signature verification). Enables `-c.forceCodeSigning=true` with SHA-256 signing and verifies the signed `.exe` via `Get-AuthenticodeSignature`.
