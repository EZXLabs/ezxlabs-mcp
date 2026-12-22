/**
 * Reading docs.ezxlabs.com pages as Markdown.
 *
 * Pages are server-rendered HTML of several hundred kilobytes, mostly code
 * samples in six languages and an interactive console. Only the `<article>` is
 * kept, converted to Markdown: the console and the controls are dropped, and of
 * the code sample panes only the default curl one stays, since get_sdk_example
 * serves the SDK code.
 *
 * Offsets and lengths count code points, as the Python version did.
 *
 * @module
 */

import { Parser } from "htmlparser2";
import { toolError } from "./errors.ts";
import { getLogger } from "./logging.ts";
import { urlsplit } from "./urls.ts";

const logger = getLogger("ezxlabs_mcp.docs");

/** The only host pages are read from. */
export const DOCS_HOST = "docs.ezxlabs.com";
/** Origin of the documentation site. */
export const DOCS_ORIGIN = `https://${DOCS_HOST}`;

const CACHE_SECONDS = 3600;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 4_000_000;
const DROPPED_SECTIONS: readonly string[] = ["test this endpoint here"];

const SKIP_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "svg",
  "button",
  "input",
  "select",
  "textarea",
  "form",
  "nav",
  "noscript",
  "template",
  "dialog",
  "figcaption",
  "label",
]);
const SKIP_ROLES: ReadonlySet<string> = new Set(["tablist", "tab", "listbox", "option", "status"]);
const VOID_TAGS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "wbr",
]);
const BLOCK_TAGS: ReadonlySet<string> = new Set([
  "p",
  "div",
  "section",
  "ul",
  "ol",
  "table",
  "details",
  "dl",
  "blockquote",
  "header",
]);
const SITEMAP_LOC = /<loc>\s*([^<\s]+)\s*<\/loc>/g;
const HEADING_TAG = /^h[1-6]$/;

/** A heading and the span of Markdown it covers, in code points. */
export interface Section {
  /** Heading level, 1 to 6. */
  level: number;
  /** Heading text. */
  title: string;
  /** Offset of the heading line. */
  start: number;
  /** Offset where the next heading of the same or a higher level starts. */
  end: number;
}

/** Collapse whitespace runs to one space, as Python's `re.sub(r"\s+", " ", ...)`. */
function collapse(text: string): string {
  return text.replace(/\s+/g, " ");
}

/**
 * Convert the HTML of a documentation article into Markdown.
 *
 * A port of the Python version's `HTMLParser` subclass. htmlparser2 repairs
 * the markup the way a browser does, closing and opening tags on its own;
 * those implied events are ignored so that only the tags written in the page
 * count, which is what Python's tokenizer reports. Text is buffered until the
 * next tag, like `convert_charrefs=True`, so a run of text is handled whole.
 */
class MarkdownBuilder {
  readonly #out: string[] = [];
  readonly #stack: Array<[string, boolean]> = [];
  #skipDepth = 0;
  #preLanguage: string | undefined;
  #preLines: string[] | undefined;
  #heading: [number, string[]] | undefined;
  #row: string[] | undefined;
  #cell: string[] | undefined;
  #headerRow = false;
  #tableHasSeparator = false;
  #listDepth = 0;
  #tableDepth = 0;
  #link: string | undefined;
  #pendingText = "";

  /** Feed a whole HTML document through htmlparser2. */
  feed(html: string): void {
    const parser = new Parser(
      {
        onopentag: (name, attributes, isImplied) => {
          if (isImplied) return;
          this.#flushText();
          this.#startTag(name, attributes);
        },
        onclosetag: (name, isImplied) => {
          if (isImplied) return;
          this.#flushText();
          this.#endTag(name);
        },
        ontext: (data) => {
          this.#pendingText += data;
        },
      },
      { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
    );
    parser.write(html);
    parser.end();
    this.#flushText();
  }

  /** Return the converted document with whitespace tidied up. */
  markdown(): string {
    const text = this.#out.join("").replace(/[ \t]+\n/g, "\n");
    return `${text.replace(/\n{3,}/g, "\n\n").trim()}\n`;
  }

  /** Hand buffered text to the data handler. */
  #flushText(): void {
    if (this.#pendingText === "") return;
    const data = this.#pendingText;
    this.#pendingText = "";
    this.#data(data);
  }

  /** Open an element, deciding whether its whole subtree is skipped. */
  #startTag(tag: string, attributes: Record<string, string>): void {
    const skipped = this.#skipDepth > 0 || isNoise(tag, attributes);
    if (!VOID_TAGS.has(tag)) {
      this.#stack.push([tag, skipped]);
      if (skipped) this.#skipDepth += 1;
    }
    if (!skipped) this.#open(tag, attributes);
  }

