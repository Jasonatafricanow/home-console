# Home Console (`home-console`)

A management and chat console for Pi agents that run through their own gateways (e.g. primary agent, assistant agents, work bots). Built by splitting the LAN console out of `pi-web` so the browser never runs agents or edits local agent config directly:

- **Chat (`/chat`)**: talk to configured live agents from the LAN in the same live session and queue as Telegram, read session transcripts (tool calls, results, inline images from `PI_WEB_MEDIA_ROOTS`, and gateway notices), and search/browse all agents' sessions.
- **Manage (`/manage`)**:
  - **Overview & Runners** (`?tab=overview`): live telemetry for configured agents, multi-tenant errand runners with noVNC viewer links, active job stop controls, and vault lock state.
  - **Models** (`?tab=models`): edit providers and models in the agent's `models.json` (keys masked), discover provider models, inspect Gemini keys/credit ledger and API key pool, test models through the gateway, and reload without a restart.
  - **Keys & Usage** (`?tab=usage`): gateway/key usage, cost, TTFT latency, and quota.
  - **Diagnostics & Audit** (`?tab=diagnostics` / `?tab=audit`): transcript tool errors and StateBar workspace change/sleep audit with correction actions (`supersede` / `restore`) and sleep-sync queue visibility.
  - **Network** (`?tab=network`): mihomo proxies/groups/connections/rules, Docker topology, circuit-breaker switch, node imports, and prepared/validated `config.yaml` edits & backups (`lib/mihomo-config.ts`).
  - **Vault** (`?tab=vault`): encrypted card/login/API-key vault and gateway direct-input helper, plus passphrase change (`passphrase`) and entry rename/owner edits (`rename`).
  - **Artifacts & Sessions** (`?tab=artifacts` / `?tab=sessions`): gallery of generated/inbox artifacts with keep marks and cleanup proposals (`lib/artifacts.ts`), session deletion preview with MR-Mem `POST /forget` (`lib/memory-forget.ts`) and shadow-git checkpoint purging (`lib/checkpoint-purge.ts`).
  - **Runtime & Mounts** (`?tab=mounts`): live mounted tools/skills/MCP/extensions from gateway manifest, skill catalog & `SKILL.md` edits, and read-only SQLite/service cards (StateBar, Nutrition, MR-Mem, WorkBench).
  - **Memory Atlas** (`?tab=atlas`): embedded Knowledge Atlas view (`PI_WEB_ATLAS_URL`).

## Configuration

