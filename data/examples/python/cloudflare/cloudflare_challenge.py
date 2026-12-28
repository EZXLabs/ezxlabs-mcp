"""Clear a Cloudflare challenge on a page you fetch, through your own session.

Task type: ``CloudFlareTaskProxyless`` (every step run inside the call)

Needs the ``cf`` extra: ``pip install 'ezcapsolver-py[cf]'``.

Fetch the page through your lkrequest session as the browser the service names,
then hand the session, the address and the page to the call. The cookies it
earns stay in the session, so keep using it for the site.

Docs: https://docs.ezxlabs.com/docs/captcha/api
"""

import asyncio
import os

import lkrequest

from ezcapsolver import AsyncEzCapSolverClient

WEBSITE_URL = "https://example.com/"


async def main() -> None:
    # The TLS fingerprint has to match the Chrome version in the User-Agent the
    # service names (Chrome 157 here). Redirects stay off: the flow reads some
    # of them itself.
    http = lkrequest.Client(
        tls_profile=lkrequest.TlsProfile.chrome_157(),
        h2_profile=lkrequest.H2Profile.chrome_157(),
        protocol_policy=lkrequest.ProtocolPolicy.chrome_conservative(),
    )
    session = http.session(proxy=os.environ.get("EZCAPTCHA_PROXY"), allow_redirects=False)

    try:
        async with AsyncEzCapSolverClient("YOUR_API_KEY") as client:
            browser = await client.cloudflare_browser()
            headers = {
                "sec-ch-ua": browser.sec_ch_ua,
                "sec-ch-ua-mobile": "?0",
                "sec-ch-ua-full-version": browser.sec_ch_ua_full_version,
                "sec-ch-ua-arch": '"x86"',
                "sec-ch-ua-platform": '"Windows"',
                "sec-ch-ua-platform-version": browser.sec_ch_ua_platform_version,
                "sec-ch-ua-model": '""',
                "sec-ch-ua-bitness": '"64"',
                "sec-ch-ua-full-version-list": browser.sec_ch_ua_full_version_list,
                "upgrade-insecure-requests": "1",
                "user-agent": browser.user_agent,
                "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/jxl,"
                "image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7",
                "sec-fetch-site": "none",
                "sec-fetch-mode": "navigate",
                "sec-fetch-user": "?1",
                "sec-fetch-dest": "document",
                "accept-encoding": "gzip, deflate, br, zstd",
                "accept-language": browser.accept_language,
                "priority": "u=0, i",
            }
            # Fetch the target site page
            page = await session.get(
                WEBSITE_URL, headers=headers, header_order=list(headers), timeout=30
            )
            # Solve task challenges
            clearance = await client.solve_cloudflare_challenge(session, WEBSITE_URL, page.text())
            if clearance is None:
                print("Challenge:  none on this page")
            else:
                print(f"Cookies:    {clearance.cookies}")
                print(f"User-Agent: {clearance.browser.user_agent}")
                print(f"Body:       {clearance.body[:100]}")
            print(f"Balance:    {await client.get_balance()}")
    finally:
        session.close()


if __name__ == "__main__":
    asyncio.run(main())
