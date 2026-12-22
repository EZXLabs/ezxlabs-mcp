/** A trimmed-down documentation page and sitemap, shaped like docs.ezxlabs.com. */

// expressive-code puts one div per line inside <pre>, with no whitespace between them.
const JSON_LINES =
  '<div class="ec-line">{</div><div class="ec-line">  "a": 1</div><div class="ec-line">}</div>';

export const PAGE = `
<html><body><nav>Site menu</nav>
<article>
  <h1>ReCaptcha v2 Task API</h1>
  <button>Try it</button>
  <p>Solves <a href="/docs/captcha/api/create-task">createTask</a> requests.
     <span class="material-symbols-outlined">tune</span></p>
  <h2>Body parameters</h2>
  <table>
    <tr><th>Name</th><th>Type</th></tr>
    <tr>
      <td><code>websiteURL</code></td>
      <td><div>string</div></td>
    </tr>
  </table>
  <p>Required: <code>type</code><code>websiteKey</code></p>
  <details><summary><span class="material-symbols-outlined">chevron_right</span>
    ReCaptchaV2TaskProxyless</summary>
    <pre data-language="json"><code>${JSON_LINES}</code></pre>
  </details>
  <h2>Test this endpoint here</h2>
  <p>Interactive console text</p>
  <div data-response-pane="1">response pane</div>
  <h2>Code sample</h2>
  <div data-sample-pane data-language="curl" data-mode="http" data-preset="default">
    <pre data-language="bash"><code><div class="ec-line">curl https://example.com</div></code></pre>
  </div>
  <div data-sample-pane data-language="python" data-mode="sdk" data-preset="default">
    <pre data-language="python"><code><div class="ec-line">import ezcapsolver</div></code></pre>
  </div>
  <div data-sample-pane data-language="curl" data-mode="http" data-preset="S9">
    <pre data-language="bash"><code><div class="ec-line">curl s9</div></code></pre>
  </div>
  <script>window.track()</script>
</article></body></html>
`;

export const SITEMAP = `<?xml version="1.0"?><urlset>
<url><loc>https://docs.ezxlabs.com/docs/captcha/api</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v2</loc></url>
<url><loc>https://docs.ezxlabs.com/zh/docs/captcha/api/recaptcha-v2</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/captcha/api/hcaptcha</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/captcha/tutorials/use-developer-appid</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/proxy</loc></url>
<url><loc>https://elsewhere.example.com/docs/evil</loc></url>
</urlset>`;