| Variable | Meaning |
|---|---|
| `CONSOLE_AGENTS` | JSON array of `{ id, name, sessionsDir, lanUrl?, lanTokenFile?, lanTokenEnv?, ownerTokenFile?, ownerTokenEnv?, memoryScopes? }`; when unset, builds one default agent from `PI_CODING_AGENT_DIR`, `PI_WEB_AGENT_NAME`, `PRIMARY_AGENT_LAN_URL`/`TOKEN`, `PRIMARY_AGENT_OWNER_TOKEN`, `PI_WEB_MRMEM_SCOPES` |
| `PI_CODING_AGENT_DIR` | default agent dir whose `sessions/` are managed when `CONSOLE_AGENTS` is unset |
| `PI_WEB_AGENT_NAME` | display name for the default agent (default `Primary Agent`) |
| `PI_WEB_BASE_PATH` | URL prefix behind a reverse proxy / app gateway, e.g. `/app/piweb` (build time) |
| `PI_WEB_PASSWORD` / `PI_WEB_AUTH_USERNAME` | web console login credentials (username defaults to `pi`); required with `npm run start:lan` unless `PI_WEB_GATEWAY_TOKEN` is set |
| `PI_WEB_GATEWAY_TOKEN` / `PI_WEB_GATEWAY_HEADER` | shared header secret (`>= 32` chars) accepted from a trusted reverse proxy (`x-pi-web-gateway` by default) |
| `PI_WEB_ALLOWED_HOSTS` / `PI_WEB_HOSTNAME` | allowed external hostnames beyond loopback and LAN private IPs |
| `PI_WEB_SESSION_COOKIE` / `PI_WEB_SESSION_MAX_AGE` | session cookie name and lifetime |
| `PI_WEB_MRMEM_URL` / `PI_WEB_MRMEM_TOKEN` / `PI_WEB_MRMEM_ADMIN_TOKEN` / `PI_WEB_MRMEM_USER_ID` / `PI_WEB_MRMEM_SCOPES` / `PI_WEB_MRMEM_DB` | MR-Mem TrueSpan v4.1 service (`POST /v1/memory/session_search` preview & `POST /v1/memory/purge` cascade delete on session removal) and read-only TrueSpan SQLite memory browser |
| `PI_WEB_ARTIFACT_ROOTS` / `PI_WEB_ARTIFACT_INDEX` / `PI_WEB_ARTIFACT_STALE_DAYS` | artifact folders, keep-mark index (`~/.pi-web/artifacts.json`), and stale threshold (default 14 days) |
| `PI_WEB_MEDIA_ROOTS` | folders whose images a session names are shown inline in `/chat` (default: `PI_WEB_ARTIFACT_ROOTS`) |
| `PI_WEB_CHECKPOINT_GIT_DIR` / `PI_WEB_CHECKPOINT_WORKTREE` | shadow-git checkpoint repository and worktree purged when files are deleted (`lib/checkpoint-purge.ts`) |
| `PI_WEB_MOUNTS_FILE` | gateway mounts manifest (default `<agent dir>/agent-mounts.json`) |
| `PI_WEB_SKILL_CATALOG` | agent workflow catalog (`skill-catalog.json`) for Runtime & Mounts › Skills |
| `PI_WEB_STATEBAR_DB` / `PI_WEB_STATEBAR_SUBJECT` / `PI_WEB_STATEBAR_URL` / `PI_WEB_STATEBAR_TOKEN` | StateBar SQLite (`subject_id` isolated, opened read-only with `immutable=1` fallback when `-shm` cannot be created) and REST API |
| `PI_WEB_NUTRITION_DB` / `PI_WEB_NUTRITION_URL` | nutrition tracker read-only SQLite and dashboard URL |
| `PI_WEB_WORKBENCH_DB` / `PI_WEB_REQUIREMENTS_PROJECT` / `PI_WEB_WORKBENCH_URL` / `PI_WEB_WORKBENCH_STATUS_TOKEN` / `PI_WEB_WORKBENCH_DASHBOARD_URL` | Agent-WorkBench SQLite (for requirements note; counts all open items while listing up to 200; under `:ro` WAL mounts falls back to `immutable=1` until checkpointed), read-only status, and dashboard link |
| `PRIMARY_AGENT_LAN_URL` / `PRIMARY_AGENT_LAN_TOKEN` / `PRIMARY_AGENT_OWNER_TOKEN` | Primary agent gateway LAN channel (`deploy/agent-gateway/lan.mjs`) for `/chat`, models, Gemini, keys, vault, skills, and direct input (owner token sent via `X-Console-Owner`) |
| `PRIMARY_AGENT_MODELS_FILE` / `PRIMARY_AGENT_MODELS_BACKUPS` | Primary agent `models.json` and backup dir (default `~/.pi-web/models-backups`, last 30) |
| `PI_WEB_MODEL_GATEWAY_URL` / `PI_WEB_MODEL_GATEWAY_ADMIN_TOKEN` / `PI_WEB_PAID_PROVIDERS` | model gateway admin proxy (`/api/manage/gateway`) and paid providers list for cost calculation |
| `PI_WEB_MIHOMO_URL` / `PI_WEB_MIHOMO_SECRET` / `PI_WEB_MIHOMO_DASHBOARD_URL` / `PI_WEB_MIHOMO_TEST_URL` | mihomo controller (server side only), dashboard URL, and latency test URL |
| `PI_WEB_MIHOMO_CONFIG_FILE` / `PI_WEB_MIHOMO_BACKUPS` / `PI_WEB_MIHOMO_REQUIRED_EXCLUDE` | mihomo `config.yaml`, backup dir (last 30), and required `tun.exclude-interface` entries |
| `PI_WEB_MIHOMO_FUSE_GROUP` / `PI_WEB_MIHOMO_FUSE_STATE` | group switched by circuit-breaker and persisted state file (`~/.pi-web/mihomo-fuse.json`) |
| `PI_WEB_DOCKER_URL` / `PI_WEB_LAN_PANEL_URL` | read-only Docker socket proxy for network topology and LAN panel link |
| `PI_WEB_ATLAS_URL` | Knowledge Atlas iframe URL rendered in Manage › Memory Atlas (`/manage?tab=atlas`) |

## Rules

- Keeping a file is a mark in the index; the file never moves, so paths cited by sessions and memories stay valid.
- A file's session is derived: a transcript mentioning `<folder name>/<path below it>` is linked to it.
- Nothing is deleted automatically; the cleanup list only proposes.
- Files are served only from inside the configured roots (real paths, no dot folders); SVG/HTML download instead of rendering.

Tests: `npm test` (`node --experimental-strip-types --test "lib/**/*.test.mjs" "app/**/*.test.mjs"`).