  /** Close the innermost open element with this name. */
  #endTag(tag: string): void {
    if (VOID_TAGS.has(tag)) return;
    while (this.#stack.length > 0) {
      const [openTag, skipped] = this.#stack.pop() as [string, boolean];
      if (skipped) this.#skipDepth -= 1;
      else if (this.#skipDepth === 0) this.#close(openTag);
      if (openTag === tag) break;
    }
  }

  /** Route text to the code block, heading, table cell or body being built. */
  #data(data: string): void {
    if (this.#skipDepth) return;
    if (this.#preLines !== undefined) {
      this.#preLines[this.#preLines.length - 1] += data;
      return;
    }
    const text = collapse(data);
    if (this.#tableDepth && this.#cell === undefined && !text.trim()) return;
    if (this.#heading !== undefined) this.#heading[1].push(text);
    else if (this.#cell !== undefined) this.#cell.push(text);
    else this.#out.push(text);
  }

  /** Emit the Markdown that starts an element. */
  #open(tag: string, attributes: Record<string, string>): void {
    if (tag === "pre") {
      this.#preLanguage = attributes["data-language"] ?? "";
      this.#preLines = [""];
    } else if (this.#preLines !== undefined) {
      // expressive-code renders one div per line; start a new line for each.
      const isLine = tag === "div" && (attributes["class"] ?? "").includes("ec-line");
      if (isLine && this.#preLines[this.#preLines.length - 1]) this.#preLines.push("");
    } else if (HEADING_TAG.test(tag)) {
      this.#heading = [Number(tag[1]), []];
    } else if (tag === "summary" || tag === "dt") {
      // Level 0 marks a bold line rather than a heading.
      this.#heading = [0, []];
    } else {
      this.#openBlock(tag, attributes);
    }
  }

  /** The tables, lists and inline markup part of {@link MarkdownBuilder.#open}. */
  #openBlock(tag: string, attributes: Record<string, string>): void {
    if (this.#openTable(tag)) return;
    if (tag === "ul" || tag === "ol") {
      this.#listDepth += 1;
    } else if (tag === "li") {
      this.#out.push(`\n${"  ".repeat(Math.max(this.#listDepth - 1, 0))}- `);
    } else if (tag === "code") {
      // Keep adjacent code spans apart: `a` `b`, not `a``b`.
      this.#emit(this.#lastChar() === "`" ? " `" : "`");
    } else if (tag === "a") {
      this.#link = attributes["href"];
      this.#emit("[");
    } else if (tag === "strong" || tag === "b") {
      this.#emit("**");
    } else if (tag === "br") {
      this.#emit("\n");
    } else if (BLOCK_TAGS.has(tag) && this.#row === undefined) {
      this.#out.push("\n\n");
    }
  }

  /** Start a table, row or cell; return whether `tag` was one of them. */
  #openTable(tag: string): boolean {
    if (tag === "tr") {
      this.#row = [];
      this.#headerRow = false;
    } else if (tag === "td" || tag === "th") {
      this.#cell = [];
      this.#headerRow = this.#headerRow || tag === "th";
    } else if (tag === "table") {
      this.#tableDepth += 1;
      this.#tableHasSeparator = false;
      this.#out.push("\n\n");
    } else {
      return false;
    }
    return true;
  }

  /** Emit the Markdown that ends an element. */
  #close(tag: string): void {
    if (tag === "pre" && this.#preLines !== undefined) {
      const code = this.#preLines
        .map((line) => line.trimEnd())
        .join("\n")
        .replace(/^\n+|\n+$/g, "");
      this.#out.push(`\n\n\`\`\`${this.#preLanguage ?? ""}\n${code}\n\`\`\`\n\n`);
      this.#preLines = undefined;
    } else if (this.#preLines !== undefined) {
      return;
    } else if ((HEADING_TAG.test(tag) || tag === "summary" || tag === "dt") && this.#heading) {
      const [level, parts] = this.#heading;
      const title = collapse(parts.join("")).trim();
      if (title) {
        const marker = level === 0 ? `**${title}**` : `${"#".repeat(level)} ${title}`;
        this.#out.push(`\n\n${marker}\n\n`);
      }
      this.#heading = undefined;
    } else {
      this.#closeBlock(tag);
    }
  }

  /** The tables, lists and inline markup part of {@link MarkdownBuilder.#close}. */
  #closeBlock(tag: string): void {
    if (this.#closeTable(tag)) return;
    if (tag === "ul" || tag === "ol") {
      this.#listDepth = Math.max(this.#listDepth - 1, 0);
      this.#out.push("\n");
    } else if (tag === "code") {
      this.#emit("`");
    } else if (tag === "a") {
      const href = this.#link ?? "";
      const target = href && !href.startsWith("#") ? absoluteLink(href) : "";
      this.#emit(target ? `](${target})` : "]");
      this.#link = undefined;
    } else if (tag === "strong" || tag === "b") {
      this.#emit("**");
    } else if (BLOCK_TAGS.has(tag) && this.#row === undefined) {
      this.#out.push("\n\n");
    }
  }

  /** Finish a cell, row or table; return whether `tag` closed one of them. */
  #closeTable(tag: string): boolean {
    if ((tag === "td" || tag === "th") && this.#cell !== undefined && this.#row !== undefined) {
      this.#row.push(this.#cell.join("").trim().replaceAll("|", "\\|"));
      this.#cell = undefined;
    } else if (tag === "tr" && this.#row !== undefined) {
      this.#out.push(`| ${this.#row.join(" | ")} |\n`);
      if (this.#headerRow && !this.#tableHasSeparator) {
        this.#out.push(`|${" --- |".repeat(this.#row.length)}\n`);
        this.#tableHasSeparator = true;
      }
      this.#row = undefined;
    } else if (tag === "table") {
      this.#tableDepth = Math.max(this.#tableDepth - 1, 0);
      this.#out.push("\n");
    } else {
      return false;
    }
    return true;
  }

