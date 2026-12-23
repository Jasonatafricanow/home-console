# Agent gateway: mounts manifest

`mounts-manifest.patch` makes the agent gateway (`service/gateway-1.5.mjs`, `service/service-tools.mjs`) write
`<agent dir>/manage-export/agent-mounts.json` each time it builds a chat session: every tool with its source
(builtin / gateway / extension) and whether it is active, the extensions loaded and those that failed, the skills
shown to the model and those the loadout filtered out, the MCP services with their allowed tools (names only,
never URLs or tokens), the conditional tools (image, browser, voice), every provider with its models
(credentials as yes/no only), the current, default and background-task model and thinking level, the base
system prompt, and each tool's description and argument schema. It is rewritten after a model or thinking switch, and at the start of every chat run with the prompt the model
really got (the base prompt plus what extensions add in before_agent_start: persona files, memory instructions,
state snapshot), where each agent-dir .md file sits in it, and the context files Pi loaded (AGENTS.md etc.).
Incognito runs are not recorded. A failure to write it is logged and
never stops the session.

The manage console reads it through `PI_WEB_MOUNTS_FILE`; mount only the `manage-export` folder, read-only.

Apply on the host from `/data/agent`: back up both files, `patch -p1 < mounts-manifest.patch`,
`node --check` both, restart the `agent-runtime` container.

# Agent gateway: LAN channel and models.json reload

`lan.mjs` (copy to `service/`) is a small HTTP server inside the gateway for the console's `/chat`, 管理 › 模型
and nothing else. It shares the gateway's live session and its single reply queue with Telegram, so a turn
from the browser and one from Telegram never overlap and both land in the same transcript; every event the
session emits (Telegram turns included) is numbered and buffered (800), so a reconnecting browser gets what it
missed, or a `reset` when the gap is gone. Sends carry a client id: a retry after a lost answer is not sent twice.
It answers only private-range addresses with `Authorization: Bearer $AGENT_LAN_TOKEN` (no token: it stays off).

`lan-and-models-reload.py <gateway-1.5.mjs>` patches the gateway: imports `lan.mjs` and starts it after the
bot is wired (`AGENT_LAN_PORT`, default 8892; `AGENT_LAN_HOST`, default 0.0.0.0), and makes `models.json`
reloadable without a restart (`runtime.refresh`, then the configured providers' catalog entries are rebuilt;
subscription and Gemini entries stay). The file is watched (2 s poll, 1.5 s settle); an unreadable file keeps
the previous catalog. It also adds `/models/test` (one short completion through the runtime, with the
gateway's own keys and proxy split) and `/models/discover` (the provider's `/models` list).

Apply on the host: back up `gateway-1.5.mjs`, run the script on it, `node --check`, add `AGENT_LAN_TOKEN=` to
`service/connections.env`, restart `agent-runtime` when no reply is running.
