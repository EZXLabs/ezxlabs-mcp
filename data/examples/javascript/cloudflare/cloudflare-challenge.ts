/**
 * Clear a Cloudflare challenge on a page you fetch, through your own session.
 *
 * Task type: `CloudFlareTaskProxyless`, every step run inside the call.
 *
 * Fetch the page through your lkrequest-js session as the browser the service
 * names, then hand the session, the address and the page to the call. A
 * challenge page or a JSD page is told apart from the page itself. The cookies
 * the call earns stay in the session, so keep using it for the site.
 *
 * Needs the optional `lkrequest-js` package: `npm install lkrequest-js`.
 *
 * Run: EZCAPTCHA_PROXY=http://user:pass@host:port \
 *   node --experimental-strip-types examples/cloudflare/cloudflare-challenge.ts
 * (Node 23.6 and later need no flag.)
 */

import { EzCapSolverClient } from "ezcapsolver-js";
import { cloudflareBrowser, solveCloudflareChallenge } from "ezcapsolver-js/ext";
import { Client } from "lkrequest-js";

const WEBSITE_URL = "https://example.com/";

// The TLS fingerprint has to match the Chrome version in the User-Agent the
// service names (Chrome 157 here). Redirects stay off: the flow reads some of
// them itself.
const browserClient = new Client({ preset: "chrome_157" });
const proxy = process.env["EZCAPTCHA_PROXY"];
const session = browserClient.session({ redirect: "manual", ...(proxy ? { proxy } : {}) });

const client = new EzCapSolverClient({ clientKey: "YOUR_API_KEY" });
// The client keeps the browser step 1 names, for every call made with it.
const browser = await cloudflareBrowser(client);
const headers: Array<[string, string]> = [
  ["sec-ch-ua", browser.secChUa],
  ["sec-ch-ua-mobile", "?0"],
  ["sec-ch-ua-full-version", browser.secChUaFullVersion],
  ["sec-ch-ua-arch", '"x86"'],
  ["sec-ch-ua-platform", '"Windows"'],
  ["sec-ch-ua-platform-version", browser.secChUaPlatformVersion],
  ["sec-ch-ua-model", '""'],
  ["sec-ch-ua-bitness", '"64"'],
  ["sec-ch-ua-full-version-list", browser.secChUaFullVersionList],
  ["upgrade-insecure-requests", "1"],
  ["user-agent", browser.userAgent],
  [
    "accept",
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,image/avif,image/webp," +
      "image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
  ],
  ["sec-fetch-site", "none"],
  ["sec-fetch-mode", "navigate"],
  ["sec-fetch-user", "?1"],
  ["sec-fetch-dest", "document"],
  ["accept-encoding", "gzip, deflate, br, zstd"],
  ["accept-language", browser.acceptLanguage],
  ["priority", "u=0, i"],
];
// Fetch the target site page, sending the headers in this order: a Chrome
// preset would otherwise reorder them.
const page = await session.get(WEBSITE_URL, {
  headers,
  headerOrder: headers.map(([name]) => name),
  timeout: 30_000,
});
const html = await page.text();

// Solve task challenges
const clearance = await solveCloudflareChallenge(client, session, WEBSITE_URL, html);
if (clearance === undefined) {
  console.log("Challenge:  none on this page");
} else {
  console.log(`Cookies:    ${JSON.stringify(clearance.cookies)}`);
  console.log(`User-Agent: ${clearance.browser.userAgent}`);
  console.log(`Body:       ${clearance.body.slice(0, 100)}`);
}
console.log(`Balance:    ${await client.getBalance()}`);
session.close();
