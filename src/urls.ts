/**
 * URL splitting that behaves like Python's `urllib.parse.urlsplit`.
 *
 * The checks of the Python version were written against `urlsplit`, which
 * splits a string without repairing it. `new URL()` normalises instead: it
 * turns `http:/x` into a URL with a host and backslashes into slashes. Where a
 * check must say what the Python version said, it uses this port.
 *
 * @module
 */

/** The parts of a URL, as `urlsplit` returns them. */
export interface SplitUrl {
  scheme: string;
  netloc: string;
  path: string;
  query: string;
  fragment: string;
  /** Host of `netloc`, lowercased, without user info, port or IPv6 brackets. */
  hostname: string | undefined;
}

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

/** Split a URL into its parts like Python's `urlsplit`. */
export function urlsplit(url: string): SplitUrl {
  // Drop leading C0 controls and spaces, and tabs and newlines anywhere.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: urlsplit strips C0 controls, as WHATWG does.
  let rest = url.replace(/^[\u0000- ]+/, "").replace(/[\t\r\n]/g, "");
  let scheme = "";
  const colon = rest.indexOf(":");
  if (colon > 0 && SCHEME.test(rest.slice(0, colon))) {
    scheme = rest.slice(0, colon).toLowerCase();
    rest = rest.slice(colon + 1);
  }
  let netloc = "";
  if (rest.startsWith("//")) {
    const end = rest.slice(2).search(/[/?#]/);
    netloc = end === -1 ? rest.slice(2) : rest.slice(2, 2 + end);
    rest = end === -1 ? "" : rest.slice(2 + end);
  }
  let fragment = "";
  const hash = rest.indexOf("#");
  if (hash !== -1) {
    fragment = rest.slice(hash + 1);
    rest = rest.slice(0, hash);
  }
  let query = "";
  const question = rest.indexOf("?");
  if (question !== -1) {
    query = rest.slice(question + 1);
    rest = rest.slice(0, question);
  }
  return { scheme, netloc, path: rest, query, fragment, hostname: hostnameOf(netloc) };
}

/** Return the host of a network location the way `SplitResult.hostname` does. */
function hostnameOf(netloc: string): string | undefined {
  const host = netloc.slice(netloc.lastIndexOf("@") + 1);
  let name: string;
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    name = end === -1 ? host.slice(1) : host.slice(1, end);
  } else {
    const portColon = host.indexOf(":");
    name = portColon === -1 ? host : host.slice(0, portColon);
  }
  return name === "" ? undefined : name.toLowerCase();
}
