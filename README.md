# EZXLabs MCP Server

[![npm](https://img.shields.io/npm/v/ezxlabs-mcp)](https://www.npmjs.com/package/ezxlabs-mcp)
[![Node.js](https://img.shields.io/node/v/ezxlabs-mcp)](https://www.npmjs.com/package/ezxlabs-mcp)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/LICENSE)

**Solve reCAPTCHA, hCaptcha, Cloudflare Turnstile and other CAPTCHAs from your AI agent.** The
official [EZXLabs](https://ezxlabs.com) MCP server connects Claude Code, Codex, Cursor, VS Code
and other MCP clients to EZCaptchaSolver (the EzCaptcha API), with optional EzProxy residential
proxies.

[中文文档](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/README.zh-CN.md) ·
[API reference](https://docs.ezxlabs.com/docs/captcha/api) ·
[Dashboard](https://dashboard.ez-captcha.com) · [SDKs](https://ezxlabs.com/products/sdk)

## Contents

- [What your agent can do](#what-your-agent-can-do)
- [Quick start](#quick-start)
- [Install](#install)
- [Check that it works](#check-that-it-works)
- [Try it](#try-it)
- [Supported CAPTCHAs](#supported-captchas)
- [Tools, resources and prompts](#tools-resources-and-prompts)
- [Configuration](#configuration)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Security](#security)
- [Responsible use](#responsible-use)
- [Development](#development)

## What your agent can do

- **Solve CAPTCHAs in one call.** `solve_task` checks the parameters, picks the right endpoint,
  waits for the result and reports progress. Supported: reCAPTCHA v2/v3/Enterprise, hCaptcha,
  Cloudflare Turnstile and the 5-second challenge, FunCaptcha (Arkose Labs), DataDome, Akamai,
  PerimeterX, Incapsula, image classification and TLS fingerprint forwarding.
- **Get the parameters right before paying.** Task schemas come straight from the official SDK,
  and every request is checked before it is sent, with suggestions for misspelled fields.
  Checking is free.
- **Add CAPTCHA solving to your code.** The agent reads the API docs and uses the official
  examples for Python, Go, JavaScript/TypeScript, Rust and Java. In Python and JavaScript, they
  include code that clears a whole Cloudflare or DataDome challenge, with no proxy required.
- **Use EzProxy residential proxies (optional).** Check subscriptions and traffic, generate
  connection strings, and let tasks use a proxy the server generates from an EzProxy credential.
  The proxy password never reaches the model.
- **Stay within budget.** Task limits, rate limits and a concurrency cap are on by default, and
  paid tools pause when the key is invalid or the balance runs out.

You only pay for successful tasks. Failed and timed-out tasks are refunded.

## Quick start

1. Install [Node.js](https://nodejs.org) 22.12 or later, which comes with `npx`.
2. Get an API key from the [EzCaptcha dashboard](https://dashboard.ez-captcha.com).
3. Add the server to your client as shown in [Install](#install), with your key in place of
   `YOUR_API_KEY`, then restart the client.
4. Ask your agent: "What's my EzCaptcha balance?"

The documentation tools work without a key, so you can try the server before you sign up.

## Install

Most clients accept this configuration, called the standard config below:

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

`solve_task` waits up to about 2.5 minutes for a slow CAPTCHA. Codex, Cline and Roo Code stop
tool calls after 60 seconds by default, so their examples below raise the timeout.

### One-click install

<p>
<a href="https://cursor.com/install-mcp?name=ezxlabs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImV6eGxhYnMtbWNwIl0sImVudiI6eyJFWkNBUFNPTFZFUl9BUElfS0VZIjoiWU9VUl9BUElfS0VZIn19"><img src="https://cursor.com/deeplink/mcp-install-dark.svg" alt="Add to Cursor" height="32"></a>
<a href="https://insiders.vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522ezxlabs%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522ezxlabs-mcp%2522%255D%252C%2522env%2522%253A%257B%2522EZCAPSOLVER_API_KEY%2522%253A%2522%2524%257Binput%253Aezcapsolver-key%257D%2522%257D%252C%2522inputs%2522%253A%255B%257B%2522type%2522%253A%2522promptString%2522%252C%2522id%2522%253A%2522ezcapsolver-key%2522%252C%2522description%2522%253A%2522EzCaptcha%2520API%2520key%2522%252C%2522password%2522%253Atrue%257D%255D%257D"><img src="https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=for-the-badge" alt="Install in VS Code" height="32"></a>
<a href="https://insiders.vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522ezxlabs%2522%252C%2522type%2522%253A%2522stdio%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522ezxlabs-mcp%2522%255D%252C%2522env%2522%253A%257B%2522EZCAPSOLVER_API_KEY%2522%253A%2522%2524%257Binput%253Aezcapsolver-key%257D%2522%257D%252C%2522inputs%2522%253A%255B%257B%2522type%2522%253A%2522promptString%2522%252C%2522id%2522%253A%2522ezcapsolver-key%2522%252C%2522description%2522%253A%2522EzCaptcha%2520API%2520key%2522%252C%2522password%2522%253Atrue%257D%255D%257D"><img src="https://img.shields.io/badge/VS_Code_Insiders-Install_Server-24bfa5?style=for-the-badge" alt="Install in VS Code Insiders" height="32"></a>
<a href="https://kiro.dev/launch/mcp/add?name=ezxlabs&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22ezxlabs-mcp%22%5D%2C%22env%22%3A%7B%22EZCAPSOLVER_API_KEY%22%3A%22YOUR_API_KEY%22%7D%7D"><img src="https://kiro.dev/images/add-to-kiro.svg" alt="Add to Kiro" height="32"></a>
<a href="https://lmstudio.ai/install-mcp?name=ezxlabs&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImV6eGxhYnMtbWNwIl0sImVudiI6eyJFWkNBUFNPTFZFUl9BUElfS0VZIjoiWU9VUl9BUElfS0VZIn19"><img src="https://files.lmstudio.ai/deeplink/mcp-install-dark.svg" alt="Add to LM Studio" height="32"></a>
<a href="https://goose-docs.ai/extension?cmd=npx&arg=-y&arg=ezxlabs-mcp&id=ezxlabs&name=EZXLabs&description=Solve%20CAPTCHAs%20with%20EZCaptchaSolver&timeout=300"><img src="https://goose-docs.ai/img/extension-install-dark.svg" alt="Install in Goose" height="32"></a>
</p>

- VS Code asks for your key when the server first starts and stores it securely.
- Cursor, Kiro and LM Studio add the standard config: replace `YOUR_API_KEY` with your key
  afterwards.
- Goose adds the server without a key: add `EZCAPSOLVER_API_KEY` to the extension's environment
  variables.

### Clients

<details>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add --scope user --env EZCAPSOLVER_API_KEY=YOUR_API_KEY --transport stdio ezxlabs -- npx -y ezxlabs-mcp
```

`--scope user` makes the server available in every project; leave it out to add it to the
current project only. Check the connection with `/mcp`.

</details>

<details>
<summary><b>Codex</b></summary>

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.ezxlabs]
command = "npx"
args = ["-y", "ezxlabs-mcp"]
env = { EZCAPSOLVER_API_KEY = "YOUR_API_KEY" }
startup_timeout_sec = 60  # the first start downloads the package
tool_timeout_sec = 300    # Codex stops tool calls after 60 seconds by default
```

Or run `codex mcp add ezxlabs --env EZCAPSOLVER_API_KEY=YOUR_API_KEY -- npx -y ezxlabs-mcp`, then
add the two timeout lines right under `[mcp_servers.ezxlabs]` in that file.

</details>

<details>
<summary><b>Cursor</b></summary>

Use the **Add to Cursor** button above, or add the standard config to `~/.cursor/mcp.json` (all
projects) or `.cursor/mcp.json` (one project).

</details>

<details>
<summary><b>VS Code (GitHub Copilot)</b></summary>

Use the **Install in VS Code** button above, or add the server to your user profile:

```bash
code --add-mcp '{"name":"ezxlabs","type":"stdio","command":"npx","args":["-y","ezxlabs-mcp"],"env":{"EZCAPSOLVER_API_KEY":"${input:ezcapsolver-key}"},"inputs":[{"type":"promptString","id":"ezcapsolver-key","description":"EzCaptcha API key","password":true}]}'
```

For one workspace, add this to `.vscode/mcp.json`:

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

VS Code asks for the key when the server first starts and stores it securely.

</details>

<details>
<summary><b>GitHub Copilot CLI</b></summary>

Run `/mcp add`, choose STDIO and enter the command `npx -y ezxlabs-mcp` with the environment variable
`EZCAPSOLVER_API_KEY`. Or add this to `~/.copilot/mcp-config.json`:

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

Open **Settings → Developer → Edit Config**, add the standard config to
`claude_desktop_config.json` and restart Claude Desktop. The file is in
`~/Library/Application Support/Claude/` on macOS and `%APPDATA%\Claude\` on Windows.

</details>

<details>
<summary><b>Gemini CLI</b></summary>

```bash
gemini mcp add --scope user -e EZCAPSOLVER_API_KEY=YOUR_API_KEY ezxlabs npx -y ezxlabs-mcp
```

Or add the standard config to `~/.gemini/settings.json`.

</details>

<details>
<summary><b>Devin Desktop (formerly Windsurf)</b></summary>

Open **Customize → MCPs** from the Agents window, or add the standard config to
`~/.config/devin/mcp_config.json`. Windsurf versions from before the rename read
`~/.codeium/windsurf/mcp_config.json`.

</details>

<details>
<summary><b>Cline</b></summary>

Click the **MCP Servers** icon, open **Configure** and click **Configure MCP Servers** to edit
`cline_mcp_settings.json` (Cline CLI: `~/.cline/data/settings/cline_mcp_settings.json`):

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

`timeout` is in seconds; the default is 60.

</details>

<details>
<summary><b>Roo Code</b></summary>

Click the MCP icon in the Roo Code pane, then **Edit Global MCP** (`mcp_settings.json`) or
**Edit Project MCP** (`.roo/mcp.json`):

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

`timeout` is in seconds; the default is 60.

</details>

<details>
<summary><b>Zed</b></summary>

Open **Settings → AI → MCP Servers → Add Server → Add Local Server**, or add this to Zed's
`settings.json`:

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
<summary><b>JetBrains AI Assistant and Junie</b></summary>

**AI Assistant:** open **Settings | Tools | AI Assistant | Model Context Protocol (MCP)**, click
**Add**, choose **STDIO** and paste the standard config.

**Junie:** add the standard config to `~/.junie/mcp/mcp.json` (all projects) or
`.junie/mcp/mcp.json` (one project), or run `/mcp` in Junie.

</details>

<details>
<summary><b>Kiro</b></summary>

Use the **Add to Kiro** button above, or add the standard config to `~/.kiro/settings/mcp.json`
(all workspaces) or `.kiro/settings/mcp.json` (one workspace).

</details>

<details>
<summary><b>TRAE</b></summary>

In TRAE's MCP settings, add a server manually and paste the standard config.

</details>

<details>
<summary><b>Qwen Code</b></summary>

```bash
qwen mcp add --scope user -e EZCAPSOLVER_API_KEY=YOUR_API_KEY ezxlabs npx -y ezxlabs-mcp
```

Or add the standard config to `~/.qwen/settings.json`.

</details>

<details>
<summary><b>Cherry Studio</b></summary>

In Cherry Studio's MCP settings, add a server with **Import from JSON** and paste the standard
config, then enable the server for your assistant.

</details>

<details>
<summary><b>opencode</b></summary>

Add to `opencode.json` in your project, or to `~/.config/opencode/opencode.json`:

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

Use the **Install in Goose** button above, then add `EZCAPSOLVER_API_KEY` to the extension's
environment variables. In Goose CLI, run `goose configure`, choose **Add Extension →
Command-line Extension** and enter the command `npx -y ezxlabs-mcp`, a timeout of 300 seconds and the
environment variable `EZCAPSOLVER_API_KEY`.

</details>

<details>
<summary><b>LM Studio</b></summary>

Use the **Add to LM Studio** button above, or open **Program → Install → Edit mcp.json** and add
the standard config.

</details>

<details>
<summary><b>Warp</b></summary>

Open **Settings → Agents → MCP servers → Add** and paste:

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

Add to `amp.mcpServers` in your Amp settings file:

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

Create `.continue/mcpServers/ezxlabs.yaml` in your workspace. Continue uses MCP tools in agent
mode.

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
<summary><b>Other clients</b></summary>

Any client that can start a local (stdio) MCP server works: command `npx`, arguments
`-y ezxlabs-mcp`, environment variable `EZCAPSOLVER_API_KEY`.

For a client that only connects to a URL, start the server with the key in its environment and
connect to `http://127.0.0.1:8000/mcp`:

```bash
EZCAPSOLVER_API_KEY=YOUR_API_KEY npx -y ezxlabs-mcp --transport http --port 8000
```

The HTTP server has no authentication of its own, so it only listens on this machine: `--host`
takes a loopback address such as `127.0.0.1` (the default), `localhost` or `::1`, and refuses
anything else. Requests whose `Host` or `Origin` header names another site are rejected, which
keeps web pages from reaching the server through DNS rebinding. It keeps up to 100 sessions, and
closes those without a connection after an hour.

</details>

If a client cannot find `npx`, use its full path (`which npx` on macOS and Linux, `where npx` on
Windows). Apps started from the Dock or the Start menu may not see the `PATH` of your shell,
which is common with Node.js version managers such as nvm. On Windows, if a client still cannot
start `npx`, use `cmd` as the command with the arguments `/c npx -y ezxlabs-mcp`.

### Let your coding agent set it up

Paste this into a coding agent that can edit files on your machine:

> Add the EZXLabs MCP server to this client's MCP configuration: command `npx`, arguments
> `-y ezxlabs-mcp`, environment variable `EZCAPSOLVER_API_KEY`. Follow the client's own
> configuration format and, if the client has a tool call timeout, set it to at least 300
> seconds. Leave the key as `YOUR_API_KEY` and tell me where to fill it in; do not ask me to paste
> the key into the chat. Then tell me how to restart the client and check the connection.

### Agent Skill

The [`ezcapsolver` skill](https://github.com/EZXLabs/ezxlabs-mcp/tree/main/skills/ezcapsolver)
walks agents through the workflow: choose the task type, read and check the parameters, solve,
and apply the result. Without the MCP server, it points them to the SDKs. Install it with the
[skills CLI](https://github.com/vercel-labs/skills) (needs Node.js):

```bash
npx skills add EZXLabs/ezxlabs-mcp --skill ezcapsolver
```

Add `-g` to install it for all projects. To install it by hand, copy the `skills/ezcapsolver`
folder into your agent's skills folder, for example `~/.claude/skills/` for Claude Code.

## Check that it works

- Ask your agent: "What's my EzCaptcha balance?" It should call `get_balance`.
- Or run the `check_setup` prompt. Clients that support MCP prompts show it as a slash command;
  in Claude Code, type `/` and pick it from the list.
- Without a key, the documentation tools still work and the solving tools return
  `NOT_CONFIGURED`.

## Try it

- "Open https://example.com/login with Playwright MCP, find the CAPTCHA and solve it with
  ezxlabs."
- "Add Cloudflare Turnstile solving to my Go project with the EzCapSolver SDK."
- "My Python scraper gets a Cloudflare challenge page. Make it solve the challenge without a
  proxy."
- "My task failed with ERROR_REQUEST_PROXY_MISSING. What should I change?"
- "Solve this hCaptcha through a proxy from my EzProxy subscription."

## Supported CAPTCHAs

| CAPTCHA | Task types | Proxy |
| --- | --- | --- |
| [reCAPTCHA v2](https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v2), including Enterprise | `ReCaptchaV2TaskProxyless`, `ReCaptchaV2TaskProxylessS9`, `ReCaptchaV2STaskProxyless`, `ReCaptchaV2EnterpriseTaskProxyless`, `ReCaptchaV2SEnterpriseTaskProxyless` | Optional |
| [reCAPTCHA v3](https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v3), including Enterprise | `ReCaptchaV3TaskProxyless`, `ReCaptchaV3TaskProxylessS9`, `ReCaptchaV3EnterpriseTaskProxyless`, `ReCaptchaV3EnterpriseTaskProxylessS9` | Optional |
| [reCAPTCHA v2 image classification](https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v2-classification) | `ReCaptchaV2Classification` | — |
| [hCaptcha](https://docs.ezxlabs.com/docs/captcha/api/hcaptcha) | `HCaptcha` | Optional |
| hCaptcha image classification | `HCaptchaClassification` | — |
| [Cloudflare Turnstile](https://docs.ezxlabs.com/docs/captcha/api/turnstile) | `CloudFlareTurnstileTask` | Optional |
| [Cloudflare 5-second challenge](https://docs.ezxlabs.com/docs/captcha/api/cloudflare-5s) | `CloudFlare5STask` | Required |
| [FunCaptcha (Arkose Labs)](https://docs.ezxlabs.com/docs/captcha/api/funcaptcha) | `FuncaptchaTaskProxyless` | Optional |
| [FunCaptcha image classification](https://docs.ezxlabs.com/docs/captcha/api/funcaptcha-classification) | `FunCaptchaClassification` | — |
| [DataDome](https://docs.ezxlabs.com/docs/captcha/api/datadome) | `DataDomeTaskProxyless`, `DataDomeTagsTaskProxyless` | — |
| Akamai ([Web](https://docs.ezxlabs.com/docs/captcha/api/akamai-web), [SBSD](https://docs.ezxlabs.com/docs/captcha/api/akamai-sbsd)) | `AkamaiWEBTaskProxyless`, `AkamaiSBSDTaskProxyless` | — |
| [PerimeterX](https://docs.ezxlabs.com/docs/captcha/api/perimeterx) | `PerimeterX` | — |
| [Incapsula](https://docs.ezxlabs.com/docs/captcha/api/incapsula) | `IncapsulaTaskProxyless` | Optional |
| [TLS fingerprint forwarding](https://docs.ezxlabs.com/docs/captcha/api/tls-forward) | `TlsTask` | Required |

Ask the agent to run `list_task_types` for the full list with descriptions, and
`get_task_schema` for the parameters of a type.

## Tools, resources and prompts

| Tool | What it does | Needs |
| --- | --- | --- |
| `solve_task` | Solves a CAPTCHA in one call: checks the parameters, submits, waits, returns the result | API key |
| `create_task`, `get_task_result` | Submit now and fetch the result later | API key |
| `get_balance` | Shows the balance; also resumes paid tools after a key or balance error | API key |
| `list_task_types`, `get_task_schema` | Choose a task type and check its parameters | — |
| `explain_error` | Explains an error code and what to do next | — |
| `get_guide`, `get_docs` | The agent guide and the API docs | — |
| `get_sdk_example` | Official SDK examples in five languages | — |
| `proxy_list_subscriptions`, `proxy_get_usage`, `proxy_generate_connection_strings` | EzProxy subscriptions, traffic and connection strings | EzProxy key |

Resources: `ezcapsolver://guide`, `ezcapsolver://guide/{topic}`, `ezcapsolver://tasks/{task_type}`,
`ezcapsolver://errors`, `ezcapsolver://sdk/{language}`, `ezcapsolver://policy/acceptable-use`.

Prompts: `check_setup`, `solve_captcha_on_page`, `integrate_into_project`, `diagnose_failure`.

## Configuration

Everything is configured with environment variables, in the `env` block of your client's
configuration.

| Variable | Default | Description |
| --- | --- | --- |
| `EZCAPSOLVER_API_KEY` | — | EzCaptcha API key. Required for the solving tools |
| `EZCAPSOLVER_APP_ID` | — | Your developer appId ([how to get one](https://docs.ezxlabs.com/docs/captcha/tutorials/use-developer-appid)); tasks are submitted with it instead of the server's own |
| `EZPROXY_API_KEY` | — | EzProxy management API key; enables the proxy tools. Not the same key as the CAPTCHA key |
| `EZXLABS_MCP_TOOLS` | `core,knowledge` (+ `proxy` with an EzProxy key) | Tool groups to enable: `core`, `knowledge`, `proxy` |
| `EZXLABS_MCP_MAX_TASKS` | `100` | Maximum task submissions per session; `0` means unlimited |
| `EZXLABS_MCP_MAX_TASKS_PER_MINUTE` | `20` | Maximum task submissions per minute; `0` means unlimited |
| `EZXLABS_MCP_MAX_CONCURRENCY` | `4` | Maximum tasks in flight at once |
| `EZXLABS_MCP_PROXY` | — | Default proxy for tasks (`use_default_proxy=true`); the agent never sees its credentials |
| `EZXLABS_MCP_EZPROXY_CREDENTIAL` | — | EzProxy credential ID to generate the default task proxy from, instead of `EZXLABS_MCP_PROXY`. Needs `EZPROXY_API_KEY` |
| `EZXLABS_MCP_OUTPUT_DIR` | the working directory | Folder that `result_file` and `output_file` go to; nothing is written outside it. Set it, for example to `~/Downloads`, for clients that do not start the server in a project folder, such as Claude Desktop |
| `EZXLABS_MCP_DOCS_LANG` | `en` | Documentation language: `en` or `zh` |
| `EZXLABS_MCP_LOG_LEVEL` | `WARNING` | Log level; logs go to stderr |

### EzProxy

With an EzProxy management API key, the agent can check your subscriptions and traffic and
generate connection strings. Tasks can also use a proxy that the server generates from an EzProxy
credential when the task is submitted, so the proxy password never reaches the model:

```json
"env": {
  "EZCAPSOLVER_API_KEY": "YOUR_API_KEY",
  "EZPROXY_API_KEY": "YOUR_EZPROXY_API_KEY",
  "EZXLABS_MCP_EZPROXY_CREDENTIAL": "YOUR_CREDENTIAL_ID"
}
```

`EZXLABS_MCP_EZPROXY_CREDENTIAL` is optional. With it, that credential becomes the default task
proxy; without it, the agent passes `ezproxy_credential_id` to `solve_task`. Generated proxies use
sticky sessions of 10 minutes by default.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| The client cannot start the server, or `npx` is not found | Install Node.js 22.12 or later and restart the client. If it still fails, use the full path to `npx`, or on Windows `cmd /c npx -y ezxlabs-mcp`. Run `npx -y ezxlabs-mcp --version` in a terminal to check that the package downloads. |
| The tools do not show up | Restart the client or reload its MCP servers, then check the client's MCP log. |
| `NOT_CONFIGURED` | The key is missing from the server's environment. Add `EZCAPSOLVER_API_KEY` to the client configuration, not the chat, and restart the client. |
| A tool call times out after about a minute | Raise the client's MCP tool timeout to 300 seconds, or ask the agent to use `create_task` and `get_task_result`. A task's result can be fetched by its `task_id` for 5 minutes; when a `solve_task` call timed out, look for the `task_id` in the client's MCP log. |
| `LIMIT_REACHED` | A spending limit was reached. Raise `EZXLABS_MCP_MAX_TASKS` or the per-minute limit, or restart the client to start a new session. |
| `AUTH_FAILED` or `INSUFFICIENT_BALANCE` | Check the key or top up in the [dashboard](https://dashboard.ez-captcha.com), then ask the agent to call `get_balance`, which resumes the paid tools. |
| `ERROR_REQUEST_PROXY_MISSING` or another proxy error | The task type needs a proxy. Pass one, set a default proxy, or use an EzProxy credential. SOCKS5 proxies must use `socks5`, not `socks5h`. |
| The website does not accept the result | Use the result as the response's `binding_requirements` say (same IP, same User-Agent) and submit it right away. The `diagnose_failure` prompt walks through the usual causes. |
| The proxy tools are missing | Set `EZPROXY_API_KEY` to the management API key from the EzProxy console. |
| A file is refused as outside the output folder, or the server has nowhere to write files | Files only go to the working directory, and nowhere at all when that is your home directory or a folder above it. Set `EZXLABS_MCP_OUTPUT_DIR` to the folder you want and restart the client. |

## FAQ

**Do I need an API key?** Only for solving. The documentation, schema and example tools work
without one.

**How am I charged?** Only for successful tasks. Failed and timed-out tasks are refunded, and
checking parameters is free.

**Where is my key stored?** In your client's MCP configuration (VS Code keeps it in its secure
storage). The server reads it from its environment and never puts it in tool arguments, results
or logs. Do not paste keys into the chat.

**Does the server open web pages?** No. It sends task parameters to the EzCaptcha API, reads
`docs.ezxlabs.com` and, with an EzProxy key, calls the EzProxy API. To read a CAPTCHA from a
page or use the token there, pair it with a browser MCP server such as Playwright MCP.

**How do I update?** Restart the client: `npx` checks for a newer release each time it starts
the server. `npx -y ezxlabs-mcp@latest --version` shows the latest version.

## Security

- Keys are read only from environment variables. They never appear in tool arguments, results
  or logs.
- Proxy passwords and connection strings are masked. Full values and long tokens are written
  only to files inside the working directory or `EZXLABS_MCP_OUTPUT_DIR`, readable by your user
  only. Links that lead out of that folder are refused.
- Documentation is fetched from `docs.ezxlabs.com` only, and redirects to other hosts are
  refused.
- Report vulnerabilities privately, as described in
  [SECURITY.md](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/SECURITY.md).

## Responsible use

Only use EZCaptchaSolver on websites and accounts that you own or are authorized to automate.
Follow each website's terms and the laws that apply to you.

## Development

```bash
pnpm install
pnpm run check && pnpm run typecheck && pnpm test
```

Node.js 22.18 or later runs the TypeScript sources directly. Try the tools by hand with the
[MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector -e EZCAPSOLVER_API_KEY=YOUR_API_KEY -- node src/cli.ts
```

The task catalog is generated from the type declarations of ezcapsolver-js: run
`pnpm run generate:catalog` after upgrading the SDK. The bundled SDK examples come from the SDK
repositories checked out next to this one, at their release tags: `pnpm run sync:examples`.

## License

[Apache-2.0](https://github.com/EZXLabs/ezxlabs-mcp/blob/main/LICENSE)
