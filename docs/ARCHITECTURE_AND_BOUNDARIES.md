# Architecture, Security Model & Honest Engineering Boundaries

This document captures the technical invariants, threat boundaries, verification surface, and known open limits of **`home-console`**. For product overview and quick start, see [`README.md`](../README.md); for environment variables, see [`docs/CONFIGURATION.md`](CONFIGURATION.md).

---

## 1. Authority & Trust Boundary

`home-console` exists so a browser or mobile WebView can operate self-hosted AI agents **without** gaining direct filesystem execution or seeing raw upstream credentials.

```text
Browser / HomeHub WebView
   │  (Session cookie or trusted gateway header only)
   ▼
home-console (Next.js 16 server-side route handlers)
   ├─► Agent Gateway LAN Channel   [Bearer LAN token + X-Console-Owner SHA-256 split]
   ├─► Local Session JSONL / SQLite [Read-only mounts; explicit delete preview for purge]
   ├─► Model Gateway / Mihomo Admin [Server-side proxy; keys masked on read, unmasked on write]
   └─► MR-Mem / Shadow-Git          [Coordinated /forget + checkpoint purge on delete]
```

### Core Structural Invariants

1. **Fail-Closed Non-Loopback Exposure**: `npm run start:lan` refuses to bind `0.0.0.0` unless either `PI_WEB_PASSWORD` is non-empty or `PI_WEB_GATEWAY_TOKEN` is at least 32 characters (`package.json`, `lib/web-auth.ts`).
2. **LAN Token vs. Owner Token Separation**: Routine reads and chat turns use the agent's LAN Bearer token; mutating operations (vault actions, model reload, direct input) attach `X-Console-Owner`, while the upstream gateway stores only its SHA-256 digest so the agent process itself cannot mint owner authority (`lib/agent-gateway.ts`).
3. **Browser Never Sees Plaintext Secrets**:
   - `models.json` edits mask provider API keys on read and unmask them server-side only when saving unchanged placeholders (`lib/agent-models.ts`).
   - Encrypted vault entries (`/api/manage/vault`) never return raw card/password values to the browser (`app/manage/vault-panel.test.mjs`).
   - Direct browser input (`/api/manage/browser/direct`) injects sensitive fields straight from the gateway into the target page without routing through the LLM context.
4. **Origin, CSRF & SSRF Guards**:
   - Non-loopback API requests enforce same-origin checks (`lib/request-security.ts`) and reject cross-site opaque/iframe origins.
   - Upstream model discovery rejects loopback, RFC 1918 private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/metadata (`169.254.169.254`), and CGNAT/Tailscale (`100.64.0.0/10`) targets (`lib/url-security.ts`).
   - Login throttling applies per-failure lockout (`lib/auth-throttle.ts`).
5. **Atomic Config & Coordinated Deletion**:
   - Mihomo `config.yaml` edits validate YAML structure, preserve required `tun.exclude-interface` entries, keep secret placeholders intact, and create timestamped backups before apply (`lib/mihomo-config.ts`).
   - Session deletion renders a preview first and coordinates `MR-Mem` `POST /forget` plus shadow-git checkpoint purging so deleted transcripts do not silently resurface via vector recall (`lib/memory-forget.ts`, `lib/checkpoint-purge.ts`).

---

## 2. Verification Matrix

Automated verification runs in GitHub Actions (`.github/workflows/ci.yml`) on Node.js 22:

| Suite | Command | Coverage |
| :--- | :--- | :--- |
| TypeScript strict check | `npm run typecheck` | Full App Router + `lib/` type contract (`tsc --noEmit`) |
| Unit & Security Contract Tests | `npm test` | **149 tests** across `lib/*.test.mjs` and `app/**/*.test.mjs` (auth, throttling, CSRF/origin, SSRF, YAML masking, vault non-plaintext, SSE card merge, StateBar/SQLite RO views, delete preview) |
| Optional Billing Sync Tests | `node --test deploy/billing/*.test.mjs` | **3 standalone tests** covering `gcp_budget_pubsub_sync.mjs` (`deploy/agent-gateway/lan.test.mjs` is a host-gateway patch suite that imports upstream `redact.mjs` from the agent gateway runtime and is not run inside the standalone `home-console` tree) |
| Production Bundle | `npm run build` | Next.js 16 Turbopack full route compilation and prerender check |
| Secret / Tailnet Leak Guard | CI `grep` gate | Blocks accidental API keys, private PEM blocks, or real `tail*.ts.net` hostnames |

---

## 3. Honest Open Boundaries

To keep engineering claims strictly bounded:

- **Single-Host / Household Scale**: Auth throttling and session state are process-local; horizontal multi-replica deployment behind load balancers with shared Redis session stores is not implemented or benchmarked.
- **Gateway Protocol Coupling**: Live `/chat` SSE replay, vault operations, and errand runners depend on an upstream agent runtime implementing the `deploy/agent-gateway/lan.mjs` contract. Without a live gateway, `home-console` degrades gracefully to read-only session transcript browsing.
- **No End-to-End Browser CI**: Unit tests verify SSR rendering, route handlers, and security invariants directly, while multi-browser Playwright E2E regression in CI is intentionally deferred to keep CI fast and deterministic.
- **Read-Only Telemetry Projections**: StateBar, Nutrition, WorkBench, and MR-Mem SQLite views are opened read-only (except explicit audited StateBar corrections / MR-Mem `/forget` API calls); `home-console` never owns schema migrations for upstream databases.
- **Chinese-First UI (`zh-CN`)**: The `/chat` and `/manage` frontend UI currently ships with Chinese-first labels and status messages; full multi-language i18n is not yet implemented.