  /** Return the last character of whatever is being built. */
  #lastChar(): string {
    const target = this.#target();
    for (let index = target.length - 1; index >= 0; index -= 1) {
      const chunk = target[index];
      if (chunk) return chunk.slice(-1);
    }
    return "";
  }

  /** Return the buffer inline text currently goes to. */
  #target(): string[] {
    if (this.#heading !== undefined) return this.#heading[1];
    if (this.#cell !== undefined) return this.#cell;
    return this.#out;
  }

  /** Append inline markup to whatever is being built. */
  #emit(text: string): void {
    this.#target().push(text);
  }
}

/** Resolve a link against the docs site; a malformed one is kept as written, as urljoin would. */
function absoluteLink(href: string): string {
  try {
    return new URL(href, DOCS_ORIGIN).href;
  } catch {
    return href;
  }
}

/** Return whether an element is a control, a console or a redundant sample. */
function isNoise(tag: string, attributes: Record<string, string>): boolean {
  if (SKIP_TAGS.has(tag) || SKIP_ROLES.has(attributes["role"] ?? "")) return true;
  const classes = attributes["class"] ?? "";
  if (
    "data-response-pane" in attributes ||
    classes.includes("sr-only") ||
    classes.includes("material-symbols")
  ) {
    return true;
  }
  if ("data-sample-pane" in attributes) {
    const keep = attributes["data-language"] === "curl";
    return !(keep && (attributes["data-preset"] ?? "default") === "default");
  }
  return false;
}

/**
 * Convert a documentation page to Markdown, keeping only its article.
 *
 * @param pageHtml - Full HTML of the page.
 * @returns Markdown of the article, or of the whole body when there is no article.
 */
