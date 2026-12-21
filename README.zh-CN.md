# EZXLabs MCP Server

**让 AI Agent 直接识别 reCAPTCHA、hCaptcha、Cloudflare Turnstile 等验证码。**
[EZXLabs](https://ezxlabs.com) 官方 MCP server，把 Claude Code、Cursor、VS Code、Codex、
Claude Desktop 等 MCP 客户端接入 EZCaptchaSolver（EzCaptcha API），还可以选配 EzProxy 住宅代理。

[English](README.md) · [API 文档](https://docs.ezxlabs.com/zh/docs/captcha/api) ·
[控制台](https://dashboard.ez-captcha.com)

## Agent 能做什么

- **一次调用完成验证码识别。** `solve_task` 先检查参数，再选对接口，等待结果并报告进度。支持
  reCAPTCHA v2/v3/Enterprise、hCaptcha、Cloudflare Turnstile 和 5 秒盾、FunCaptcha（Arkose Labs）、
  DataDome、Akamai、PerimeterX、Incapsula、图像识别和 TLS 指纹转发。
- **先把参数填对，再花钱。** 任务参数的定义直接来自官方 SDK，每个请求发出前都会先检查，拼错的字段
  会给出建议。检查不收费。
- **把验证码识别写进代码。** Agent 可以查阅 API 文档，并直接使用 Python、Go、JavaScript/TypeScript、
  Rust、Java 的官方示例。
- **使用 EzProxy 住宅代理（可选）。** 查询订阅和流量、生成接入串；打码任务也可以直接用 server 从
  EzProxy 凭证现场生成的代理。代理密码不会经过模型。
- **花费可控。** 任务数上限、频率限制和并发上限默认开启；key 无效或余额用完时，付费工具自动暂停。

只有成功的任务才扣费，失败和超时的任务会退款。

## 安装

需要先安装 [uv](https://docs.astral.sh/uv/)，`uvx` 会自动下载合适的 Python 版本。在
[EzCaptcha 控制台](https://dashboard.ez-captcha.com) 获取 API key；文档类工具不需要 key 也能用。

把下面的 `YOUR_API_KEY` 换成你的 key。

### Claude Code

```bash
claude mcp add --env EZCAPSOLVER_API_KEY=YOUR_API_KEY --transport stdio ezxlabs -- uvx ezxlabs-mcp
```

想在所有项目里使用，就在 `ezxlabs` 前面加上 `--scope user`。

### Cursor

写进 `~/.cursor/mcp.json`（所有项目）或 `.cursor/mcp.json`（单个项目）：

```json
{
  "mcpServers": {
    "ezxlabs": {
      "type": "stdio",
      "command": "uvx",
      "args": ["ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

### VS Code

写进 `.vscode/mcp.json`。server 第一次启动时，VS Code 会让你输入 key，并安全保存。

```json
{
  "inputs": [
    {
      "type": "promptString",
      "id": "ezcapsolver-key",
      "description": "EzCaptcha API key",
      "password": true
    }
  ],
  "servers": {
    "ezxlabs": {
      "type": "stdio",
      "command": "uvx",
      "args": ["ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "${input:ezcapsolver-key}" }
    }
  }
}
```

### Codex

```bash
codex mcp add ezxlabs --env EZCAPSOLVER_API_KEY=YOUR_API_KEY -- uvx ezxlabs-mcp
```

### Claude Desktop

打开 **Settings → Developer → Edit Config**，加入下面的配置后重启 Claude Desktop：

```json
{
  "mcpServers": {
    "ezxlabs": {
      "command": "uvx",
      "args": ["ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

如果客户端找不到 `uvx`，就改用它的完整路径。macOS 和 Linux 用 `which uvx` 查，Windows 用
`where uvx` 查。

### 给编码 Agent 的安装提示

> 把 EZXLabs MCP server（`uvx ezxlabs-mcp`）加到这个客户端的 MCP 配置里，环境变量为
> `EZCAPSOLVER_API_KEY`。key 让我自己填进配置文件，不要让我把它贴进对话。

## 试试这样说

- "用 Playwright MCP 打开 https://example.com/login，找到验证码，用 ezxlabs 识别它。"
- "在我的 Go 项目里用 EzCapSolver SDK 接入 Cloudflare Turnstile 识别。"
- "我的任务报了 ERROR_REQUEST_PROXY_MISSING，该怎么改？"

## 工具

| 工具 | 作用 | 需要 |
| --- | --- | --- |
| `solve_task` | 一次调用完成验证码识别：检查参数、提交任务、等待并返回结果 | API key |
| `create_task`、`get_task_result` | 先提交，稍后再取结果 | API key |
| `get_balance` | 查询余额；key 或余额出错后，也用它恢复付费工具 | API key |
| `list_task_types`、`get_task_schema` | 选任务类型、检查参数 | — |
| `explain_error` | 解释错误码，并说明下一步怎么做 | — |
| `get_guide`、`get_docs` | Agent 操作手册和 API 文档 | — |
| `get_sdk_example` | 五种语言的官方 SDK 示例 | — |
| `proxy_list_subscriptions`、`proxy_get_usage`、`proxy_generate_connection_strings` | EzProxy 的订阅、流量和接入串 | EzProxy key |

Resources：`ezcapsolver://guide`、`ezcapsolver://guide/{topic}`、`ezcapsolver://tasks/{task_type}`、
`ezcapsolver://errors`、`ezcapsolver://sdk/{language}`、`ezcapsolver://policy/acceptable-use`。

Prompts：`check_setup`、`solve_captcha_on_page`、`integrate_into_project`、`diagnose_failure`。

同样流程的 Skill 在 [`skills/ezcapsolver`](skills/ezcapsolver/SKILL.md)。

## 配置

所有设置都通过环境变量配置。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `EZCAPSOLVER_API_KEY` | — | EzCaptcha 的 API key，解题工具必需 |
| `EZPROXY_API_KEY` | — | EzProxy 管理 API 的 key，配置后启用代理工具；和打码的 key 不是同一个 |
| `EZXLABS_MCP_TOOLS` | `core,knowledge`（配了 EzProxy key 时再加 `proxy`） | 启用的工具组：`core`、`knowledge`、`proxy` |
| `EZXLABS_MCP_MAX_TASKS` | `100` | 每个会话最多提交的任务数，`0` 表示不限 |
| `EZXLABS_MCP_MAX_TASKS_PER_MINUTE` | `20` | 每分钟最多提交的任务数，`0` 表示不限 |
| `EZXLABS_MCP_MAX_CONCURRENCY` | `4` | 同时进行的任务数上限 |
| `EZXLABS_MCP_PROXY` | — | 任务默认使用的代理（`use_default_proxy=true`），Agent 看不到其中的凭据 |
| `EZXLABS_MCP_EZPROXY_CREDENTIAL` | — | 从这个 EzProxy 凭证现场生成任务的默认代理，代替 `EZXLABS_MCP_PROXY`；需要同时配置 `EZPROXY_API_KEY` |
| `EZXLABS_MCP_DOCS_LANG` | `en` | 文档语言：`en` 或 `zh` |
| `EZXLABS_MCP_LOG_LEVEL` | `WARNING` | 日志级别，日志写到 stderr |

命令行还支持 `--transport http --host 127.0.0.1 --port 8000`，用 Streamable HTTP 代替 stdio 提供服务。

## 安全

- key 只从环境变量读取，不会出现在工具参数、结果或日志里。
- 代理密码和接入串会打码显示；完整内容和长 token 只写进你指定的文件，只有当前用户可读。
- 文档只从 `docs.ezxlabs.com` 读取，跳转到其他域名的重定向会被拒绝。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 合规使用

只在你拥有或已获授权进行自动化的网站和账号上使用 EzCapSolver，并遵守网站的使用条款和适用的法律。

## 开发

```bash
uv sync --all-groups
uv run ruff format --check . && uv run ruff check . && uv run mypy ezxlabs_mcp scripts tests
uv run pytest -q
```

打包进来的 SDK 示例取自与本仓库同级的各 SDK 仓库的发布 tag：`uv run python scripts/sync_examples.py`。

## 许可证

[Apache-2.0](LICENSE)
