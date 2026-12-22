# Identify the CAPTCHA

Look at the page's scripts, iframes, widget elements and cookies (a browser MCP can list them),
then confirm with `list_task_types(search=...)`.

| Signal on the page | Family | Task types |
| --- | --- | --- |
| `recaptcha/api.js` (google.com or recaptcha.net), a `.g-recaptcha` element, an `/recaptcha/api2/anchor` iframe | reCAPTCHA v2 | `ReCaptchaV2TaskProxyless` and its variants |
| `recaptcha/enterprise.js`, an `/recaptcha/enterprise/anchor` iframe | reCAPTCHA Enterprise | `ReCaptchaV2EnterpriseTaskProxyless`, `ReCaptchaV3EnterpriseTaskProxyless` |
| `api.js?render=<site key>`, calls to `grecaptcha.execute` without a visible widget | reCAPTCHA v3 | `ReCaptchaV3TaskProxyless` and its variants |
| `hcaptcha.com/1/api.js`, an `.h-captcha` element | hCaptcha | `HCaptcha` |
| `challenges.cloudflare.com/turnstile`, a `.cf-turnstile` element | Cloudflare Turnstile | `CloudFlareTurnstileTask` |
| A "Just a moment..." interstitial, `/cdn-cgi/challenge-platform/` | Cloudflare challenge | `CloudFlare5STask` (needs a proxy) |
| Arkose Labs scripts or iframes (`arkoselabs.com`, `funcaptcha.com`) | FunCaptcha | `FuncaptchaTaskProxyless` |
| `captcha-delivery.com`, a `datadome` cookie | DataDome | `DataDomeTaskProxyless`, `DataDomeTagsTaskProxyless` |
| `_px3` / `_pxvid` cookies, PerimeterX scripts | PerimeterX | `PerimeterX` |
| `reese84`, `_Incapsula_Resource` | Incapsula | `IncapsulaTaskProxyless` |
| `_abck` / `bm_sz` cookies, an Akamai sensor script | Akamai | `AkamaiWEBTaskProxyless`, `AkamaiSBSDTaskProxyless` |
| An image grid to classify | Image classification | `ReCaptchaV2Classification`, `HCaptchaClassification`, `FunCaptchaClassification` |

## Variants

- **S9**: for sites that require a reCAPTCHA token scoring at least 0.9.
- **Enterprise**: for reCAPTCHA Enterprise widgets.
- **S**: reCAPTCHA v2 carrying the `s` parameter.

The docs explain each family: `get_docs("recaptcha-v2")`, `get_docs("identify-recaptcha-version")`.
