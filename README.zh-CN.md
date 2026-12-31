# EZXLabs MCP Server

[![npm](https://img.shields.io/npm/v/ezxlabs-mcp)](https://www.npmjs.com/package/ezxlabs-mcp)
[![Node.js](https://img.shields.io/node/v/ezxlabs-mcp)](https://www.npmjs.com/package/ezxlabs-mcp)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/LICENSE)

**让 AI Agent 直接识别 reCAPTCHA、hCaptcha、Cloudflare Turnstile 等验证码。**
[EZXLabs](https://ezxlabs.com) 官方 MCP server，把 Claude Code、Codex、Cursor、TRAE、VS Code 等 MCP
客户端接入 EZCaptchaSolver（EzCaptcha API），还可以选配 EzProxy 住宅代理。

[English](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/README.md) ·
[API 文档](https://docs.ezxlabs.com/zh/docs/captcha/api) ·
[控制台](https://dashboard.ez-captcha.com) · [SDK](https://ezxlabs.com/zh/products/sdk)

## 目录

- [Agent 能做什么](#agent-能做什么)
- [快速开始](#快速开始)
- [安装](#安装)
- [确认已连上](#确认已连上)
- [试试这样说](#试试这样说)
- [支持的验证码](#支持的验证码)
- [工具、资源和提示](#工具资源和提示)
- [配置](#配置)
- [排错](#排错)
- [常见问题](#常见问题)
- [安全](#安全)
- [合规使用](#合规使用)
- [开发](#开发)

## Agent 能做什么

- **一次调用完成验证码识别。** `solve_task` 先检查参数，再选对接口，等待结果并报告进度。支持
  reCAPTCHA v2/v3/Enterprise、hCaptcha、Cloudflare Turnstile 和 5 秒盾、FunCaptcha（Arkose Labs）、
  DataDome、Akamai、PerimeterX、Incapsula、图像识别和 TLS 指纹转发。
- **先把参数填对，再花钱。** 任务参数的定义直接来自官方 SDK，每个请求发出前都会先检查，拼错的字段
  会给出建议。检查不收费。
- **把验证码识别写进代码。** Agent 可以查阅 API 文档，并直接使用 Python、Go、JavaScript/TypeScript、
  Rust、Java 的官方示例。Python 和 JavaScript 还有跑完整个 Cloudflare 或 DataDome 挑战的示例，
  不需要代理。
- **使用 EzProxy 住宅代理（可选）。** 查询订阅和流量、生成接入串；打码任务也可以直接用 server 从
  EzProxy 凭证现场生成的代理。代理密码不会经过模型。
- **花费可控。** 任务数上限、频率限制和并发上限默认开启；key 无效或余额用完时，付费工具自动暂停。

只有成功的任务才扣费，失败和超时的任务会退款。

## 快速开始

1. 安装 [Node.js](https://nodejs.org) 22.12 或更高版本，它自带 `npx`。
2. 在 [EzCaptcha 控制台](https://dashboard.ez-captcha.com) 获取 API key。
3. 按[安装](#安装)一节把 server 加进你的客户端，把 `YOUR_API_KEY` 换成你的 key，然后重启客户端。
4. 对 Agent 说："查一下我的 EzCaptcha 余额。"

文档类工具不需要 key 也能用，注册之前就可以先试试。

## 安装

大多数客户端都接受下面这份配置，后文称为"通用配置"：

```json
{
  "mcpServers": {
    "ezxlabs": {
      "command": "npx",
      "args": ["-y", "ezxlabs-mcp"],
      "env": {
        "EZCAPSOLVER_API_KEY": "YOUR_API_KEY"
      }
    }
  }
}
```

遇到慢的验证码，`solve_task` 最长会等约 2.5 分钟。Codex、Cline 和 Roo Code 默认 60 秒就会中断工具
调用，下面它们的示例里都调大了超时。

### 一键安装

<p>
<a href="https://cursor.com/install-mcp?name=ezxlabs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImV6eGxhYnMtbWNwIl0sImVudiI6eyJFWkNBUFNPTFZFUl9BUElfS0VZIjoiWU9VUl9BUElfS0VZIn19"><img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Add to Cursor" height="32"></a>
<a href="https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522ezxlabs%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522ezxlabs-mcp%2522%255D%252C%2522env%2522%253A%257B%2522EZCAPSOLVER_API_KEY%2522%253A%2522%2524%257Binput%253Aezcapsolver-key%257D%2522%257D%252C%2522inputs%2522%253A%255B%257B%2522type%2522%253A%2522promptString%2522%252C%2522id%2522%253A%2522ezcapsolver-key%2522%252C%2522description%2522%253A%2522EzCaptcha%2520API%2520key%2522%252C%2522password%2522%253Atrue%257D%255D%257D"><img src="https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=for-the-badge" alt="Install in VS Code" height="32"></a>
<a href="https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522ezxlabs%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522ezxlabs-mcp%2522%255D%252C%2522env%2522%253A%257B%2522EZCAPSOLVER_API_KEY%2522%253A%2522%2524%257Binput%253Aezcapsolver-key%257D%2522%257D%252C%2522inputs%2522%253A%255B%257B%2522type%2522%253A%2522promptString%2522%252C%2522id%2522%253A%2522ezcapsolver-key%2522%252C%2522description%2522%253A%2522EzCaptcha%2520API%2520key%2522%252C%2522password%2522%253Atrue%257D%255D%257D"><img src="https://img.shields.io/badge/VS_Code_Insiders-Install_Server-24bfa5?style=for-the-badge" alt="Install in VS Code Insiders" height="32"></a>
<a href="https://kiro.dev/launch/mcp/add?name=ezxlabs&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22ezxlabs-mcp%22%5D%2C%22env%22%3A%7B%22EZCAPSOLVER_API_KEY%22%3A%22YOUR_API_KEY%22%7D%7D"><img src="https://kiro.dev/images/add-to-kiro.svg" alt="Add to Kiro" height="32"></a>
<a href="https://lmstudio.ai/install-mcp?name=ezxlabs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImV6eGxhYnMtbWNwIl0sImVudiI6eyJFWkNBUFNPTFZFUl9BUElfS0VZIjoiWU9VUl9BUElfS0VZIn19"><img src="https://files.lmstudio.ai/deeplink/mcp-install-dark.svg" alt="Add to LM Studio" height="32"></a>
<a href="https://goose-docs.ai/extension?cmd=npx&arg=-y&arg=ezxlabs-mcp&id=ezxlabs&name=EZXLabs&description=Solve%20CAPTCHAs%20with%20EZCaptchaSolver&timeout=300"><img src="https://goose-docs.ai/img/extension-install-dark.svg" alt="Install in Goose" height="32"></a>
</p>

- VS Code 会在 server 第一次启动时让你输入 key，并安全保存。
- Cursor、Kiro 和 LM Studio 装的是通用配置，装好后把其中的 `YOUR_API_KEY` 换成你的 key。
- Goose 装好后没有 key，需要在这个扩展的环境变量里加上 `EZCAPSOLVER_API_KEY`。

### 各客户端

<details>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add --scope user --env EZCAPSOLVER_API_KEY=YOUR_API_KEY --transport stdio ezxlabs -- npx -y ezxlabs-mcp
```

`--scope user` 让所有项目都能用；去掉它就只加到当前项目。用 `/mcp` 查看连接状态。

</details>

<details>
<summary><b>Codex</b></summary>

写进 `~/.codex/config.toml`：

```toml
[mcp_servers.ezxlabs]
command = "npx"
args = ["-y", "ezxlabs-mcp"]
env = { EZCAPSOLVER_API_KEY = "YOUR_API_KEY" }
startup_timeout_sec = 60  # 第一次启动要下载安装包
tool_timeout_sec = 300    # Codex 默认 60 秒就中断工具调用
```

也可以运行 `codex mcp add ezxlabs --env EZCAPSOLVER_API_KEY=YOUR_API_KEY -- npx -y ezxlabs-mcp`，再把
两行超时设置加在这个文件里 `[mcp_servers.ezxlabs]` 的正下方。

</details>

<details>
<summary><b>Cursor</b></summary>

点上面的 **Add to Cursor** 按钮，或者把通用配置写进 `~/.cursor/mcp.json`（所有项目）或
`.cursor/mcp.json`（单个项目）。

</details>

<details>
<summary><b>TRAE</b></summary>

在 TRAE 的 MCP 设置里手动添加 server，粘贴通用配置。

</details>

<details>
<summary><b>Qwen Code</b></summary>

```bash
qwen mcp add --scope user -e EZCAPSOLVER_API_KEY=YOUR_API_KEY ezxlabs npx -y ezxlabs-mcp
```

也可以把通用配置写进 `~/.qwen/settings.json`。

</details>

<details>
<summary><b>Cherry Studio</b></summary>

打开【设置】→【MCP】→【MCP 服务器】→【添加】→【从 JSON 导入】，粘贴通用配置；然后在智能体的
【编辑】→【MCP】里启用这个 server。

</details>

<details>
<summary><b>VS Code（GitHub Copilot）</b></summary>

点上面的 **Install in VS Code** 按钮，或者用命令加到用户配置里：

```bash
code --add-mcp '{"name":"ezxlabs","type":"stdio","command":"npx","args":["-y","ezxlabs-mcp"],"env":{"EZCAPSOLVER_API_KEY":"${input:ezcapsolver-key}"},"inputs":[{"type":"promptString","id":"ezcapsolver-key","description":"EzCaptcha API key","password":true}]}'
```

只给一个工作区用的话，写进 `.vscode/mcp.json`：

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
      "command": "npx",
      "args": ["-y", "ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "${input:ezcapsolver-key}" }
    }
  }
}
```

server 第一次启动时，VS Code 会让你输入 key，并安全保存。

</details>

<details>
<summary><b>GitHub Copilot CLI</b></summary>

运行 `/mcp add`，选择 STDIO，命令填 `npx -y ezxlabs-mcp`，环境变量填 `EZCAPSOLVER_API_KEY`。也可以写进
`~/.copilot/mcp-config.json`：

```json
{
  "mcpServers": {
    "ezxlabs": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" },
      "tools": ["*"]
    }
  }
}
```

</details>

<details>
<summary><b>Claude Desktop</b></summary>

打开 **Settings → Developer → Edit Config**，把通用配置加进 `claude_desktop_config.json`，然后重启
Claude Desktop。这个文件在 macOS 上位于 `~/Library/Application Support/Claude/`，在 Windows 上位于
`%APPDATA%\Claude\`。

</details>

<details>
<summary><b>Gemini CLI</b></summary>

```bash
gemini mcp add --scope user -e EZCAPSOLVER_API_KEY=YOUR_API_KEY ezxlabs npx -y ezxlabs-mcp
```

也可以把通用配置写进 `~/.gemini/settings.json`。

</details>

<details>
<summary><b>Devin Desktop（原 Windsurf）</b></summary>

在 Agents 窗口打开 **Customize → MCPs**，或者把通用配置写进 `~/.config/devin/mcp_config.json`。
改名之前的 Windsurf 读的是 `~/.codeium/windsurf/mcp_config.json`。

</details>

<details>
<summary><b>Cline</b></summary>

点 **MCP Servers** 图标，打开 **Configure** 页，点 **Configure MCP Servers** 编辑
`cline_mcp_settings.json`（Cline CLI 用的是 `~/.cline/data/settings/cline_mcp_settings.json`）：

```json
{
  "mcpServers": {
    "ezxlabs": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" },
      "timeout": 300,
      "disabled": false
    }
  }
}
```

`timeout` 的单位是秒，默认 60。

</details>

<details>
<summary><b>Roo Code</b></summary>

点 Roo Code 面板里的 MCP 图标，再点 **Edit Global MCP**（`mcp_settings.json`）或
**Edit Project MCP**（`.roo/mcp.json`）：

```json
{
  "mcpServers": {
    "ezxlabs": {
      "command": "npx",
      "args": ["-y", "ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" },
      "timeout": 300
    }
  }
}
```

`timeout` 的单位是秒，默认 60。

</details>

<details>
<summary><b>Zed</b></summary>

打开 **Settings → AI → MCP Servers → Add Server → Add Local Server**，或者写进 Zed 的
`settings.json`：

```json
{
  "context_servers": {
    "ezxlabs": {
      "command": "npx",
      "args": ["-y", "ezxlabs-mcp"],
      "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

</details>

<details>
<summary><b>JetBrains AI Assistant 和 Junie</b></summary>

**AI Assistant：** 打开 **Settings | Tools | AI Assistant | Model Context Protocol (MCP)**，点
**Add**，选 **STDIO**，粘贴通用配置。

**Junie：** 把通用配置写进 `~/.junie/mcp/mcp.json`（所有项目）或 `.junie/mcp/mcp.json`（单个项目），
也可以在 Junie 里运行 `/mcp` 添加。

</details>

<details>
<summary><b>Kiro</b></summary>

点上面的 **Add to Kiro** 按钮，或者把通用配置写进 `~/.kiro/settings/mcp.json`（所有工作区）或
`.kiro/settings/mcp.json`（单个工作区）。

</details>

<details>
<summary><b>opencode</b></summary>

写进项目里的 `opencode.json`，或者 `~/.config/opencode/opencode.json`：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "ezxlabs": {
        "type": "local",
        "command": ["npx", "-y", "ezxlabs-mcp"],
        "environment": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" },
        "timeout": { "execution": 300000 }
      }
    }
  }
}
```

</details>

<details>
<summary><b>Goose</b></summary>

点上面的 **Install in Goose** 按钮，再在这个扩展的环境变量里加上 `EZCAPSOLVER_API_KEY`。用 Goose CLI
的话，运行 `goose configure`，选 **Add Extension → Command-line Extension**，命令填
`npx -y ezxlabs-mcp`，超时填 300 秒，环境变量填 `EZCAPSOLVER_API_KEY`。

</details>

<details>
<summary><b>LM Studio</b></summary>

点上面的 **Add to LM Studio** 按钮，或者打开 **Program → Install → Edit mcp.json**，加入通用配置。

</details>

<details>
<summary><b>Warp</b></summary>

打开 **Settings → Agents → MCP servers → Add**，粘贴：

```json
{
  "ezxlabs": {
    "command": "npx",
    "args": ["-y", "ezxlabs-mcp"],
    "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" }
  }
}
```

</details>

<details>
<summary><b>Amp</b></summary>

在 Amp 的设置文件里加到 `amp.mcpServers` 下：

```json
"amp.mcpServers": {
  "ezxlabs": {
    "command": "npx",
    "args": ["-y", "ezxlabs-mcp"],
    "env": { "EZCAPSOLVER_API_KEY": "YOUR_API_KEY" }
  }
}
```

</details>

<details>
<summary><b>Continue</b></summary>

在工作区里新建 `.continue/mcpServers/ezxlabs.yaml`。Continue 只在 agent 模式下使用 MCP 工具。

```yaml
name: EZXLabs
version: 0.1.0
schema: v1
mcpServers:
  - name: ezxlabs
    command: npx
    args:
      - -y
      - ezxlabs-mcp
    env:
      EZCAPSOLVER_API_KEY: YOUR_API_KEY
```

</details>

<details>
<summary><b>其他客户端</b></summary>

能启动本地（stdio）MCP server 的客户端都能用：命令 `npx`，参数 `-y ezxlabs-mcp`，环境变量
`EZCAPSOLVER_API_KEY`。

只能连 URL 的客户端，可以先带着 key 启动 server，再连接 `http://127.0.0.1:8000/mcp`：

```bash
EZCAPSOLVER_API_KEY=YOUR_API_KEY npx -y ezxlabs-mcp --transport http --port 8000
```

HTTP 模式本身没有认证，所以只在本机监听：`--host` 只接受回环地址，比如默认的 `127.0.0.1`、
`localhost` 或 `::1`，填其他地址会拒绝启动。`Host` 或 `Origin` 请求头指向其他网站的请求也会被拒绝，
防止网页通过 DNS 重绑定访问 server。最多保留 100 个会话，没有连接的会话一小时后关闭。

</details>

如果客户端找不到 `npx`，就改用它的完整路径。macOS 和 Linux 用 `which npx` 查，Windows 用
`where npx` 查。从程序坞或开始菜单启动的应用可能读不到 shell 里的 `PATH`，用 nvm 这类 Node.js
版本管理工具时尤其常见。在 Windows 上，如果客户端还是启动不了 `npx`，就把命令改成 `cmd`，
参数填 `/c npx -y ezxlabs-mcp`。

### 让编码 Agent 帮你装

把下面这段话发给能修改本机文件的编码 Agent：

> 把 EZXLabs MCP server 加到这个客户端的 MCP 配置里：命令 `npx`，参数 `-y ezxlabs-mcp`，环境变量
> `EZCAPSOLVER_API_KEY`。按这个客户端自己的配置格式写；如果客户端有工具调用超时，设成至少 300 秒。
> key 先保留 `YOUR_API_KEY`，告诉我去哪里填，不要让我把 key 贴进对话。最后告诉我怎么重启客户端、
> 怎么确认已经连上。

### Agent Skill

[`ezcapsolver` Skill](https://github.com/EZXLabs/ezxlabs-mcp/tree/main/skills/ezcapsolver) 教 Agent
按流程操作：选任务类型、读取并检查参数、识别、使用结果；没有 MCP server 时，它会指引 Agent 直接用
SDK。用 [skills CLI](https://github.com/vercel-labs/skills) 安装（需要 Node.js）：

```bash
npx skills add EZXLabs/ezxlabs-mcp --skill ezcapsolver
```

加 `-g` 就对所有项目生效。也可以手动把 `skills/ezcapsolver` 目录复制到 Agent 的 skills 目录，比如
Claude Code 的 `~/.claude/skills/`。

## 确认已连上

- 对 Agent 说："查一下我的 EzCaptcha 余额。" 它应该会调用 `get_balance`。
- 或者运行 `check_setup` 提示。支持 MCP 提示的客户端会把它列成斜杠命令；在 Claude Code 里输入 `/`
  就能在列表里找到。
- 没配 key 时，文档类工具照常可用，识别类工具会返回 `NOT_CONFIGURED`。

## 试试这样说

- "用 Playwright MCP 打开 https://example.com/login，找到验证码，用 ezxlabs 识别它。"
- "在我的 Go 项目里用 EzCapSolver SDK 接入 Cloudflare Turnstile 识别。"
- "我的 Python 爬虫遇到了 Cloudflare 5 秒盾，帮我加上识别，不用代理。"
- "我的任务报了 ERROR_REQUEST_PROXY_MISSING，该怎么改？"
- "用我 EzProxy 订阅里的代理识别这个 hCaptcha。"

## 支持的验证码

| 验证码 | 任务类型 | 代理 |
| --- | --- | --- |
| [reCAPTCHA v2](https://docs.ezxlabs.com/zh/docs/captcha/api/recaptcha-v2)（含 Enterprise） | `ReCaptchaV2TaskProxyless`、`ReCaptchaV2TaskProxylessS9`、`ReCaptchaV2STaskProxyless`、`ReCaptchaV2EnterpriseTaskProxyless`、`ReCaptchaV2SEnterpriseTaskProxyless` | 可选 |
| [reCAPTCHA v3](https://docs.ezxlabs.com/zh/docs/captcha/api/recaptcha-v3)（含 Enterprise） | `ReCaptchaV3TaskProxyless`、`ReCaptchaV3TaskProxylessS9`、`ReCaptchaV3EnterpriseTaskProxyless`、`ReCaptchaV3EnterpriseTaskProxylessS9` | 可选 |
| [reCAPTCHA v2 图像识别](https://docs.ezxlabs.com/zh/docs/captcha/api/recaptcha-v2-classification) | `ReCaptchaV2Classification` | — |
| [hCaptcha](https://docs.ezxlabs.com/zh/docs/captcha/api/hcaptcha) | `HCaptcha` | 可选 |
| hCaptcha 图像识别 | `HCaptchaClassification` | — |
| [Cloudflare Turnstile](https://docs.ezxlabs.com/zh/docs/captcha/api/turnstile) | `CloudFlareTurnstileTask` | 可选 |
| [Cloudflare 5 秒盾](https://docs.ezxlabs.com/zh/docs/captcha/api/cloudflare-5s) | `CloudFlare5STask` | 必需 |
| [FunCaptcha（Arkose Labs）](https://docs.ezxlabs.com/zh/docs/captcha/api/funcaptcha) | `FuncaptchaTaskProxyless` | 可选 |
| [FunCaptcha 图像识别](https://docs.ezxlabs.com/zh/docs/captcha/api/funcaptcha-classification) | `FunCaptchaClassification` | — |
| [DataDome](https://docs.ezxlabs.com/zh/docs/captcha/api/datadome) | `DataDomeTaskProxyless`、`DataDomeTagsTaskProxyless` | — |
| Akamai（[Web](https://docs.ezxlabs.com/zh/docs/captcha/api/akamai-web)、[SBSD](https://docs.ezxlabs.com/zh/docs/captcha/api/akamai-sbsd)） | `AkamaiWEBTaskProxyless`、`AkamaiSBSDTaskProxyless` | — |
| [PerimeterX](https://docs.ezxlabs.com/zh/docs/captcha/api/perimeterx) | `PerimeterX` | — |
| [Incapsula](https://docs.ezxlabs.com/zh/docs/captcha/api/incapsula) | `IncapsulaTaskProxyless` | 可选 |
| [TLS 指纹转发](https://docs.ezxlabs.com/zh/docs/captcha/api/tls-forward) | `TlsTask` | 必需 |

完整列表和说明可以让 Agent 调 `list_task_types` 查看，某个类型的参数用 `get_task_schema` 查。

## 工具、资源和提示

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

资源（Resources）：`ezcapsolver://guide`、`ezcapsolver://guide/{topic}`、
`ezcapsolver://tasks/{task_type}`、`ezcapsolver://errors`、`ezcapsolver://sdk/{language}`、
`ezcapsolver://policy/acceptable-use`。

提示（Prompts）：`check_setup`、`solve_captcha_on_page`、`integrate_into_project`、`diagnose_failure`。

## 配置

所有设置都通过环境变量配置，写在客户端配置的 `env` 里。

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `EZCAPSOLVER_API_KEY` | — | EzCaptcha 的 API key，识别类工具必需 |
| `EZCAPSOLVER_APP_ID` | — | 你的开发者 appId（[如何获取](https://docs.ezxlabs.com/zh/docs/captcha/tutorials/use-developer-appid)），提交任务时用它代替 server 自带的 appId |
| `EZPROXY_API_KEY` | — | EzProxy 管理 API 的 key，配置后启用代理工具；和打码的 key 不是同一个 |
| `EZXLABS_MCP_TOOLS` | `core,knowledge`（配了 EzProxy key 时再加 `proxy`） | 启用的工具组：`core`、`knowledge`、`proxy` |
| `EZXLABS_MCP_MAX_TASKS` | `100` | 每个会话最多提交的任务数，`0` 表示不限 |
| `EZXLABS_MCP_MAX_TASKS_PER_MINUTE` | `20` | 每分钟最多提交的任务数，`0` 表示不限 |
| `EZXLABS_MCP_MAX_CONCURRENCY` | `4` | 同时进行的任务数上限 |
| `EZXLABS_MCP_PROXY` | — | 任务默认使用的代理（`use_default_proxy=true`），Agent 看不到其中的凭据 |
| `EZXLABS_MCP_EZPROXY_CREDENTIAL` | — | 从这个 EzProxy 凭证现场生成任务的默认代理，代替 `EZXLABS_MCP_PROXY`；需要同时配置 `EZPROXY_API_KEY` |
| `EZXLABS_MCP_OUTPUT_DIR` | 工作目录 | `result_file` 和 `output_file` 写到哪个文件夹，不会写到它外面。有的客户端不在项目文件夹里启动 server，比如 Claude Desktop，这时需要设置，例如设成 `~/Downloads` |
| `EZXLABS_MCP_DOCS_LANG` | `en` | 文档语言：`en` 或 `zh` |
| `EZXLABS_MCP_LOG_LEVEL` | `WARNING` | 日志级别，日志写到 stderr |

### EzProxy

配了 EzProxy 管理 API 的 key 之后，Agent 可以查询订阅和流量、生成接入串。打码任务也可以直接用
server 在提交时从 EzProxy 凭证生成的代理，代理密码不会经过模型：

```json
"env": {
  "EZCAPSOLVER_API_KEY": "YOUR_API_KEY",
  "EZPROXY_API_KEY": "YOUR_EZPROXY_API_KEY",
  "EZXLABS_MCP_EZPROXY_CREDENTIAL": "YOUR_CREDENTIAL_ID"
}
```

`EZXLABS_MCP_EZPROXY_CREDENTIAL` 可以不配。配了，这个凭证就成为任务的默认代理；不配，Agent 会在
`solve_task` 里传 `ezproxy_credential_id`。生成的代理默认是粘性会话，时长 10 分钟。

## 排错

| 现象 | 处理 |
| --- | --- |
| 客户端启动不了 server，或者找不到 `npx` | 安装 Node.js 22.12 或更高版本后重启客户端；还不行就改用 `npx` 的完整路径，Windows 上也可以改用 `cmd /c npx -y ezxlabs-mcp`。可以在终端运行 `npx -y ezxlabs-mcp --version`，确认安装包能正常下载。 |
| 看不到工具 | 重启客户端或重新加载 MCP server，再看客户端的 MCP 日志。 |
| `NOT_CONFIGURED` | server 的环境变量里没有 key。把 `EZCAPSOLVER_API_KEY` 写进客户端配置（不是对话），再重启客户端。 |
| 工具调用一分钟左右就超时 | 把客户端的 MCP 工具超时调到 300 秒，或者让 Agent 改用 `create_task` 和 `get_task_result`。任务结果在 5 分钟内都能凭 `task_id` 取回；如果是 `solve_task` 超时，到客户端的 MCP 日志里找 `task_id`。 |
| `LIMIT_REACHED` | 触发了花费上限。调大 `EZXLABS_MCP_MAX_TASKS` 或每分钟上限，或者重启客户端开始新的会话。 |
| `AUTH_FAILED` 或 `INSUFFICIENT_BALANCE` | 到[控制台](https://dashboard.ez-captcha.com)检查 key 或充值，再让 Agent 调一次 `get_balance`，付费工具就会恢复。 |
| `ERROR_REQUEST_PROXY_MISSING` 或其他代理错误 | 这个任务类型需要代理。传入代理、配置默认代理，或者使用 EzProxy 凭证都可以。SOCKS5 代理要写成 `socks5`，不能用 `socks5h`。 |
| 网站不认识别结果 | 按返回结果里 `binding_requirements` 的要求使用（同一 IP、同一 User-Agent），并尽快提交。`diagnose_failure` 提示会带着你逐项排查常见原因。 |
| 看不到代理工具 | 把 `EZPROXY_API_KEY` 设成 EzProxy 控制台里的管理 API key。 |
| 提示文件在输出文件夹之外，或者 server 没有地方写文件 | 文件只写到工作目录里；工作目录是你的主目录或它的上级时，哪里都不写。把 `EZXLABS_MCP_OUTPUT_DIR` 设成你想要的文件夹，再重启客户端。 |

## 常见问题

**一定要有 API key 吗？** 只有识别需要。文档、参数定义和示例类工具不需要 key。

**怎么收费？** 只有成功的任务才扣费，失败和超时的任务会退款，检查参数不收费。

**key 存在哪里？** 存在客户端的 MCP 配置里（VS Code 存在它的安全存储里）。server 只从环境变量读取
key，不会把它放进工具参数、结果或日志。不要把 key 贴进对话。

**server 会打开网页吗？** 不会。它只把任务参数发给 EzCaptcha API、读取 `docs.ezxlabs.com`，配了
EzProxy key 时再调用 EzProxy API。要从网页上读取验证码、把结果用回网页，请配合 Playwright MCP 这类
浏览器 MCP server 使用。

**怎么更新？** 重启客户端即可：`npx` 每次启动 server 时都会检查有没有新版本。运行
`npx -y ezxlabs-mcp@latest --version` 可以查看最新版本号。

## 安全

- key 只从环境变量读取，不会出现在工具参数、结果或日志里。
- 代理密码和接入串会打码显示；完整内容和长 token 只写进工作目录或 `EZXLABS_MCP_OUTPUT_DIR` 里的
  文件，只有当前用户可读。指向文件夹外面的链接会被拒绝。
- 文档只从 `docs.ezxlabs.com` 读取，跳转到其他域名的重定向会被拒绝。
- 安全问题请按 [SECURITY.md](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/SECURITY.md) 私下报告。

## 合规使用

只在你拥有或已获授权进行自动化的网站和账号上使用 EZCaptchaSolver，并遵守网站的使用条款和适用的法律。

## 开发

```bash
pnpm install
pnpm run check && pnpm run typecheck && pnpm test
```

Node.js 22.18 及以上可以直接运行 TypeScript 源码。可以用
[MCP Inspector](https://github.com/modelcontextprotocol/inspector) 手动调用工具：

```bash
npx @modelcontextprotocol/inspector -e EZCAPSOLVER_API_KEY=YOUR_API_KEY -- node src/cli.ts
```

任务目录由 ezcapsolver-js 的类型声明生成，升级 SDK 后运行 `pnpm run generate:catalog`。打包进来的
SDK 示例取自与本仓库同级的各 SDK 仓库的发布 tag：`pnpm run sync:examples`。

## 许可证

[Apache-2.0](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/LICENSE)
