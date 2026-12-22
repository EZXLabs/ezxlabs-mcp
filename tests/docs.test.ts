import { afterEach, expect, it, vi } from "vitest";
import {
  codePointSlice,
  DocsReader,
  htmlToMarkdown,
  pagePath,
  requireDocsUrl,
  splitSections,
} from "../src/docs.ts";
import { ToolError } from "../src/errors.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import { PAGE, SITEMAP } from "./fixtures/docs-page.ts";
import { call, errorOf, FakeFetch, structured, text, withClient } from "./helpers.ts";

const DOCS = "https://docs.ezxlabs.com";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps the article and drops the controls", () => {
  const markdown = htmlToMarkdown(PAGE);

  expect(markdown.startsWith("# ReCaptcha v2 Task API")).toBe(true);
  for (const noise of [
    "Site menu",
    "Try it",
    "tune",
    "chevron_right",
    "window.track",
    "response pane",
  ]) {
    expect(markdown).not.toContain(noise);
  }
  expect(markdown).toContain("[createTask](https://docs.ezxlabs.com/docs/captcha/api/create-task)");
});

it("converts tables, code and details", () => {
  const markdown = htmlToMarkdown(PAGE);

  expect(markdown).toContain("| Name | Type |\n| --- | --- |\n| `websiteURL` | string |");
  expect(markdown).toContain("`type` `websiteKey`");
  expect(markdown).toContain("**ReCaptchaV2TaskProxyless**");
  expect(markdown).toContain('```json\n{\n  "a": 1\n}\n```');
});

it("keeps only the default curl sample", () => {
  const markdown = htmlToMarkdown(PAGE);

  expect(markdown).toContain("curl https://example.com");
  expect(markdown).not.toContain("import ezcapsolver");
  expect(markdown).not.toContain("curl s9");
});

it("removes the interactive console section", () => {
  const markdown = htmlToMarkdown(PAGE);

  expect(markdown).not.toContain("Test this endpoint here");
  expect(markdown).not.toContain("Interactive console text");
  expect(markdown).toContain("## Code sample");
});

it("ignores code blocks when splitting sections", () => {
  const markdown = "# Title\n\n## One\ntext\n```\n# not a heading\n```\n### Sub\n## Two\nend\n";

  const sections = splitSections(markdown);

  expect(sections.map((item) => [item.level, item.title])).toEqual([
    [1, "Title"],
    [2, "One"],
    [3, "Sub"],
    [2, "Two"],
  ]);
  const one = sections[1];
  expect(one).toBeDefined();
  const body = codePointSlice(markdown, one?.start ?? 0, one?.end);
  expect(body.startsWith("## One")).toBe(true);
  expect(body).not.toContain("## Two");
});

it("counts offsets in code points", () => {
  const markdown = "# 😀 Emoji\n\n# Next\n";

  const [first, second] = splitSections(markdown);

  // UTF-16 would count the emoji twice and put the second heading at 12.
  expect(second?.start).toBe(11);
  expect(first?.end).toBe(11);
  expect(codePointSlice(markdown, second?.start ?? 0)).toBe("# Next\n");
});

it("resolves page paths", () => {
  const paths = [
    "/docs/captcha/api/recaptcha-v2",
    "/zh/docs/captcha/api/recaptcha-v2",
    "/docs/proxy",
  ];

  expect(pagePath("recaptcha-v2", "en", paths)).toBe("/docs/captcha/api/recaptcha-v2");
  expect(pagePath("recaptcha-v2", "zh", paths)).toBe("/zh/docs/captcha/api/recaptcha-v2");
  expect(pagePath("proxy", "zh", paths)).toBe("/docs/proxy");
  expect(pagePath("captcha/api/recaptcha-v2", "en", paths)).toBe("/docs/captcha/api/recaptcha-v2");
  expect(pagePath("nothing", "en", paths)).toBeUndefined();
});

it("caches pages and filters the sitemap", async () => {
  const fake = new FakeFetch()
    .on("GET", `${DOCS}/sitemap-0.xml`, text(SITEMAP))
    .on("GET", `${DOCS}/docs/captcha/api/recaptcha-v2`, text(PAGE));
  vi.stubGlobal("fetch", fake.fetch);
  const reader = new DocsReader("test-agent");

  const paths = await reader.sitemap();
  const first = await reader.page(`${DOCS}/docs/captcha/api/recaptcha-v2`);
  const second = await reader.page(`${DOCS}/docs/captcha/api/recaptcha-v2`);

  expect(paths).not.toContain("/docs/evil");
  expect(paths).toContain("/docs/proxy");
  expect(first).toBe(second);
  const pageCalls = fake.callsTo("GET", `${DOCS}/docs/captcha/api/recaptcha-v2`);
  expect(pageCalls).toHaveLength(1);
  expect(pageCalls[0]?.headers.get("user-agent")).toBe("test-agent");
});

