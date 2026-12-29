# Environment Configuration Reference

`home-console` reads all gateway credentials, read-only SQLite paths, and upstream endpoints on the server side only. None of these tokens are serialized to the browser.

## Agent Identity & Gateway Channel

| Variable | Description |
|---|---|
| `CONSOLE_AGENTS` | JSON array of `{ id, name, sessionsDir, lanUrl?, lanTokenFile?, lanTokenEnv?, ownerTokenFile?, ownerTokenEnv?, memoryScopes?, modelsFile?, mountsFile?, artifactRoots? }`. When unset, creates one default agent (`id: "primary"`, `name: "Primary Agent"`). |
| `PI_CODING_AGENT_DIR` | Default agent directory (`sessions/` underneath) when `CONSOLE_AGENTS` is unset. |
| `PI_WEB_AGENT_NAME` | Display name for the default agent (defaults to `Primary Agent`). |
| `PRIMARY_AGENT_LAN_URL` / `PRIMARY_AGENT_LAN_TOKEN` | Primary agent gateway LAN channel URL and Bearer token (`deploy/agent-gateway/lan.mjs`). |
| `PRIMARY_AGENT_OWNER_TOKEN` | Owner token sent as `X-Console-Owner` on mutating gateway calls (gateway stores SHA-256 only). |
| `PRIMARY_AGENT_MODELS_FILE` / `PRIMARY_AGENT_MODELS_BACKUPS` | Path to the primary agent's `models.json` and automatic backup folder (keeps last 30 backups). |

## Authentication, Proxy & Host Security

| Variable | Description |
|---|---|
| `PI_WEB_BASE_PATH` | Optional URL prefix behind a reverse proxy, e.g. `/app/piweb` (set at build time). |
| `PI_WEB_PASSWORD` / `PI_WEB_AUTH_USERNAME` | Console login credentials (username defaults to `pi`). Required for non-loopback binds unless `PI_WEB_GATEWAY_TOKEN` is set. |
| `PI_WEB_GATEWAY_TOKEN` / `PI_WEB_GATEWAY_HEADER` | Shared proxy header secret (`>= 32` chars, default header `x-pi-web-gateway`). |
| `PI_WEB_ALLOWED_HOSTS` / `PI_WEB_HOSTNAME` | Extra allowed external hostnames beyond loopback and LAN ranges. |
| `PI_WEB_SESSION_COOKIE` / `PI_WEB_SESSION_MAX_AGE` | Session cookie name and max age. |

## Memory, Artifacts & Checkpoints

| Variable | Description |
|---|---|
| `PI_WEB_MRMEM_URL` / `PI_WEB_MRMEM_TOKEN` / `PI_WEB_MRMEM_ADMIN_TOKEN` / `PI_WEB_MRMEM_USER_ID` / `PI_WEB_MRMEM_SCOPES` / `PI_WEB_MRMEM_DB` | MR-Mem TrueSpan v4.1 service (`POST /v1/memory/session_search` preview & `POST /v1/memory/purge` cascade delete) and read-only TrueSpan SQLite browser. |
| `PI_WEB_ARTIFACT_ROOTS` / `PI_WEB_ARTIFACT_INDEX` / `PI_WEB_ARTIFACT_STALE_DAYS` | Artifact roots, keep-mark index file, and stale threshold (default 14 days). |
| `PI_WEB_MEDIA_ROOTS` | Allowed image roots rendered inline in `/chat` (defaults to `PI_WEB_ARTIFACT_ROOTS`). |
| `PI_WEB_CHECKPOINT_GIT_DIR` / `PI_WEB_CHECKPOINT_WORKTREE` | Shadow-git checkpoint repository purged when artifacts are deleted. |
| `PI_WEB_MOUNTS_FILE` / `PI_WEB_SKILL_CATALOG` | Live gateway mounts manifest (`agent-mounts.json`) and workflow catalog (`skill-catalog.json`). |

## Read-Only Telemetry, Billing & Network Control

| Variable | Description |
|---|---|
| `PI_WEB_STATEBAR_DB` / `PI_WEB_STATEBAR_SUBJECT` / `PI_WEB_STATEBAR_URL` / `PI_WEB_STATEBAR_TOKEN` | StateBar read-only SQLite path (`subject_id` isolated, default `primary-user`) and REST API for audit/corrections. |
| `PI_WEB_NUTRITION_DB` / `PI_WEB_NUTRITION_URL` | Read-only nutrition SQLite database and dashboard URL. |
| `PI_WEB_WORKBENCH_DB` / `PI_WEB_REQUIREMENTS_PROJECT` / `PI_WEB_WORKBENCH_URL` / `PI_WEB_WORKBENCH_STATUS_TOKEN` / `PI_WEB_WORKBENCH_DASHBOARD_URL` | WorkBench read-only SQLite, status endpoint, and dashboard URL. |
| `PI_WEB_MODEL_GATEWAY_URL` / `PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN` / `PI_WEB_PAID_PROVIDERS` | Shared model gateway admin proxy and paid providers list. |
| `PI_WEB_MIHOMO_URL` / `PI_WEB_MIHOMO_SECRET` / `PI_WEB_MIHOMO_DASHBOARD_URL` / `PI_WEB_MIHOMO_TEST_URL` | Mihomo controller endpoint (server-side only), dashboard URL, and latency test URL. |
| `PI_WEB_MIHOMO_CONFIG_FILE` / `PI_WEB_MIHOMO_BACKUPS` / `PI_WEB_MIHOMO_REQUIRED_EXCLUDE` | Mihomo `config.yaml`, backup directory, and required `tun.exclude-interface` entries. |
| `PI_WEB_MIHOMO_FUSE_GROUP` / `PI_WEB_MIHOMO_FUSE_STATE` | Proxy fuse group name and persisted state path. |
| `PI_WEB_DOCKER_URL` / `PI_WEB_LAN_PANEL_URL` / `PI_WEB_ATLAS_URL` | Read-only Docker topology proxy, LAN panel link, and Knowledge Atlas iframe URL. |

For detailed per-module operational rules, see [`MANAGE.md`](../MANAGE.md) and [`deploy/agent-gateway/README.md`](../deploy/agent-gateway/README.md).
