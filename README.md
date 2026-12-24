# Home Console

[![CI](https://github.com/Jasonatafricanow/home-console/actions/workflows/ci.yml/badge.svg)](https://github.com/Jasonatafricanow/home-console/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933)](https://nodejs.org/)

English | [简体中文](README.zh-CN.md) · [llms.txt](llms.txt) · Mobile companion: **[HomeHub-Android](https://github.com/Jasonatafricanow/HomeHub-Android)**

**A fail-closed LAN control plane and live multi-agent chat console for self-hosted AI gateways — zero gateway tokens or host secrets ever reach the browser.**

Running local AI agents on a home server or NAS quickly turns into token sprawl, split chat queues between Web and Telegram, risky YAML/model edits over SSH, and ghost artifacts left behind after deletions. `home-console` splits the UI cleanly out of the agent runtime: the browser never executes agents or sees plaintext credentials, while you operate multi-agent chat, masked model configs, an encrypted vault, read-only SQLite telemetry, and proxy routing from one warm-paper / warm-ink interface.

<p align="center">
  <img src="docs/images/home-console-demo.gif" alt="Home Console live interactive demo: Warm Paper multi-agent chat, Ctrl+K command palette, Overview, Models, Encrypted Vault, and Warm Ink dark mode Kernel Mounts" width="880">
</p>

<p align="center">
  <img src="docs/images/home-console-boundary.svg" alt="Ad-hoc local agent UIs vs Home Console fail-closed LAN authority boundary" width="880">
</p>

## Why Home Console

| Fail-Closed Security Boundary | Shared Live Queue (`/chat`) | Unified 9-Module Ops (`/manage`) |
| :---: | :---: | :---: |
| **Refuses `0.0.0.0` bind** without password or `>=32`-char gateway token · **LAN vs `X-Console-Owner` SHA-256 split** · SSRF guard | **Same live session queue as Telegram** · SSE replay + dedup · voice/image/file uploads · interactive approval & takeover cards | **Hot-reload masked `models.json`** · server-side encrypted vault · RO SQLite StateBar/MR-Mem audit · validated Mihomo YAML backups · **149 tests** |

## What You Can Operate

### 1. Live Multi-Agent Chat (`/chat`)
- **Single Live Queue**: Converse with configured agents (`CONSOLE_AGENTS`) in the exact same live queue as Telegram — SSE reconnect replay prevents dropped replies, and slash commands (`/compact`, `/new`, `/model`, `/status`, `/stop`, `/clear`) work seamlessly.
- **Interactive Governance Cards**: Approve errands, sensitive card/payment prompts, secret requests, browser takeover (noVNC), and WorkBench confirmations inline without leaving chat.
- **Cross-Agent Search & Side-Panel Direct Input**: Full-text search across active and archived agent transcripts, plus direct-input into an agent's browser page without leaking vault values to the model.

### 2. Unified Management Plane (`/manage`)
- **Overview (`?tab=overview`)**: Live agent telemetry, multi-tenant errand runners (with noVNC links), active job stop controls, and vault lock status.
- **Models (`?tab=models`) & Keys/Usage (`?tab=usage`)**: Edit custom providers in `models.json` with keys masked, SSRF-guarded model discovery, live completion tests, zero-restart hot reload, per-agent cost/TTFT telemetry, and optional zero-dependency GCP Budget Pub/Sub sync (`deploy/billing/`).
- **Vault (`?tab=vault`)**: Encrypted cards, logins, and API keys stay strictly inside the gateway (plaintext is never returned to the browser).
- **Diagnostics & Audit (`?tab=diagnostics`, `?tab=audit`)**: Grouped tool failures, StateBar live view, and append-only sleep/state corrections.
- **Network (`?tab=network`)**: Mihomo proxy groups, active connections, routing rules, Docker topology, fuse switch, node import, and validated `config.yaml` edits with automatic rollback backups.
- **Artifacts, Sessions & Mounts (`?tab=artifacts`, `?tab=sessions`, `?tab=mounts`, `?tab=atlas`)**: Artifact gallery with keep-marks, session deletion preview synced with MR-Mem `POST /forget` and shadow-git checkpoint purging, live mounted tools/skills/MCP manifest, and embedded Knowledge Atlas view.

## Quick Start

### Local Development (Node.js `>= 22.19.0`)

```bash
npm ci
npm run dev
# Opens on http://127.0.0.1:30151
```

### Production Build & LAN Bind

```bash
npm ci
npm run build

# Loopback only (behind a reverse proxy or HomeHub Gateway on 127.0.0.1:30141):
npm start

# Direct LAN bind (fail-closed: requires PI_WEB_PASSWORD or >=32-char PI_WEB_GATEWAY_TOKEN):
PI_WEB_PASSWORD="change-me-strong-password" npm run start:lan
```

### Docker

```bash
docker build -t home-console .
docker run -d --name home-console \
  -p 30141:30141 \
  -e PI_WEB_PASSWORD="change-me-strong-password" \
  -e PRIMARY_AGENT_LAN_URL="http://192.0.2.10:8892" \
  -e PRIMARY_AGENT_LAN_TOKEN="<lan-token>" \
  -e PRIMARY_AGENT_OWNER_TOKEN="<owner-token>" \
  -v /data/agent/sessions:/data/agent/sessions:ro \
  home-console
```

## Engineering Docs & Verification

- **[Architecture, Security Model & Honest Boundaries](docs/ARCHITECTURE_AND_BOUNDARIES.md)** — trust boundaries, fail-closed auth invariants, SSRF/vault/purge contracts, test coverage, and explicit open limits.
- **[Environment Configuration Reference](docs/CONFIGURATION.md)** — full server-side env variable catalog (`CONSOLE_AGENTS`, auth, MR-Mem, StateBar, Mihomo, WorkBench).
- **[Module Rules & Architecture (`MANAGE.md`)](MANAGE.md)** — per-tab read/write authority boundaries.
- **[Gateway Channel Integration (`deploy/agent-gateway/README.md`)](deploy/agent-gateway/README.md)** — LAN channel and owner-token SHA-256 contract.

```bash
npm run typecheck
npm test        # 149 unit & security contract tests
npm run build
```

## License

[MIT](LICENSE)
