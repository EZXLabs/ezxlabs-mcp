/**
 * Get the token of a standalone Cloudflare Turnstile challenge, through your
 * own session.
 *
 * Task type: `CloudFlareTaskProxyless`, every step run inside the call.
 *
 * The service never visits the site, and the SDK does not open sessions. You
 * build the lkrequest-js client and session: the client with the TLS
 * fingerprint of the browser the service names, the session through
 * EZCAPTCHA_PROXY when it is set and with redirects off. The call loads and
 * works through the widget on Cloudflare with it. Submit the token with the
 * same browser's headers.
 *
 * Needs the optional `lkrequest-js` package: `npm install lkrequest-js`.
 *
 * Run: node --experimental-strip-types examples/cloudflare/cloudflare-turnstile-challenge.ts
 * (Node 23.6 and later need no flag.)
 */

import { EzCapSolverClient } from "ezcapsolver-js";
import { solveCloudflareTurnstileChallenge } from "ezcapsolver-js/ext";
import { Client } from "lkrequest-js";

// Your own lkrequest-js client. Its fingerprint has to match the Chrome
// version in the User-Agent the service names: Chrome 157 here.
const browserClient = new Client({ preset: "chrome_157" });
// Redirects stay off, as the workflows expect.
const proxy = process.env["EZCAPTCHA_PROXY"];
const session = browserClient.session({ redirect: "manual", ...(proxy ? { proxy } : {}) });

const client = new EzCapSolverClient({ clientKey: "YOUR_API_KEY" });
// The client keeps what steps 1 and 10 name, for every call made with it.
const { token, browser } = await solveCloudflareTurnstileChallenge(
  client,
  session,
  "https://example.com/login",
  "0x4AAAAAAA...",
  // The widget's action and cdata; leave out one it does not set.
  { action: "login" },
);
console.log(`Token:      ${token.slice(0, 64)}...`);
console.log(`User-Agent: ${browser.userAgent}`);
console.log(`Balance:    ${await client.getBalance()}`);
session.close();
