/**
 * Facts about the task types that the SDK's types do not carry.
 *
 * Field names, types, optionality and descriptions come from ezcapsolver-js
 * through `data/catalog.json`, which `scripts/generate-catalog.ts` builds from
 * the SDK's declarations. What TypeScript types cannot express lives here: the
 * family and documentation page of each type, how its result must be used, a
 * one-line summary, which numbers are integers, and the defaults the service
 * applies. The values match the Python version of this server.
 *
 * @module
 */

/** Hand-written facts about one task type. */
export interface TaskMeta {
  /** CAPTCHA family the type belongs to. */
  family: string;
  /** Slug of the API reference page, if there is one. */
  docSlug: string | null;
  /** One-line description used in listings. */
  summary: string;
  /** Whether the type is left out of listings by default. */
  hidden?: boolean;
  /** Follow-up requests must come from the IP used while solving. */
  sameIp?: boolean;
  /** Follow-up requests must use a matching TLS fingerprint. */
  sameTlsFingerprint?: boolean;
  /** Extra guidance for using this type. */
  note?: string;
}

const RECAPTCHA_V2 = { family: "reCAPTCHA v2", docSlug: "recaptcha-v2" } as const;
const RECAPTCHA_V3 = { family: "reCAPTCHA v3", docSlug: "recaptcha-v3" } as const;

/** Facts per task type, keyed by the wire name. */
export const TASK_META: Readonly<Record<string, TaskMeta>> = {
  ReCaptchaV2TaskProxyless: { ...RECAPTCHA_V2, summary: "ReCaptcha V2, proxyless." },
  ReCaptchaV2TaskProxylessS9: {
    ...RECAPTCHA_V2,
    summary: "ReCaptcha V2 high-score S9, proxyless.",
  },
  ReCaptchaV2STaskProxyless: {
    ...RECAPTCHA_V2,
    summary: "ReCaptcha V2 carrying the `s` parameter, proxyless.",
  },
  ReCaptchaV2EnterpriseTaskProxyless: {
    ...RECAPTCHA_V2,
    summary: "ReCaptcha V2 Enterprise, proxyless.",
  },
  ReCaptchaV2SEnterpriseTaskProxyless: {
    ...RECAPTCHA_V2,
    summary: "ReCaptcha V2 Enterprise carrying the `s` parameter, proxyless.",
  },
  ReCaptchaV2Classification: {
    family: "reCAPTCHA v2 image classification",
    docSlug: "recaptcha-v2-classification",
    summary: "ReCaptcha V2 image classification.",
  },
  ReCaptchaV3TaskProxyless: { ...RECAPTCHA_V3, summary: "ReCaptcha V3, proxyless." },
  ReCaptchaV3TaskProxylessS9: {
    ...RECAPTCHA_V3,
    summary: "ReCaptcha V3 high-score S9, proxyless.",
  },
  ReCaptchaV3EnterpriseTaskProxyless: {
    ...RECAPTCHA_V3,
    summary: "ReCaptcha V3 Enterprise, proxyless.",
  },
  ReCaptchaV3EnterpriseTaskProxylessS9: {
    ...RECAPTCHA_V3,
    summary: "ReCaptcha V3 Enterprise high-score S9, proxyless.",
  },
  FuncaptchaTaskProxyless: {
    family: "FunCaptcha",
    docSlug: "funcaptcha",
    summary: "FunCaptcha, proxyless.",
    note: "The proxy uses the FUN format protocol://host:port:username:password.",
  },
  FunCaptchaClassification: {
    family: "FunCaptcha image classification",
    docSlug: "funcaptcha-classification",
    summary: "FunCaptcha image classification.",
  },
  HCaptcha: { family: "hCaptcha", docSlug: "hcaptcha", summary: "HCaptcha." },
  HCaptchaClassification: {
    family: "hCaptcha image classification",
    docSlug: null,
    summary: "HCaptcha image classification.",
  },
  PerimeterX: { family: "PerimeterX", docSlug: "perimeterx", summary: "PerimeterX." },
  AkamaiWEBTaskProxyless: {
    family: "Akamai",
    docSlug: "akamai-web",
    summary: "Akamai Web, proxyless.",
  },
  AkamaiSBSDTaskProxyless: {
    family: "Akamai",
    docSlug: "akamai-sbsd",
    summary: "Akamai SBSD, proxyless.",
  },
  IncapsulaTaskProxyless: {
    family: "Incapsula",
    docSlug: "incapsula",
    summary: "Incapsula Reese84, proxyless.",
  },
  DataDomeTaskProxyless: {
    family: "DataDome",
    docSlug: "datadome",
    summary: "DataDome challenge, proxyless.",
  },
  DataDomeTagsTaskProxyless: {
    family: "DataDome",
    docSlug: "datadome",
    summary: "DataDome tags, proxyless.",
  },
  CloudFlareTurnstileTask: {
    family: "Cloudflare Turnstile",
    docSlug: "turnstile",
    summary: "Cloudflare Turnstile.",
  },
  CloudFlare5STask: {
    family: "Cloudflare challenge",
    docSlug: "cloudflare-5s",
    summary: "Cloudflare five-second challenge.",
    sameIp: true,
    sameTlsFingerprint: true,
    note:
      "The clearance cookies are tied to the solving environment: send follow-up " +
      "requests through the same proxy, with the returned headers.",
  },
  CloudFlareTaskProxyless: {
    family: "Cloudflare challenge",
    docSlug: null,
    summary: "Cloudflare, proxyless and in steps (`CloudFlareTaskProxyless`).",
    hidden: true,
    note:
      "Multi-step protocol driven by the SDK's Cloudflare workflow; not meant to be " +
      "called directly.",
  },
  TlsTask: {
    family: "TLS fingerprint forwarding",
    docSlug: "tls-forward",
    summary: "Forward one HTTP request through the worker's TLS fingerprint.",
  },
};

