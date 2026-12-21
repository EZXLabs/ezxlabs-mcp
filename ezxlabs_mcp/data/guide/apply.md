# Use the result

- Use the result right away, in the same session that will submit it: tokens expire within
  minutes and many are single-use.
- Follow `binding_requirements`:
  - `same_user_agent`: send the User-Agent the result came with (fields such as `user_agent`,
    `ua` or the returned headers) on the follow-up requests;
  - `same_ip`: send the follow-up requests through the same proxy;
  - `same_tls_fingerprint`: use a client with a matching TLS fingerprint.
- When a token is long, pass `result_file` to `solve_task` and read the token from the file in
  the code or script that uses it, instead of copying it through the chat.

## Tokens: reCAPTCHA, hCaptcha, Turnstile, FunCaptcha

Put the token where the page expects it, then trigger the widget callback or submit the form.
A browser MCP can do this with a short JavaScript snippet (evaluate).

- reCAPTCHA v2: the `textarea[name="g-recaptcha-response"]` of the widget. If the widget element
  has a `data-callback` attribute, call that function with the token.
- reCAPTCHA v3: the page sends the token in its own request. Find where (a form field or the
  request body) and put the token there.
- hCaptcha: `textarea[name="h-captcha-response"]`; call the `data-callback` function if present.
- Turnstile: `input[name="cf-turnstile-response"]`; call the `data-callback` function if present.
- FunCaptcha: the hidden verification token field the page submits.

## Cookies, headers and payloads: Cloudflare challenge, DataDome, PerimeterX, Incapsula, Akamai

These results are cookies, headers or a request payload. Set the cookies in the browser or the
HTTP client, with the same proxy and User-Agent when the binding requirements say so, and repeat
the request. When the result describes a request to send, follow the result fields documented by
`get_task_schema`.

## Check acceptance

Submit and check the website's response: the next page loads, the status is not an error, and
the challenge does not come back. Until then `page_acceptance` stays `"unknown"`.