it("follows redirects only within the docs host", async () => {
  const fake = new FakeFetch()
    .on(
      "GET",
      `${DOCS}/docs/old`,
      new Response(null, { status: 301, headers: { location: "/docs/captcha/api" } }),
    )
    .on("GET", `${DOCS}/docs/captcha/api`, text(PAGE))
    .on(
      "GET",
      `${DOCS}/docs/leak`,
      new Response(null, { status: 302, headers: { location: "https://evil.example.com/x" } }),
    )
    .on("GET", "https://evil.example.com/x", text("evil"));
  vi.stubGlobal("fetch", fake.fetch);
  const reader = new DocsReader("test-agent");

  expect(await reader.page(`${DOCS}/docs/old`)).toContain("ReCaptcha v2");
  await expect(reader.page(`${DOCS}/docs/leak`)).rejects.toThrow("Only https://docs.ezxlabs.com");

  expect(fake.callsTo("GET", "https://evil.example.com/x")).toHaveLength(0);
});

it("reports a missing page as NOT_FOUND", async () => {
  const fake = new FakeFetch().on("GET", `${DOCS}/docs/gone`, new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fake.fetch);
  const reader = new DocsReader("test-agent");

  const failure = reader.page(`${DOCS}/docs/gone`);

  await expect(failure).rejects.toBeInstanceOf(ToolError);
  await expect(failure).rejects.toThrow("NOT_FOUND");
});

it.each([
  "http://docs.ezxlabs.com/docs",
  "https://evil.example.com/docs",
  "https://docs.ezxlabs.com@evil.com/",
  "https://docs.ezxlabs.com\\@evil.com/",
  "https://docs.ezxlabs.com.evil.com/",
])("rejects %s outside the docs site", (url) => {
  expect(() => requireDocsUrl(url)).toThrow("Only https://docs.ezxlabs.com");
});

it("accepts docs URLs with a port or mixed case", () => {
  requireDocsUrl("https://Docs.EZXLabs.com:443/docs/captcha/api");
});

it("serves pages, sections and errors through get_docs", async () => {
  const fake = new FakeFetch()
    .on("GET", `${DOCS}/sitemap-0.xml`, text(SITEMAP))
    .on("GET", `${DOCS}/docs/captcha/api/recaptcha-v2`, text(PAGE));
  vi.stubGlobal("fetch", fake.fetch);

  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const listing = structured(await call(client, "get_docs"));
    const byType = structured(await call(client, "get_docs", { page: "ReCaptchaV2TaskProxyless" }));
    const section = structured(
      await call(client, "get_docs", { page: "recaptcha-v2", section: "body", limit: 500 }),
    );
    const badSection = errorOf(
      await call(client, "get_docs", { page: "recaptcha-v2", section: "nope" }),
    );
    const foreign = errorOf(
      await call(client, "get_docs", { page: "https://evil.example.com/docs" }),
    );
    const noPage = errorOf(await call(client, "get_docs", { page: "HCaptchaClassification" }));

    expect(listing["pages"]).toContainEqual({ page: "proxy", url: `${DOCS}/docs/proxy` });
    expect(byType["title"]).toBe("ReCaptcha v2 Task API");
    expect(String(section["content"]).startsWith("## Body parameters")).toBe(true);
    expect(badSection["code"]).toBe("NOT_FOUND");
    expect(foreign["code"]).toBe("INVALID_PARAMS");
    expect(noPage["code"]).toBe("NOT_FOUND");
  });
});

it("paginates long pages in get_docs", async () => {
  const paragraphs = Array.from(
    { length: 80 },
    (_, index) => `<p>Paragraph ${index} ${"x".repeat(40)}</p>`,
  ).join("");
  const longPage = `<article><h1>Long page</h1>${paragraphs}</article>`;
  const fake = new FakeFetch()
    .on("GET", `${DOCS}/sitemap-0.xml`, text(SITEMAP))
    .on("GET", `${DOCS}/docs/captcha/api/recaptcha-v2`, text(longPage));
  vi.stubGlobal("fetch", fake.fetch);

  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const first = structured(await call(client, "get_docs", { page: "recaptcha-v2", limit: 500 }));
    const rest = structured(
      await call(client, "get_docs", {
        page: "recaptcha-v2",
        limit: 500,
        offset: (first["next_offset"] as number | null) ?? 0,
      }),
    );

    const markdown = htmlToMarkdown(longPage);
    expect(first["total_chars"]).toBe(markdown.length);
    expect(markdown.length).toBeGreaterThan(1000);
    expect(first["next_offset"]).toBe(500);
    expect(`${first["content"]}${rest["content"]}`).toBe(markdown.slice(0, 1000));
  });
});
