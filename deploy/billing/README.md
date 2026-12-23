# GCP Budget → Pub/Sub 余额校准

零第三方依赖（仅使用 Node.js 内置 `node:crypto` 与 `fetch`），定时拉取 Google Cloud Billing Budget 推到 Pub/Sub 的 `costAmount` 更新，按 `totalCredit - costAmount` 自动写入 `home-console` / `agent-gateway` 的现有 `GeminiKeys` 台账（`POST /gemini/keys { action: "ledger" }`）。

## 接入步骤（一次性）

1. 在 Google Cloud Console → **Pub/Sub** 创建 Topic（如 `billing-budget`）与 **Pull Subscription**（如 `billing-budget-sub`）。
2. 在 **IAM** 创建一个最小权限 Service Account，仅授予 `roles/pubsub.subscriber`，下载 JSON 密钥到 NAS（如 `/run/secrets/gcp-billing-pubsub-sa.json`）。
3. 在 **Billing → Budgets & alerts** 为每个结算账号建预算：
   - **Credits** 选 **不扣除赠金（`EXCLUDE_ALL_CREDITS`）**，这样 `costAmount` 就是累计总消耗；
   - **Manage notifications** 勾选 **Connect a Pub/Sub topic to this budget** 并选中 `billing-budget`；
   - 注意：GCP **每几小时会自动推送一次当前累计消费**，不仅在触发阈值时才推。
4. 复制 `gcp-budget-map.example.json` 为 `gcp-budget-map.json`，填入订阅名与每个预算对应的 `account`（与 `GeminiKeys` 台账里的账号名一致）和 `totalCredit`。
5. 先试跑一次（不写入、不 ack）：
   ```bash
   GATEWAY_TOKEN="<your-owner-token>" node gcp_budget_pubsub_sync.mjs --config ./gcp-budget-map.json --dry-run
   ```
6. 确认无误后加入 NAS cron（每小时拉一次）：
   ```cron
   15 * * * * GATEWAY_TOKEN="<your-owner-token>" /usr/bin/node /path/to/gcp_budget_pubsub_sync.mjs --config /path/to/gcp-budget-map.json >> /var/log/gcp-budget-sync.log 2>&1
   ```