/**
 * Fields whose numbers must be whole, as `TaskType.wire`.
 *
 * TypeScript has a single `number` type, so the generator cannot tell these
 * apart from fractional ones by itself.
 */
export const INTEGER_FIELDS: ReadonlySet<string> = new Set([
  "AkamaiWEBTaskProxyless.index",
  "CloudFlareTaskProxyless.step",
  "DataDomeTagsTaskProxyless.bpc",
  "ReCaptchaV2Classification.size",
]);

/**
 * Defaults to advertise, as `TaskType.wire` or `TaskType.wire.nested`.
 *
 * Some are values the SDK fills in itself because the service requires them;
 * the rest are defaults the service applies, which the SDK only documents.
 * A test checks that whatever the SDK sends agrees with this table.
 */
export const FIELD_DEFAULTS: Readonly<Record<string, unknown>> = {
  "AkamaiWEBTaskProxyless.index": 0,
  "AkamaiWEBTaskProxyless.abck": "",
  "AkamaiWEBTaskProxyless.bmsz": "",
  "AkamaiWEBTaskProxyless.script_base64": "",
  "AkamaiWEBTaskProxyless.encodeData": "",
  "CloudFlareTaskProxyless.jsd_page.params_t": "",
  "CloudFlareTaskProxyless.jsd_page.params_api": false,
  "DataDomeTagsTaskProxyless.jstype": "ch",
  "DataDomeTagsTaskProxyless.cid": "",
  "DataDomeTagsTaskProxyless.bpc": 1,
  "DataDomeTaskProxyless.step": "1",
  "DataDomeTaskProxyless.image": "",
  "FuncaptchaTaskProxyless.cn": false,
  "PerimeterX.invisible": false,
  "TlsTask.method": "GET",
  "TlsTask.body_raw": false,
  "ReCaptchaV2TaskProxyless.isInvisible": false,
  "ReCaptchaV2TaskProxylessS9.isInvisible": false,
  "ReCaptchaV2STaskProxyless.isInvisible": false,
  "ReCaptchaV2EnterpriseTaskProxyless.isInvisible": false,
  "ReCaptchaV2SEnterpriseTaskProxyless.isInvisible": false,
  "ReCaptchaV2Classification.size": 4,
  "ReCaptchaV3TaskProxyless.isInvisible": true,
  "ReCaptchaV3TaskProxylessS9.isInvisible": true,
  "ReCaptchaV3EnterpriseTaskProxyless.isInvisible": true,
  "ReCaptchaV3EnterpriseTaskProxylessS9.isInvisible": true,
};

/** Fields that carry credentials and must never be echoed back. */
export const SECRET_FIELDS: ReadonlySet<string> = new Set(["proxy"]);

/**
 * Python attribute names that do not follow from the wire name by snake_casing.
 *
 * Agents trained on the Python SDK sometimes write its attribute names; the
 * parameter check recognises them and suggests the wire name.
 */
export const ATTRIBUTE_ALIASES: Readonly<Record<string, string>> = {
  funcaptchaApiJSSubdomain: "api_js_subdomain",
  rqdata: "rq_data",
};