export function htmlToMarkdown(pageHtml: string): string {
  const match = /<article\b[^>]*>([\s\S]*)<\/article>/i.exec(pageHtml);
  const builder = new MarkdownBuilder();
  builder.feed(match?.[1] ?? pageHtml);
  return dropSections(builder.markdown(), DROPPED_SECTIONS);
}

/** Split text into lines with their endings, like Python's `str.splitlines(keepends=True)`. */
function splitLines(text: string): string[] {
  // The separators str.splitlines() recognises, written as escapes.
  const separators = "\\n\\r\\v\\f\\u001c\\u001d\\u001e\\u0085\\u2028\\u2029";
  const pattern = new RegExp(`[^${separators}]*(?:\\r\\n|[${separators}]|$)`, "g");
  return (text.match(pattern) ?? []).filter((line) => line !== "");
}

/** Number of code points in a string. */
export function codePointLength(text: string): number {
  let length = 0;
  for (const _ of text) length += 1;
  return length;
}

/** Slice a string by code point offsets. */
export function codePointSlice(text: string, start: number, end?: number): string {
  return Array.from(text).slice(start, end).join("");
}

/** Return every heading with the span it covers, ignoring code blocks. */
export function splitSections(markdown: string): Section[] {
  const headings: Array<[number, string, number]> = [];
  let offset = 0;
  let inFence = false;
  for (const line of splitLines(markdown)) {
    if (line.startsWith("```")) {
      inFence = !inFence;
    } else if (!inFence) {
      const match = /^(#{1,6}) (.+)/.exec(line);
      if (match) headings.push([(match[1] as string).length, (match[2] as string).trim(), offset]);
    }
    offset += codePointLength(line);
  }
  const total = codePointLength(markdown);
  return headings.map(([level, title, start], index) => {
    const next = headings.slice(index + 1).find(([other]) => other <= level);
    return { level, title, start, end: next === undefined ? total : next[2] };
  });
}

/** Remove the sections whose heading matches one of `titles`. */
function dropSections(markdown: string, titles: readonly string[]): string {
  let result = markdown;
  for (const section of splitSections(markdown).reverse()) {
    if (titles.includes(section.title.toLowerCase())) {
      result = codePointSlice(result, 0, section.start) + codePointSlice(result, section.end);
    }
  }
  return result;
}

/** Fetch and cache documentation pages from docs.ezxlabs.com only. */
export class DocsReader {
  readonly #userAgent: string;
  readonly #timeoutMs: number;
  readonly #cache = new Map<string, [number, string]>();

  /**
   * @param userAgent - User-Agent sent with every request.
   * @param timeoutSeconds - Per-request timeout.
   */
  constructor(userAgent: string, timeoutSeconds = 20) {
    this.#userAgent = userAgent;
    this.#timeoutMs = timeoutSeconds * 1000;
  }

  /** Return a page as Markdown, from the cache when it is fresh. */
  async page(url: string): Promise<string> {
    const cached = this.#fresh(url);
    if (cached !== undefined) return cached;
    const markdown = htmlToMarkdown(await this.#get(url));
    this.#cache.set(url, [now(), markdown]);
    return markdown;
  }

  /** Return the paths of every documentation page, from the cache when fresh. */
  async sitemap(): Promise<string[]> {
    const key = "sitemap";
    const cached = this.#fresh(key);
    if (cached !== undefined) return cached.split("\n");
    const xml = await this.#get(`${DOCS_ORIGIN}/sitemap-0.xml`);
    const paths: string[] = [];
    for (const [, loc] of xml.matchAll(SITEMAP_LOC)) {
      const parts = urlsplit(loc as string);
      if (parts.hostname === DOCS_HOST) paths.push(parts.path.replace(/\/+$/, "") || "/");
    }
    this.#cache.set(key, [now(), paths.join("\n")]);
    return paths;
  }

  /** Nothing to release: fetch keeps no client open. Kept for symmetry with the other clients. */
  async close(): Promise<void> {}

  /** Return a cached value that has not expired. */
  #fresh(key: string): string | undefined {
    const cached = this.#cache.get(key);
    return cached !== undefined && now() - cached[0] < CACHE_SECONDS ? cached[1] : undefined;
  }

  /** GET a docs URL, following redirects only within the docs host. */
  async #get(url: string): Promise<string> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      requireDocsUrl(current);
      let response: Response;
      try {
        response = await fetch(current, {
          redirect: "manual",
          headers: { "User-Agent": this.#userAgent },
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (error) {
        throw toolError("UPSTREAM_UNAVAILABLE", `Could not load ${current}: ${describe(error)}`, {
          retryable: true,
        });
      }
      const location = response.headers.get("location");
      if (isRedirect(response.status) && location !== null) {
        logger.debug(`following a redirect from ${current}`);
        current = new URL(location, current).href;
        continue;
      }
      if (response.status === 404) throw toolError("NOT_FOUND", `${current} does not exist.`);
      if (response.status !== 200) {
        throw toolError("UPSTREAM_UNAVAILABLE", `${current} answered HTTP ${response.status}.`, {
          retryable: true,
        });
      }
      const body = new Uint8Array(await response.arrayBuffer());
      if (body.byteLength > MAX_BYTES) {
        throw toolError("UPSTREAM_UNAVAILABLE", `${current} is unexpectedly large.`);
      }
      return new TextDecoder(charsetOf(response)).decode(body);
    }
    throw toolError("UPSTREAM_UNAVAILABLE", `Too many redirects from ${url}.`);
  }
}

/** Monotonic time in seconds. */
function now(): number {
  return performance.now() / 1000;
}

/** Whether a status is one httpx treats as a redirect. */
function isRedirect(status: number): boolean {
  return [301, 302, 303, 307, 308].includes(status);
}

/** Return the charset a response declares, defaulting to UTF-8. */
function charsetOf(response: Response): string {
  const match = /charset=([^;]+)/i.exec(response.headers.get("content-type") ?? "");
  const charset = match?.[1]?.trim().replace(/^"|"$/g, "") ?? "utf-8";
  try {
    new TextDecoder(charset);
    return charset;
  } catch {
    return "utf-8";
  }
}

/** Describe a failed fetch, including the underlying cause Node keeps separately. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  return cause && cause !== error.message ? `${error.message} (${cause})` : error.message;
}

/**
 * Reject any URL outside https://docs.ezxlabs.com.
 *
 * Checked both the way Python's `urlsplit` reads the URL and the way `fetch`
 * will, so neither reading can lead elsewhere.
 *
 * @throws ToolError when the URL points elsewhere.
 */
export function requireDocsUrl(url: string): void {
  const parts = urlsplit(url);
  let fetched: URL | undefined;
  try {
    fetched = new URL(url);
  } catch {
    fetched = undefined;
  }
  if (
    parts.scheme !== "https" ||
    parts.hostname !== DOCS_HOST ||
    fetched?.protocol !== "https:" ||
    fetched.hostname !== DOCS_HOST
  ) {
    throw toolError("INVALID_PARAMS", `Only ${DOCS_ORIGIN} pages can be read, not ${url}.`);
  }
}

/**
 * Find the sitemap path of a page slug in the requested language.
 *
 * @param slug - Last path segment (`recaptcha-v2`), a longer suffix
 *   (`tutorials/use-developer-appid`) or a full path.
 * @param lang - Preferred language.
 * @param paths - Sitemap paths.
 * @returns The best matching path, or `undefined`.
 */
export function pagePath(
  slug: string,
  lang: "en" | "zh",
  paths: readonly string[],
): string | undefined {
  let wanted = slug
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  if (wanted.startsWith("zh/")) wanted = wanted.slice(3);
  const english = paths.filter((path) => !path.startsWith("/zh/"));
  const match =
    english.find((path) => path.toLowerCase().replace(/^\/+|\/+$/g, "") === wanted) ??
    english.find((path) => path.toLowerCase().endsWith(`/${wanted}`));
  if (match === undefined) return undefined;
  if (lang === "zh" && paths.includes(`/zh${match}`)) return `/zh${match}`;
  return match;
}
