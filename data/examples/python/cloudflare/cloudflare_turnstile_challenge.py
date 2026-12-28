"""Get the token of a standalone Cloudflare Turnstile challenge, through your own session.

Task type: ``CloudFlareTaskProxyless`` (every step run inside the call)

Needs the ``cf`` extra: ``pip install 'ezcapsolver-py[cf]'``.

The service never visits the site, and the SDK does not open sessions. You
build the lkrequest client and session, the client with the TLS fingerprint of
the browser the service names, the session through ``EZCAPTCHA_PROXY`` when it
is set and with redirects off. The call loads and works through the widget on
Cloudflare with it. Submit the token with the same browser's headers.

Docs: https://docs.ezxlabs.com/docs/captcha/api
"""

import asyncio
import os

import lkrequest

from ezcapsolver import AsyncEzCapSolverClient


async def main() -> None:
    # Your own lkrequest client. Its fingerprint has to match the Chrome version
    # in the User-Agent the service names: Chrome 157 here.
    http = lkrequest.Client(
        tls_profile=lkrequest.TlsProfile.chrome_157(),
        h2_profile=lkrequest.H2Profile.chrome_157(),
        protocol_policy=lkrequest.ProtocolPolicy.chrome_conservative(),
    )
    # Redirects stay off, as the workflows expect.
    session = http.session(proxy=os.environ.get("EZCAPTCHA_PROXY"), allow_redirects=False)
    try:
        async with AsyncEzCapSolverClient("YOUR_API_KEY") as client:
            token = await client.solve_cloudflare_turnstile_challenge(
                session,
                "https://example.com/login",
                "0x4AAAAAAA...",
                # Leave action and cdata out when the widget sets none; they go
                # out as empty strings.
                action="login",
            )
            print(f"Token:      {token.token[:64]}...")
            print(f"User-Agent: {token.browser.user_agent}")
            print(f"Balance:    {await client.get_balance()}")
    finally:
        session.close()


if __name__ == "__main__":
    asyncio.run(main())
