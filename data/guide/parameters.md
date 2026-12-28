# Find the parameters

Start with `get_task_schema(task_type)`: it lists the exact field names, which ones are
required, and what each one means. Then read the values from the page and check them with
`get_task_schema(task_type, params)` before calling `solve_task`.

## reCAPTCHA

- `websiteURL`: the full URL of the page that shows the widget.
- `websiteKey`: the `data-sitekey` attribute of the `.g-recaptcha` element, or the `k` query
  parameter of the anchor iframe URL.
- `isInvisible`: `true` when the widget is invisible (`data-size="invisible"`, or `size=invisible`
  in the anchor URL).
- `pageAction` (v3): the action the page passes to `grecaptcha.execute(siteKey, {action: ...})`.
- `s` and `sa`: only when the page provides them.

Tutorials: `get_docs("find-recaptcha-parameters")` and `get_docs("identify-recaptcha-version")`.

## hCaptcha

- `websiteKey`: the `data-sitekey` attribute of the `.h-captcha` element, or the `sitekey` in the
  hCaptcha iframe URL.

## Cloudflare Turnstile

- `websiteKey`: the `data-sitekey` attribute of the `.cf-turnstile` element, or the `sitekey`
  passed to `turnstile.render`.

## FunCaptcha

- `websiteKey`: the Arkose public key (often in the script or iframe URL).
- `funcaptchaApiJSSubdomain` and `data`: only when the page uses a custom API host or passes a
  data blob.

## Cloudflare challenge

- `websiteURL` and a proxy, which is required. Use `use_default_proxy=true` when the server has
  one configured, so the proxy password never appears in the chat.
- Without a proxy, Python or JavaScript code can clear the challenge itself: see "Whole
  challenges in one call" in topic `integration`.

## DataDome, PerimeterX, Incapsula, Akamai, TLS forwarding

These take values captured from the site's own requests, scripts or cookies. Read each field's
description in `get_task_schema` and the docs page (`get_docs(task_type)`).
