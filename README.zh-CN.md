# Home Console（家庭中枢控制台）

[![CI](https://github.com/Jasonatafricanow/home-console/actions/workflows/ci.yml/badge.svg)](https://github.com/Jasonatafricanow/home-console/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Next.js](https://img.shields.io/badge/Next.js-16-black)](https://nextjs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.19-339933)](https://nodejs.org/)

[English](README.md) | 简体中文 · [llms.txt](llms.txt) · 移动端搭档：**[HomeHub-Android](https://github.com/Jasonatafricanow/HomeHub-Android)**

**面向自托管家庭服务器 / NAS 的 fail-closed 局域网 AI 控制面与多身份实时对话台——网关令牌、加密保险柜与宿主凭据绝不暴露给浏览器。**

在 NAS / 家庭服务器上长期运行本地 AI Agent，很快就会遇到四个真实痛点：Web 与 Telegram 会话分叉抢队、浏览器直接触碰明文 Key 与无鉴权内网端口、改模型或旁路代理 YAML 稍不留神就把网关搞挂、删会话后残留向量记忆与影子快照。`home-console` 将前端交互层与 Agent 执行层彻底隔离，在同一套暖纸/暖墨双模界面下完成实时对话、热更模型、保险柜直输、只读 SQLite 审计与代理网络治理。

<p align="center">
  <img src="docs/images/home-console-demo.gif" alt="Home Console 实机交互演示：暖纸多身份实时对话、Ctrl+K 全局命令面板、总览、模型、加密保险柜与暖墨深色内核挂载" width="880">
</p>

<p align="center">
  <img src="docs/images/home-console-boundary.svg" alt="零散本地面板与 Home Console fail-closed 控制面边界对比" width="880">
</p>

## 核心优势

| Fail-Closed 安全边界 | 共享实时对话队列（`/chat`） | 9 模块统一运维（`/manage`） |
| :---: | :---: | :---: |
| **无密码 / 32 位网关令牌拒绝监听 `0.0.0.0`** · **LAN 与 `X-Console-Owner` SHA-256 分离** · SSRF 拦截 | **与 Telegram 共用同一实时队列** · SSE 断线补帧与去重 · 语音/图片/文件上传 · 审批/接管确认卡片 | **掩码热更 `models.json`** · 服务端加密保险柜 · 只读 SQLite StateBar/MR-Mem 审计 · Mihomo YAML 备份校验 · **149 项单测** |

## 功能全景

### 1. 多身份实时对话（`/chat`）
- **单队列不打架**：通过 `CONSOLE_AGENTS` 挂载多个 Agent 身份，与 Telegram 共享同一实时会话队列，支持 SSE 断线重放、去重，以及 `/compact`、`/new`、`/model`、`/status`、`/stop`、`/clear` 斜杠命令。
- **内联治理确认卡片**：差事进度、敏感授权、密钥询问、浏览器人工接管（noVNC）与 WorkBench 确认全部在对话流中闭环处理。
- **跨身份检索与安全直输**：支持离线/归档身份历史全文检索，侧栏支持向 Agent 浏览器页面直输敏感内容而绝不经模型上下文。

### 2. 集中运维管理台（`/manage`）
- **总览与专员（`?tab=overview`）**：各 Agent 在线遥测、多租户跑腿专员（含 noVNC 入口）、运行中任务一键停止与保险柜上锁状态。
- **模型配置（`?tab=models`）与 Key/用量（`?tab=usage`）**：原地编辑 `models.json`（API Key 全程掩码）、带 SSRF 防护的模型发现、连通性测试与免重启热重载；展示消费明细、首字延迟（TTFT）并附带零依赖 GCP Budget Pub/Sub 校准脚本（`deploy/billing/`）。
- **密钥保险柜（`?tab=vault`）**：卡片、登录与 API Key 均在网关侧加密保管，绝不明文回传前端。
- **诊断与审计（`?tab=diagnostics` / `?tab=audit`）**：工具报错聚合、StateBar 实时视图及追加式睡眠/状态纠偏。
- **旁路代理与网络（`?tab=network`）**：Mihomo 代理组切换与测速、实时连接管理、规则检索、Docker 拓扑、熔断开关、节点导入与带自动备份的 `config.yaml` 校验编辑。
- **产物、会话与内核挂载（`?tab=artifacts` / `?tab=sessions` / `?tab=mounts` / `?tab=atlas`）**：产物画廊与保留标记、删会话前预览（联动 MR-Mem `POST /forget` 与影子 Git 快照清除）、实时工具/Skill/MCP 挂载清单，以及内嵌 Knowledge Atlas 视图。

## 快速开始

### 本地开发（Node.js `>= 22.19.0`）

```bash
npm ci
npm run dev
# 默认监听 http://127.0.0.1:30151
```

### 生产构建与安全启动

```bash
npm ci
npm run build

# 仅本机回环（推荐挂在反代或 HomeHub 网关后，端口 30141）：
npm start

# 直接局域网监听（fail-closed：必须提供 PI_WEB_PASSWORD 或 >=32 位 PI_WEB_GATEWAY_TOKEN）：
PI_WEB_PASSWORD="change-me-strong-password" npm run start:lan
```

### Docker 部署示例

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

## 进阶工程文档与验证

- **[系统架构、安全模型与坦诚工程边界](docs/ARCHITECTURE_AND_BOUNDARIES.md)** — 信任边界、fail-closed 鉴权、SSRF/保险柜/联动清理不变量、测试矩阵与当前公开边界。
- **[完整环境变量配置手册](docs/CONFIGURATION.md)** — 全部服务端环境变量（身份、鉴权、MR-Mem、StateBar、Mihomo、WorkBench）。
- **[模块权限与规则说明（`MANAGE.md`）](MANAGE.md)** — 各面板读写边界与运维约定。
- **[网关通道集成补丁（`deploy/agent-gateway/README.md`）](deploy/agent-gateway/README.md)** — 局域网通道与 `X-Console-Owner` SHA-256 协议。

```bash
npm run typecheck
npm test        # 149 项单测与安全边界测试
npm run build
```

## 开源协议

[MIT](LICENSE)
