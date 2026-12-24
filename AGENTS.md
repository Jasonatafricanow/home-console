<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Home Console Agent Instructions

Authority order: current source code (`proxy.ts`, `lib/`, `app/`) -> executable tests & `package.json` -> [docs/ARCHITECTURE_AND_BOUNDARIES.md](docs/ARCHITECTURE_AND_BOUNDARIES.md) & [MANAGE.md](MANAGE.md) -> `deploy/` notes.

## Core Invariants & Security Boundaries
- **Fail-closed LAN auth & proxy**: `npm run start:lan` and `proxy.ts` must refuse non-loopback binds/requests without `PI_WEB_PASSWORD` or a `>=32`-char `PI_WEB_GATEWAY_TOKEN`; preserve same-origin/host checks (`lib/request-security.ts`) and shared login/Basic throttling (`lib/auth-throttle.ts`).
- **Zero plaintext secrets to browser**: Mask `models.json` keys on read and unmask server-side on save (`lib/agent-models.ts`), never return raw vault values from `/api/manage/vault`, preserve the LAN Bearer vs `X-Console-Owner` SHA-256 split (`lib/agent-gateway.ts`), and keep SSRF private/metadata blocks (`lib/url-security.ts`).
- **RO SQLite & coordinated purge**: Open upstream SQLite DBs (`StateBar`, `Nutrition`, `WorkBench`, `MR-Mem`) read-only via `lib/sqlite-readonly.ts` (with `immutable=1` fallback for `:ro` WAL mounts); never own upstream migrations. Session deletion must preview first and coordinate `MR-Mem` `POST /forget` + shadow-git checkpoint purge (`lib/memory-forget.ts`, `lib/checkpoint-purge.ts`).
- **Atomic Mihomo config & backups**: Validate YAML, preserve required `tun.exclude-interface` entries and secret placeholders, and write timestamped rollback backups before applying (`lib/mihomo-config.ts`, `lib/atomic-file.ts`).

## Verification & Untrusted Boundaries
- **Required checks (Node >= 22.19)**: `npm run typecheck`, `npm test` (`149` unit & security contract tests), and `npm run build` (plus `npm run lint`, and `node --test deploy/billing/*.test.mjs` when touching billing sync).
- **Next.js 16 & leak guard**: Keep the `nextjs-agent-rules` block above untouched; use `proxy.ts` (not legacy `middleware.ts`); never commit real API keys, private PEM blocks, or `tail*.ts.net` hostnames (enforced by `.github/workflows/ci.yml`).
- **Untrusted boundaries**: Parse and validate once at `proxy.ts`, `app/api/**`, file-serving roots (`lib/artifacts.ts`, realpath + no dot folders, SVG/HTML as download), and upstream gateway/YAML boundaries; avoid bare silent `catch` swallows in core logic.

## Testing Law & Anti-Entropy Ratchets
- Test auth, throttling, CSRF/origin, SSRF, YAML masking, vault non-plaintext, and RO SQLite contracts directly with `node:test` instead of mocking internal helpers; never weaken security assertions.
- Note `deploy/agent-gateway/lan.test.mjs` imports upstream gateway `redact.mjs` and is outside standalone CI.
- Review Net LOC on bugfixes and refactors (prefer shrinking or neutral diffs); avoid speculative abstraction layers.
