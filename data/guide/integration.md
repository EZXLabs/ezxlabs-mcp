# Add CAPTCHA solving to code

1. `get_task_schema(task_type)` for the parameters. The schema uses the API's field names; each
   SDK uses its own idiomatic names, which the examples show.
2. Optionally try the parameters once with `solve_task`.
3. `get_sdk_example(language, task_type)` for the official example and the install command.
   Languages: python, go, javascript (TypeScript), rust, java.
4. Read the API key from the `EZCAPSOLVER_API_KEY` environment variable or a secret store; never
   hard-code it.
5. Handle errors: the SDKs raise typed errors. See
   `get_sdk_example(language, topic="logging_and_errors")`.
6. For many tasks at once, see `get_sdk_example(language, topic="concurrency")`.

## Whole challenges in one call

The Python and JavaScript SDKs can run a whole challenge in one call. The code sends the requests
to the site itself, with Chrome's TLS fingerprint, so no proxy is required. Get the examples with
`get_sdk_example(language, topic=...)`:

- `cloudflare_challenge`: a Cloudflare "Just a moment..." page, or a page with its JSD script.
- `cloudflare_turnstile_challenge`: the token of a standalone Turnstile.
- `datadome_challenge`: the `datadome` cookie of a page behind DataDome.

For Cloudflare:

- Choose the TLS profile by the Chrome version in the User-Agent the service names. After the
  error `Cloudflare_UA_NOT_SUPPORTED`, ask for the browser again and open a new session.
- The cookies only work in the session that earned them. When the challenge is cleared, request
  the page again through that session, with the same headers.
