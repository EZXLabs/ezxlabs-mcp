---
name: ezcapsolver
description: Solve CAPTCHAs (reCAPTCHA v2/v3/Enterprise, hCaptcha, Cloudflare Turnstile and challenge, FunCaptcha, DataDome, PerimeterX, Incapsula, Akamai) with the EzCaptcha API, or add CAPTCHA solving to code with the official EzCapSolver SDKs. Use when a page shows a CAPTCHA during browser automation, or when the user asks to integrate a CAPTCHA solver.
---

# EzCapSolver

Solve CAPTCHAs through the EzCaptcha API with the `ezxlabs` MCP server, or write
integration code with the official SDKs (Python, Go, JavaScript/TypeScript, Rust, Java).

## With the MCP server

1. `list_task_types` and `get_guide("identify")` to choose the task type.
2. `get_task_schema(task_type)` for the parameters; read them from the page, then check them with
   `get_task_schema(task_type, params)`. Checking is free.
3. `solve_task(task_type, params)`. Only successful tasks are charged. If waiting fails, use
   `get_task_result(task_id)` instead of creating a new task.
4. Apply the result in the same session (`get_guide("apply")`), following `binding_requirements`.
5. Check that the website accepted it: `page_acceptance` is always `"unknown"`.
6. On any error, `explain_error(code)`; for code, `get_sdk_example(language, task_type)`.

## Without the MCP server

Install it in the client with `npx -y ezxlabs-mcp` and the `EZCAPSOLVER_API_KEY` environment
variable, or use the SDK directly:

| Language | Install |
| --- | --- |
| Python | `pip install ezcapsolver-py` |
| Go | `go get github.com/EZXLabs/ezcapsolver-go` |
| JavaScript / TypeScript | `npm install ezcapsolver-js` |
| Rust | `cargo add ezcapsolver-rs` |
| Java | Maven `com.ezxlabs:ezcapsolver-java` |

API reference: https://docs.ezxlabs.com/docs/captcha/api

## Rules

- Never ask the user to paste an API key, a proxy password or a connection string into the
  chat; keys belong in environment variables.
- Do not retry in a loop; fix the cause first.
- Only use the service on websites and accounts the user owns or is authorized to automate.
