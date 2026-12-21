# Self-Hosting Pharos

Pharos runs as a single Node.js `22.13+`, `24.x`, or `26+` process serving the web UI, REST API, live SSE stream (`/api/events`), sandboxed visual reports (`/reports/:docId`), and the 7-tool Streamable HTTP MCP endpoint (`/mcp`) from one SQLite WAL database (`pharos.db`) and attachment folder (`files/`).

## 1. Environment Variables

| Variable                        | Default        | Purpose                                                                                                                                                                                                                                                                      |
| :------------------------------ | :------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PHAROS_HOST`                   | `127.0.0.1`    | Bind address (`0.0.0.0` inside containers)                                                                                                                                                                                                                                   |
| `PHAROS_PORT`                   | `4310`         | Listening HTTP port                                                                                                                                                                                                                                                          |
| `PHAROS_HOME`                   | `~/.pharos-v2` | Data directory storing `pharos.db`, `files/`, and `backups/` (`/data` in Docker)                                                                                                                                                                                             |
| `PHAROS_SEED`                   | `1`            | Set to `0` to prevent seeding starter demo projects into an empty database                                                                                                                                                                                                   |
| `PHAROS_AUTH_TOKEN`             | _(unset)_      | Shared secret enabling constant-time authentication. Strongly recommended outside `127.0.0.1`.                                                                                                                                                                               |
| `PHAROS_MCP_AUTH_TOKEN`         | _(unset)_      | Optional distinct Bearer secret exclusively for `/mcp`. Rejected with HTTP `403` on owner UI and REST routes (and `/api/health` remains redacted). Required alongside `PHAROS_AUTH_TOKEN` when built-in token auth is used in `PHAROS_CLOUD_MODE=1`.                         |
| `PHAROS_AUTH_SCOPE`             | `all`          | `all`: protects `/mcp` (`Bearer`) plus UI, `/api/*`, and `/reports/*` (`Bearer` or browser HTTP Basic with password = token). `mcp`: protects `/mcp` (`Bearer`) only, for deployments behind an SSO reverse proxy (Authentik, Authelia, Cloudflare Access, Tailscale Serve). |
| `PHAROS_CLOUD_MODE`             | `0`            | Set to `1` for hosted/cloud deployments: disables deployment probes (`403`), `/api/local-agents*`, `/api/backup` (`403`), `sourcePath` imports, container paths on `/api/health`, raw 500 error details, and non-open MCP `ask_decision` writes.                              |
| `PHAROS_PROBE_PUBLIC_ONLY`      | `0`            | Set to `1` to restrict deployment health probes strictly to globally routable public IPs and public DNS names (blocks RFC 1918, CGNAT/Tailscale/Mesh `100.64/10`, ULA `fc00::/7`, NAT64 `64:ff9b::/96` & `64:ff9b:1::/48`, and internal hostnames). Automatically on in cloud mode. |
| `PHAROS_MAX_UPLOAD_BYTES`       | `104857600`    | Optional upload byte cap (`1024`–`104857600`, default 100 MiB) enforced across `PUT /api/files/:id/content`, `POST /api/files`, and MCP `attach_file`.                                                                                                                         |
| `PHAROS_DISABLE_REPORT_FIELDS`  | `0`            | Set to `1` to disable `PUT /api/documents/:id/fields` and MCP `publish_document` `fieldValues` writes (`403`).                                                                                                                                                                |
| `PHAROS_ENV_LABEL`              | _(unset)_      | Optional environment tag (e.g. `STAGING`, `DEV`) exposed on `/api/health` and prefixed onto the browser `<title>` as `[STAGING] ...`                                                                                                                                         |
| `PHAROS_COMMIT_SHA`             | _(unset)_      | Optional build commit SHA exposed on `/api/health`                                                                                                                                                                                                                           |
| `PHAROS_REPORT_FRAME_ANCESTORS` | _(unset)_      | Optional space- or comma-separated `http(s)://host[:port]` origins added to `/reports/:docId` CSP `frame-ancestors`                                                                                                                                                          |
| `PHAROS_INITIAL_REVIEW_MODE`    | _(unset)_      | Optional `solo` or `strict`. Written once as the workspace review policy when the database has no stored policy yet (fresh install); never overwrites a policy the owner saved, so later restarts with a different value change nothing. Any other non-empty value stops startup with an error. |
| `PHAROS_PROVENANCE_KEY_ID`      | _(unset)_      | Pharos Cloud only. Key id (`[A-Za-z0-9_-]{1,128}`) of the per-workspace Edge signing key. Set together with `PHAROS_PROVENANCE_SECRET`; setting only one, or a malformed value, stops startup. |
| `PHAROS_PROVENANCE_SECRET`      | _(unset)_      | Pharos Cloud only. Standard padded base64 of exactly 32 random bytes. When both provenance variables are set, every `POST /mcp` must carry a valid Edge signature (`X-Pharos-*` headers, HMAC-SHA256 over the exact body, ±60 s clock window, single-use nonce, body ≤ 256 KiB); failures return HTTP `401` (`413` for large bodies) with a JSON-RPC error whose `data.code` starts with `PROVENANCE_`. Each signed grant may then act only under its own agent name, and cannot confirm review of a task it claimed or last changed. Leave both unset for local and self-hosted use. |

> **Security & `/api/health` notes:**
> - **Use TLS beyond `127.0.0.1`:** HTTP Basic and Bearer tokens sent over plain HTTP are readable on the wire; terminate TLS at a reverse proxy or route over an encrypted VPN/mesh network whenever Pharos is reachable off-host.
> - **Health endpoint (`/api/health`):** Always returns HTTP `200` for container `HEALTHCHECK` and uptime monitors. When `PHAROS_AUTH_TOKEN` is active with `PHAROS_AUTH_SCOPE=all`, unauthenticated callers receive only non-sensitive liveness and version/environment metadata (`ok`, `version`, `commitSha`, `envLabel`, `authRequired`, `authScope`, `mcpEndpoint`, `toolCount`), while authenticated callers receive full workspace storage metrics. Under `PHAROS_AUTH_SCOPE=mcp`, `/api/health` returns the full response including storage paths, so your SSO reverse proxy should keep `/api/health` protected (or restrict it to internal monitors).

## 2. Running with Docker or Rootless Podman

Build and start Pharos with a persistent volume and auth token:

```bash
export PHAROS_AUTH_TOKEN="$(openssl rand -hex 32)"
export PHAROS_BIND_IP="127.0.0.1" # or your LAN / VPN IP
docker compose up -d --build
```

The container image runs as the unprivileged `node` user (`UID 1000`), stores data under `/data`, and includes a built-in `HEALTHCHECK` against `/api/health`. If you replace the named volume with a host bind mount (for example `/srv/pharos/data:/data`), make sure the host directory is writable by UID/GID `1000` (e.g. `chown -R 1000:1000 /srv/pharos/data`, or use rootless Podman's `:U` mount option). For immutable deployments and quick rollbacks, tag images by git commit SHA:

```bash
SHA="$(git rev-parse --short HEAD)"
docker build --build-arg PHAROS_COMMIT_SHA="$SHA" -t "pharos:$SHA" .
```

## 3. Running Side-by-Side Live and Staging Instances

Each Pharos process uses roughly 40–60 MB of RAM, making it practical to run an isolated **Staging** container beside your **Live** container on the same host:

- Use separate ports (for example `:4310` for Live and `:4311` for Staging), separate host data volumes, and **distinct `PHAROS_AUTH_TOKEN` values**.
- Set `PHAROS_ENV_LABEL=STAGING` on the staging container so `/api/health` and browser tabs clearly display `[STAGING]`.
- To preview unstable builds against realistic data safely, create a WAL-consistent snapshot from Live and copy it one-way into Staging — never share a single SQLite file between two containers.

## 4. Safe Migration & Scheduled Backups

Pharos uses SQLite WAL mode (`pharos.db` + `pharos.db-wal`). **Never copy `pharos.db` alone while the server is running.** Always snapshot via `VACUUM INTO`:

```bash
# On the source host (or inside the running container):
node scripts/db-manage.mjs backup
```

Copy the newest `.db` file from `<PHAROS_HOME>/backups/` to `<TARGET_PHAROS_HOME>/pharos.db` alongside `<PHAROS_HOME>/files/`, then start the target instance with `PHAROS_SEED=0`.

Because an always-on server rarely restarts (startup backups only run at boot), schedule a daily backup timer (cron or `systemd` timer) on the host:

```bash
# Example daily backup inside a running Docker Compose container
docker compose exec -T pharos node scripts/db-manage.mjs backup
```

## 5. Reverse Proxy & SSO Notes

- **Server-Sent Events (`/api/events`):** Pharos already sets `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform`, and 25-second keepalives. Ensure your reverse proxy does not buffer `text/event-stream` responses.
- **SSO forward auth + MCP clients:** Protect browser routes (`/`, `/api/*`, `/reports/*`) with your SSO proxy's forward-auth middleware, bypass the HTML login redirect for `/mcp`, and set `PHAROS_AUTH_SCOPE=mcp` with a strong `PHAROS_AUTH_TOKEN` so CLI/IDE MCP clients authenticate cleanly with `Authorization: Bearer <token>`.

## 6. Connecting Remote AI Agents over Streamable HTTP

Configure MCP clients with your server's `/mcp` URL and Bearer token:

```json
{
  "mcpServers": {
    "pharos": {
      "type": "http",
      "url": "https://pharos.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_PHAROS_MCP_AUTH_TOKEN"
      }
    }
  }
}
```
*(When running with a single shared secret instead of a separate `PHAROS_MCP_AUTH_TOKEN`, pass `PHAROS_AUTH_TOKEN` here.)*

**Important for remote `attach_file` calls:** Client-local file paths passed via `sourcePath` do not exist on a remote server or inside a container. Remote agents should pass `contentBase64` or `contentText` to upload a stored copy, and record the real external path or URL using `location` + `locationType` (`local`, `cloud`, `remote`, or `web`).

## 7. Solo Web-AI Workspaces (Claude.ai / ChatGPT / Gemini)

A browser assistant (Claude.ai, ChatGPT, Gemini) can only connect to a Pharos `/mcp` endpoint served over public HTTPS with the sign-in that assistant's connector requires; it cannot reach `localhost`. Once one assistant is connected and it is the only agent in the workspace, switch the review policy to **Solo · Owner allowed** so its tasks can list the owner as their only reviewer, with no second agent needed:

1. **Enable Solo (only the owner can).** Sign in to Pharos in your browser, open **Settings → Review policy**, and choose **Solo · Owner allowed**. The page sends `PUT /api/settings/review-mode` with `{"reviewMode":"solo"}`. The server accepts it only from the owner (browser session or `PHAROS_AUTH_TOKEN`) with the `X-Pharos-UI: 1` header; a `PHAROS_MCP_AUTH_TOKEN` gets HTTP `403`, and no MCP tool can change it. `GET /api/settings/review-mode` returns `{ reviewMode, writable, updatedAt }`.
2. **First report and task with one assistant.** The assistant calls `list_projects`, reads `workspaceReviewMode: "solo"`, creates a project, a stage, and an action task with `reviewers: ["owner"]`, publishes its first visual report, and claims the task.
3. **Confirm in Pharos.** Open the task and click **Confirm review**. Before that, an attempt to mark it done fails with `409 REVIEW_GATE_BLOCKED`, and an agent cannot confirm as `owner`.
4. **Done.** The assistant sets `status: "done"` with `outcomes`.

Notes:

- The default is **Strict · Peer required**: every new action task needs at least one independent agent or peer reviewer; `"owner"` can be listed as well but is never enough alone. **Solo · Owner allowed** also accepts `reviewers: ["owner"]`, and peer reviewers can still be listed. In both modes `reviewPolicy` (`"any"` or `"all"`) decides how many listed reviewers must confirm. A missing, unknown, or damaged stored value always reads as Strict.
- The mode is stored in `pharos.db`, so it survives restarts and travels with `pharos backup` / `pharos restore`. A new hosted workspace can start in Solo by setting `PHAROS_INITIAL_REVIEW_MODE=solo`; this applies only while no mode is stored.
- Connecting more agents never changes the mode. After switching back to Strict, existing owner-only tasks stay readable and can still be finished; new action tasks, and any update that sends `reviewers`, need a peer reviewer again.
