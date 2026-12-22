# EzCapSolver agent guide

How to solve a CAPTCHA with this server, or add CAPTCHA solving to code. Topics: `identify`,
`parameters`, `apply`, `troubleshooting`, `integration` (read them with `get_guide` or the
`ezcapsolver://guide/{topic}` resource).

## Solving a CAPTCHA on a page

1. Identify the CAPTCHA and its task type (topic `identify`).
2. Collect the parameters from the page (topic `parameters`) and check them with
   `get_task_schema(task_type, params)`. Checking is free and nothing is sent.
3. Call `solve_task`. It waits for the result and reports progress. Only successful tasks are
   charged.
4. Use the result in the same page session (topic `apply`), the way `binding_requirements` says:
   same IP, same User-Agent or same TLS fingerprint.
5. Check that the website accepted it. `page_acceptance` is always `"unknown"`: the server only
   knows that a result came back.

If waiting fails, the error carries the `task_id`. Call `get_task_result` with it within 5
minutes instead of creating a new task.

## Writing integration code

See topic `integration`: `get_task_schema` gives the parameters and `get_sdk_example` the
official SDK code in Python, Go, JavaScript/TypeScript, Rust or Java.

## When something fails

Call `explain_error` with the error code, then see topic `troubleshooting`.

## Rules

- Never ask the user to paste an API key, a proxy password or a connection string into the
  chat. Keys live in this server's environment variables; long secrets and tokens can be
  written to a file (`result_file`, `output_file`).
- Do not retry in a loop. The server's guardrails stop repeated submissions; fix the cause first.
- Only use the service on websites and accounts the user owns or is authorized to automate
  (`ezcapsolver://policy/acceptable-use`).
