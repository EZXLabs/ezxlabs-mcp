# EZXLabs MCP Server

<!-- mcp-name: com.ezxlabs/ezxlabs-mcp -->

**Solve reCAPTCHA, hCaptcha, Cloudflare Turnstile and other CAPTCHAs from your AI agent.** The
official [EZXLabs](https://ezxlabs.com) MCP server connects Claude Code, Cursor, VS Code, Codex,
Claude Desktop and other MCP clients to EZCaptchaSolver (the EzCaptcha API), with optional
EzProxy residential proxies.

[中文文档](README.zh-CN.md) · [API reference](https://docs.ezxlabs.com/docs/captcha/api) ·
[Dashboard](https://dashboard.ez-captcha.com)

## What your agent can do

- **Solve CAPTCHAs in one call.** `solve_task` checks the parameters, picks the right endpoint,
  waits for the result and reports progress. Supported: reCAPTCHA v2/v3/Enterprise, hCaptcha,
  Cloudflare Turnstile and the 5-second challenge, FunCaptcha (Arkose Labs), DataDome, Akamai,
  PerimeterX, Incapsula, image classification and TLS fingerprint forwarding.
- **Get the parameters right before paying.** Task schemas come straight from the official SDK,
  and every request is checked before it is sent, with suggestions for misspelled fields.
  Checking is free.
- **Add CAPTCHA solving to your code.** The agent reads the API docs and uses the official
  examples for Python, Go, JavaScript/TypeScript, Rust and Java.
- **Use EzProxy residential proxies (optional).** Check subscriptions and traffic, generate
  connection strings, and let tasks use a proxy the server generates from an EzProxy credential.
  The proxy password never reaches the model.
- **Stay within budget.** Task limits, rate limits and a concurrency cap are on by default, and
  paid tools pause when the key is invalid or the balance runs out.

You only pay for successful tasks. Failed and timed-out tasks are refunded.

## Install

You need [uv](https://docs.astral.sh/uv/); `uvx` downloads a suitable Python for you. Get an
API key from the [EzCaptcha dashboard](https://dashboard.ez-captcha.com). The documentation tools
also work without a key.

Replace `YOUR_API_KEY` with your key.

### Claude Code

```bash
claude mcp add --env EZCAPSOLVER_API_KEY=YOUR_API_KEY --transport stdio ezxlabs -- uvx ezxlabs-mcp
```

Add `--scope user` before `ezxlabs` to use it in every project.

### Cursor

`~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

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

`.vscode/mcp.json`. VS Code asks for the key when the server first starts and stores it securely.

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

**Settings → Developer → Edit Config**, then restart Claude Desktop:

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

If a client cannot find `uvx`, use its full path (`which uvx` on macOS and Linux, `where uvx`
on Windows).

### A prompt for your coding agent

> Add the EZXLabs MCP server (`uvx ezxlabs-mcp`) to this client's MCP configuration,
> with the environment variable `EZCAPSOLVER_API_KEY`. Ask me to fill in the key in the
> configuration file myself; do not ask me to paste it into the chat.

## Try it

- "Open https://example.com/login with Playwright MCP, find the CAPTCHA and solve it with
  ezxlabs."
- "Add Cloudflare Turnstile solving to my Go project with the EzCapSolver SDK."
- "My task failed with ERROR_REQUEST_PROXY_MISSING. What should I change?"

## Tools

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

A skill with the same workflow is in [`skills/ezcapsolver`](skills/ezcapsolver/SKILL.md).

## Configuration

Everything is configured with environment variables.

| Variable | Default | Description |
| --- | --- | --- |
| `EZCAPSOLVER_API_KEY` | — | EzCaptcha API key. Required for the solving tools |
| `EZPROXY_API_KEY` | — | EzProxy management API key; enables the proxy tools. Not the same key as the CAPTCHA key |
| `EZXLABS_MCP_TOOLS` | `core,knowledge` (+ `proxy` with an EzProxy key) | Tool groups to enable: `core`, `knowledge`, `proxy` |
| `EZXLABS_MCP_MAX_TASKS` | `100` | Maximum task submissions per session; `0` means unlimited |
| `EZXLABS_MCP_MAX_TASKS_PER_MINUTE` | `20` | Maximum task submissions per minute; `0` means unlimited |
| `EZXLABS_MCP_MAX_CONCURRENCY` | `4` | Maximum tasks in flight at once |
| `EZXLABS_MCP_PROXY` | — | Default proxy for tasks (`use_default_proxy=true`); the agent never sees its credentials |
| `EZXLABS_MCP_EZPROXY_CREDENTIAL` | — | EzProxy credential ID to generate the default task proxy from, instead of `EZXLABS_MCP_PROXY`. Needs `EZPROXY_API_KEY` |
| `EZXLABS_MCP_DOCS_LANG` | `en` | Documentation language: `en` or `zh` |
| `EZXLABS_MCP_LOG_LEVEL` | `WARNING` | Log level; logs go to stderr |

The command also accepts `--transport http --host 127.0.0.1 --port 8000` to serve Streamable HTTP
instead of stdio.

## Security

- Keys are read only from environment variables. They never appear in tool arguments, results
  or logs.
- Proxy passwords and connection strings are masked. Full values and long tokens are written
  only to files you choose, readable by your user only.
- Documentation is fetched from `docs.ezxlabs.com` only, and redirects to other hosts are
  refused.
- Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## Responsible use

Only use EzCapSolver on websites and accounts that you own or are authorized to automate.
Follow each website's terms and the laws that apply to you.

## Development

```bash
uv sync --all-groups
uv run ruff format --check . && uv run ruff check . && uv run mypy ezxlabs_mcp scripts tests
uv run pytest -q
```

The bundled SDK examples come from the SDK repositories checked out next to this one, at their
release tags: `uv run python scripts/sync_examples.py`.

## License

[Apache-2.0](LICENSE)
