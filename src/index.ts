import { NativeModules, Platform } from "react-native";

export type PendingDynamicLink = {
  appUrl?: string;
  destinationUrl?: string;
  fallbackUrl?: string;
  clickId?: string;
  isDeferred?: boolean;
  matchType?: string;
  outcome?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  shortUrl?: string;
  // Phase 1 (G2): added in 1.1.0. Absent on native payloads from older bridges.
  utmTerm?: string | null;
  utmContent?: string | null;
  utmId?: string | null;
  /** Always present after normalization; `false` when the native payload omits it. */
  isFirstOpen: boolean;
  // Phase 1 (G1)
  deepLinkValue?: string | null;
  /** Always present after normalization; `{}` when the native payload omits it. */
  params: Record<string, string>;
  // Reserved for probabilistic matching; `null` unless the native SDK supplies it.
  matchConfidence?: number | null;
};

/** Rejection code used when a 1.1.0 method is called on a native Dashlink SDK older than 1.1.0. */
export const NATIVE_VERSION_TOO_OLD = "native_version_too_old";

// ---------------------------------------------------------------------------
// Phase 2 (G3): diagnostics. Spec v3.1 section 5.
// ---------------------------------------------------------------------------

/**
 * SDK diagnostic logging verbosity. Logging is `"none"` (off) by default.
 * `enableLogging()` without a level turns on `"debug"`.
 */
export type LogLevel = "none" | "error" | "info" | "debug";

/** Outcome of a single `validateIntegration()` check (same values as native Android/iOS). */
export type CheckStatus = "PASS" | "WARN" | "FAIL" | "INFO";

/** Stable cross-platform check identifiers reported by `validateIntegration()`. */
export type ValidationCheckId =
  | "key.present"
  | "hosts.set"
  | "manifest.intentFilter"
  | "domain.verified"
  | "entitlement.associatedDomains"
  | "association.file"
  | "server.key"
  | "server.features"
  | "network";

export type ValidationCheck = {
  id: string;
  status: CheckStatus;
  message: string;
  /** One-line remedy; `null` when the check passed. */
  fix: string | null;
};

export type ValidationReport = {
  /** `true` if and only if no check has status `"FAIL"`. */
  passed: boolean;
  checks: ValidationCheck[];
};

/** Receives every Dashlink log line while logging is enabled. */
export type LogHandler = (level: LogLevel, message: string) => void;

type RawLink = Record<string, unknown> | null | undefined;

type NativeSdk = {
  configure(apiKey: string): Promise<void>;
  setDynamicLinkHosts(hosts: string[]): Promise<void>;
  getDynamicLink(): Promise<RawLink>;
  handleUniversalLink(url: string): Promise<RawLink>;
  getFirstLink?(): Promise<RawLink>;
  getLatestLink?(): Promise<RawLink>;
  clearStoredLinks?(): Promise<void>;
  setProbabilisticMatchingEnabled?(enabled: boolean): Promise<void>;
  isProbabilisticMatchingEnabled?(): Promise<boolean>;
  // G3 bridge methods (implemented by this package's native module on both platforms).
  enableLogging?(level: string): Promise<void>;
  validateIntegration?(): Promise<unknown>;
};

const Native: NativeSdk | undefined = NativeModules.Dashlink;

function requireNative(): NativeSdk {
  if (!Native) {
    throw new Error(
      `Dashlink native module is not linked (${Platform.OS}). Rebuild the app after adding @dashlink-ai/react-native.`
    );
  }
  return Native;
}

function nativeVersionTooOld(method: string): Error & { code: string } {
  const error = new Error(
    `Dashlink.${method}() requires the native Dashlink SDK 1.1.0 or newer. Update the native Dashlink dependency.`
  ) as Error & { code: string };
  error.code = NATIVE_VERSION_TOO_OLD;
  return error;
}

/**
 * Call a 1.1.0 bridge method. An older bridge that does not export the method
 * rejects with `native_version_too_old` instead of throwing a TypeError.
 */
function callNewMethod<T>(method: keyof NativeSdk, args: unknown[] = []): Promise<T> {
  let native: NativeSdk;
  try {
    native = requireNative();
  } catch (e) {
    return Promise.reject(e);
  }
  const fn = native[method];
  if (typeof fn !== "function") {
    return Promise.reject(nativeVersionTooOld(String(method)));
  }
  try {
    return Promise.resolve((fn as (...a: unknown[]) => Promise<T>).apply(native, args));
  } catch (e) {
    return Promise.reject(e);
  }
}

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function normalizeParams(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v === "string") {
      // defineProperty so keys such as "__proto__" stay plain own entries.
      Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
    }
  }
  return out;
}

function normalizeConfidence(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Normalize a native link payload. Payloads from older native bridges (without
 * the G1/G2 fields) get `isFirstOpen = false`, `params = {}` and `null` for the
 * new optional fields. Existing fields are passed through unchanged, and string
 * values (including Unicode and emoji) are never altered.
 */
export function normalizePendingDynamicLink(raw: RawLink): PendingDynamicLink | null {
  if (raw === null || raw === undefined) return null;
  const link = { ...(raw as Record<string, unknown>) } as Record<string, unknown>;
  link.utmTerm = optionalString(raw.utmTerm) ?? null;
  link.utmContent = optionalString(raw.utmContent) ?? null;
  link.utmId = optionalString(raw.utmId) ?? null;
  link.isFirstOpen = raw.isFirstOpen === true;
  link.deepLinkValue = optionalString(raw.deepLinkValue) ?? null;
  link.params = normalizeParams(raw.params);
  link.matchConfidence = normalizeConfidence(raw.matchConfidence);
  return link as PendingDynamicLink;
}

async function normalizeResult(p: Promise<RawLink>): Promise<PendingDynamicLink | null> {
  return normalizePendingDynamicLink(await p);
}

// --- G3 logger (JS side) -----------------------------------------------------

const LOG_LEVELS: readonly LogLevel[] = ["none", "error", "info", "debug"];
const LEVEL_RANK: Record<LogLevel, number> = { none: 0, error: 1, info: 2, debug: 3 };
const KEY_PREFIX = "dlk_sdk_";

let logLevel: LogLevel = "none";
let logHandler: LogHandler | null = null;

/**
 * Mask an API key for logs: `dlk_sdk_<first4>...`. Values without the
 * `dlk_sdk_` prefix, or with 4 or fewer characters after it, become `<redacted>`.
 */
export function maskApiKey(apiKey: unknown): string {
  const trimmed = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!trimmed.startsWith(KEY_PREFIX)) return "<redacted>";
  const suffix = trimmed.slice(KEY_PREFIX.length);
  if (suffix.length <= 4) return "<redacted>";
  return `${KEY_PREFIX}${suffix.slice(0, 4)}...`;
}

/** Keep only `scheme://host/path`; query, fragment and user info are dropped. */
export function sanitizeUrl(url: unknown): string {
  if (typeof url !== "string" || url.length === 0) return "<none>";
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/.exec(url.trim());
  if (!m) return "<invalid url>";
  const hostPort = m[2].includes("@") ? m[2].slice(m[2].lastIndexOf("@") + 1) : m[2];
  return `${m[1].toLowerCase()}://${hostPort}${m[3]}`;
}

function consoleSink(level: LogLevel, line: string): void {
  const c = console as unknown as Record<string, ((...a: unknown[]) => void) | undefined>;
  const fn = level === "error" ? c.error : level === "info" ? c.info : c.debug ?? c.log;
  (fn ?? c.log)?.call(console, line);
}

/**
 * Deliver one line to the app's log handler on a later macrotask, inside
 * try/catch, so a handler that throws, rejects or blocks never crashes the SDK
 * or delays the resolve call that produced the line (AC-G3-7).
 */
function deliverToHandler(level: LogLevel, line: string): void {
  const handler = logHandler;
  if (!handler) return;
  setTimeout(() => {
    try {
      const result = (handler as (l: LogLevel, m: string) => unknown)(level, line);
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // Swallow app log handler errors (AC-G3-7).
    }
  }, 0);
}

function log(level: Exclude<LogLevel, "none">, message: string): void {
  const current = logLevel;
  if (current === "none" || LEVEL_RANK[level] > LEVEL_RANK[current]) return;
  const line = `Dashlink: ${message}`;
  try {
    consoleSink(level, line);
  } catch {
    // Never let console output break SDK calls.
  }
  deliverToHandler(level, line);
}

function errorMessage(e: unknown): string {
  if (e && typeof e === "object") {
    const anyE = e as { code?: unknown; message?: unknown };
    const code = typeof anyE.code === "string" ? anyE.code : undefined;
    const msg = typeof anyE.message === "string" ? anyE.message : undefined;
    return [code, msg].filter(Boolean).join(" ") || "error";
  }
  return String(e);
}

function deferredPath(link: PendingDynamicLink | null): string {
  if (!link) return "none";
  if (link.isDeferred !== true) return "direct";
  return typeof link.matchType === "string" && link.matchType ? link.matchType : "deferred";
}

function logResolveFinish(method: string, link: PendingDynamicLink | null): void {
  log(
    "info",
    `${method} finish: outcome=${link?.outcome ?? (link ? "unknown" : "none")} ` +
      `match_type=${link?.matchType ?? "none"} click_id=${link?.clickId ?? "none"}`
  );
  if (link) {
    log("debug", `${method} deferred path chosen: ${deferredPath(link)} isFirstOpen=${link.isFirstOpen}`);
  }
}

async function loggedResolve(
  method: "getDynamicLink" | "handleUniversalLink",
  target: string,
  run: () => Promise<RawLink>
): Promise<PendingDynamicLink | null> {
  log("debug", `${method} start${target}`);
  let raw: RawLink;
  try {
    raw = await run();
  } catch (e) {
    log("error", `${method} finish: error=${errorMessage(e)}`);
    throw e;
  }
  const link = normalizePendingDynamicLink(raw);
  logResolveFinish(method, link);
  return link;
}

function parseLogLevel(level: unknown, enabled: unknown): LogLevel {
  if (level === undefined || level === null) {
    return enabled === false ? "none" : "debug";
  }
  if (typeof level === "boolean") return level ? "debug" : "none";
  if (typeof level === "string") {
    const lower = level.toLowerCase() as LogLevel;
    if (LOG_LEVELS.includes(lower)) return lower;
  }
  throw new TypeError(`Dashlink.enableLogging(): level must be one of ${LOG_LEVELS.join(", ")}`);
}

// --- G3 report normalization -------------------------------------------------

const CHECK_STATUSES: readonly CheckStatus[] = ["PASS", "WARN", "FAIL", "INFO"];

/**
 * Normalize a native validation report. `passed` is recomputed as "no check is
 * FAIL" so it is consistent on every platform. Unknown statuses become `WARN`.
 */
export function normalizeValidationReport(raw: unknown): ValidationReport {
  const source = raw && typeof raw === "object" ? (raw as { checks?: unknown }) : {};
  const list = Array.isArray(source.checks) ? source.checks : [];
  const checks: ValidationCheck[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const c = item as Record<string, unknown>;
    if (typeof c.id !== "string") continue;
    const upper = typeof c.status === "string" ? (c.status.toUpperCase() as CheckStatus) : "WARN";
    checks.push({
      id: c.id,
      status: CHECK_STATUSES.includes(upper) ? upper : "WARN",
      message: typeof c.message === "string" ? c.message : "",
      fix: typeof c.fix === "string" ? c.fix : null,
    });
  }
  return { passed: !checks.some((c) => c.status === "FAIL"), checks };
}

// ---------------------------------------------------------------------------
// Phase 2 (G4): in-app link creation. Spec v3.1 section 6.
// ---------------------------------------------------------------------------

/** Stable error codes carried by `DashlinkError.code` for `createLink()` and `setApiBaseUrl()`. */
export const DashlinkErrorCodes = {
  /** 401: the SDK key is missing, invalid, expired or revoked, or no `dlk_sdk_` key is configured. */
  unauthorized: "unauthorized",
  /** 403 `scope_missing`: the SDK key is not enabled for link creation. */
  scopeMissing: "scope_missing",
  /** 403 `sdk_create_disabled`: the organization kill switch is on. */
  sdkCreateDisabled: "sdk_create_disabled",
  /** 403 `key_owner_invalid`: the key creator is no longer an active member of the organization. */
  keyOwnerInvalid: "key_owner_invalid",
  /** 402 `quota_exceeded`: the plan's dynamic link quota is exhausted. */
  quotaExceeded: "quota_exceeded",
  /** 429 `rate_limited` or `daily_cap_exceeded` (see `retryAfterSeconds`). */
  rateLimited: "rate_limited",
  /** 422 `invalid_destination`. */
  invalidDestination: "invalid_destination",
  /** 422 `domain_not_allowed`: the destination host is not allow-listed. */
  domainNotAllowed: "domain_not_allowed",
  /** 422 `allow_list_empty`: the organization has no allowed destination hosts. */
  allowListEmpty: "allow_list_empty",
  /** 422 `template_not_found`. */
  templateNotFound: "template_not_found",
  /** 422 `back_half_taken`. */
  backHalfTaken: "back_half_taken",
  /** Offline, timeout or connection failure after the native retries. */
  network: "network",
  /** Any other server error, e.g. 403 `subscription_required`. See `serverCode`. */
  apiError: "api_error",
  /** The native SDK or bridge does not provide this method yet (AC-X-1). */
  nativeVersionTooOld: "native_version_too_old",
  /** A local argument was rejected before any request (e.g. `setApiBaseUrl` URL). */
  invalidArgument: "invalid_argument",
} as const;

export type DashlinkErrorCode = (typeof DashlinkErrorCodes)[keyof typeof DashlinkErrorCodes];

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.values(DashlinkErrorCodes));

/** Clean fallback message for any HTTP 429 (including a proxy HTML page without `Retry-After`). */
export const RATE_LIMIT_FALLBACK_MESSAGE = "Rate limit exceeded. Try again later.";

/** Typed error that `createLink()` and `setApiBaseUrl()` reject with. */
export class DashlinkError extends Error {
  /** One of the `DashlinkErrorCodes` values. */
  readonly code: DashlinkErrorCode;
  /** Seconds from the `Retry-After` header, for `rate_limited`. `undefined` when absent or not an integer. */
  readonly retryAfterSeconds?: number;
  /** HTTP status returned by the server, when known. */
  readonly statusCode?: number;
  /** Server `error.code` from the `{"error":{"code","message"}}` envelope, e.g. `subscription_required`. */
  readonly serverCode?: string;

  constructor(
    code: DashlinkErrorCode,
    message: string,
    details: { retryAfterSeconds?: number; statusCode?: number; serverCode?: string } = {}
  ) {
    super(message);
    this.name = "DashlinkError";
    this.code = code;
    if (details.retryAfterSeconds !== undefined) this.retryAfterSeconds = details.retryAfterSeconds;
    if (details.statusCode !== undefined) this.statusCode = details.statusCode;
    if (details.serverCode !== undefined) this.serverCode = details.serverCode;
    Object.setPrototypeOf(this, DashlinkError.prototype);
  }

  get isRateLimited(): boolean {
    return this.code === DashlinkErrorCodes.rateLimited;
  }
}

/** UTM parameters for `CreateLinkOptions.utm`. */
export type CreateLinkUtm = {
  source?: string;
  medium?: string;
  campaign?: string;
  term?: string;
  content?: string;
};

/** Options for `Dashlink.createLink()` (spec v3.1 section 6, `POST /api/v1/sdk/create_link`). */
export type CreateLinkOptions = {
  /** https web fallback destination. When omitted/blank the template's destination is used. */
  destinationUrl: string;
  /** Dynamic link template id; the organization's default template when omitted. */
  templateId?: string;
  deepLinkValue?: string;
  /** Custom string key-values (deep link data, G1 limits). */
  params?: Record<string, string>;
  utm?: CreateLinkUtm;
  /** Optional custom back-half. */
  backHalf?: string;
  title?: string;
  /** Optional dedupe key; a match within 24 h returns the existing link with `reused: true`. */
  dedupeKey?: string;
  expiresInSeconds?: number;
};

/** Result of a successful `Dashlink.createLink()` call. */
export type CreatedLink = {
  /** The short Dynamic Link URL, e.g. `https://yourbrand.dshl.in/Ab12Cd`. */
  url: string;
  backHalf: string;
  domain: string;
  /** `true` when the server returned an existing link (24 h dedupe or an `Idempotency-Key` replay). */
  reused: boolean;
};

/** Arguments sent to the native bridges (camelCase, same keys as the Flutter plugin). */
export type CreateLinkBridgeArgs = {
  destinationUrl: string;
  templateId?: string;
  deepLinkValue?: string;
  params?: Record<string, string>;
  utm?: Record<string, string>;
  backHalf?: string;
  title?: string;
  dedupeKey?: string;
  expiresInSeconds?: number;
};

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Serialize `CreateLinkOptions` into the bridge arguments. Null, undefined and
 * empty optional values are omitted so template defaults apply. The native SDK
 * turns these into the snake_case JSON body (`destination_url`, `template_id`,
 * `deep_link_value`, `params`, `utm`, `back_half`, `title`, `dedupe_key`,
 * `expires_in_seconds`).
 */
export function serializeCreateLinkOptions(options: CreateLinkOptions): CreateLinkBridgeArgs {
  const o = (options ?? {}) as Record<string, unknown>;
  const out: CreateLinkBridgeArgs = {
    destinationUrl: typeof o.destinationUrl === "string" ? o.destinationUrl : "",
  };
  const templateId = nonEmptyString(o.templateId);
  if (templateId !== undefined) out.templateId = templateId;
  const deepLinkValue = nonEmptyString(o.deepLinkValue);
  if (deepLinkValue !== undefined) out.deepLinkValue = deepLinkValue;
  if (o.params && typeof o.params === "object" && !Array.isArray(o.params)) {
    const params: Record<string, string> = {};
    let count = 0;
    for (const key of Object.keys(o.params as Record<string, unknown>)) {
      const v = (o.params as Record<string, unknown>)[key];
      if (typeof v === "string") {
        Object.defineProperty(params, key, { value: v, enumerable: true, writable: true, configurable: true });
        count++;
      }
    }
    if (count > 0) out.params = params;
  }
  if (o.utm && typeof o.utm === "object") {
    const utm: Record<string, string> = {};
    let count = 0;
    for (const key of ["source", "medium", "campaign", "term", "content"]) {
      const v = nonEmptyString((o.utm as Record<string, unknown>)[key]);
      if (v !== undefined) {
        utm[key] = v;
        count++;
      }
    }
    if (count > 0) out.utm = utm;
  }
  for (const key of ["backHalf", "title", "dedupeKey"] as const) {
    const v = nonEmptyString(o[key]);
    if (v !== undefined) out[key] = v;
  }
  if (typeof o.expiresInSeconds === "number" && Number.isFinite(o.expiresInSeconds)) {
    out.expiresInSeconds = o.expiresInSeconds;
  }
  return out;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

function looksLikeHtml(message: string): boolean {
  return /<\s*(!doctype|html|head|body|title|h1|div|p)\b/i.test(message);
}

type NativeRejection = {
  code?: unknown;
  message?: unknown;
  userInfo?: unknown;
  statusCode?: unknown;
  serverCode?: unknown;
  retryAfterSeconds?: unknown;
};

/**
 * Map a native bridge rejection to a typed `DashlinkError`.
 *
 * Native details (`userInfo`) may carry `statusCode`, `serverCode` and
 * `retryAfterSeconds`. Any HTTP 429, `rate_limited` or `daily_cap_exceeded`
 * becomes `rate_limited`; an HTML or empty message is replaced by
 * `RATE_LIMIT_FALLBACK_MESSAGE`, so a proxy HTML page is never surfaced.
 */
export function toDashlinkError(e: unknown, method: string): DashlinkError {
  if (e instanceof DashlinkError) return e;
  const raw: NativeRejection = e && typeof e === "object" ? (e as NativeRejection) : {};
  const info: Record<string, unknown> =
    raw.userInfo && typeof raw.userInfo === "object" ? (raw.userInfo as Record<string, unknown>) : {};
  const nativeCode = typeof raw.code === "string" ? raw.code : undefined;
  let message = typeof raw.message === "string" ? raw.message : typeof e === "string" ? e : "";
  const statusCode = asFiniteNumber(info.statusCode ?? raw.statusCode);
  let serverCode = nonEmptyString(info.serverCode ?? raw.serverCode);
  const retryAfterRaw = asFiniteNumber(info.retryAfterSeconds ?? raw.retryAfterSeconds);
  const retryAfterSeconds =
    retryAfterRaw !== undefined && Number.isInteger(retryAfterRaw) && retryAfterRaw >= 0 ? retryAfterRaw : undefined;

  let code: DashlinkErrorCode;
  if (nativeCode === "rate_limited" || nativeCode === "daily_cap_exceeded" || statusCode === 429) {
    code = "rate_limited";
    if (serverCode === undefined && nativeCode === "daily_cap_exceeded") serverCode = "daily_cap_exceeded";
  } else if (nativeCode === "not_configured") {
    // iOS reports an unconfigured SDK as `unauthorized`; keep both platforms aligned.
    code = "unauthorized";
    serverCode = serverCode ?? "not_configured";
  } else if (nativeCode !== undefined && KNOWN_CODES.has(nativeCode)) {
    code = nativeCode as DashlinkErrorCode;
  } else if (nativeCode === undefined && statusCode === 401) {
    code = "unauthorized";
  } else if (nativeCode === undefined && statusCode === 402) {
    code = "quota_exceeded";
  } else {
    code = "api_error";
    if (serverCode === undefined && nativeCode !== undefined) serverCode = nativeCode;
  }

  if (code === "rate_limited") {
    if (message.trim().length === 0 || looksLikeHtml(message)) message = RATE_LIMIT_FALLBACK_MESSAGE;
  } else if (looksLikeHtml(message)) {
    message = `Dashlink.${method}() failed${statusCode !== undefined ? ` (HTTP ${statusCode})` : ""}.`;
  }
  if (message.length === 0) message = `Dashlink.${method}() failed (${code}).`;

  return new DashlinkError(code, message, {
    statusCode,
    serverCode,
    retryAfterSeconds: code === "rate_limited" ? retryAfterSeconds : undefined,
  });
}

function normalizeCreatedLink(raw: unknown): CreatedLink {
  const m = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const truthy = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";
  return {
    url: typeof m.url === "string" ? m.url : m.url != null ? String(m.url) : "",
    backHalf: typeof m.backHalf === "string" ? m.backHalf : "",
    domain: typeof m.domain === "string" ? m.domain : "",
    reused: truthy(m.reused),
  };
}

/** Normalize `setApiBaseUrl` input; returns `null` when it is not an absolute http(s) URL. */
export function normalizeApiBaseUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim().replace(/\/+$/, "");
  const m = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?$/i.exec(trimmed);
  if (!m || m[2].length === 0) return null;
  return trimmed;
}

type NativeG4 = {
  createLink?(options: CreateLinkBridgeArgs): Promise<unknown>;
  setApiBaseUrl?(url: string): Promise<void>;
};

function g4NativeTooOld(method: string): DashlinkError {
  return new DashlinkError(
    "native_version_too_old",
    `Dashlink.${method}() requires a native Dashlink SDK with the G4 createLink API. Update the native Dashlink dependency.`
  );
}

const G4 = {
  /**
   * Creates a Dynamic Link from the app with a create-enabled SDK key
   * (`sdk_create_enabled`). Resolves with the created (or reused) link.
   *
   * The native SDK sends `POST {apiBaseUrl}/api/v1/sdk/create_link` with the configured
   * `dlk_sdk_` key, generates one `Idempotency-Key` (UUID) per call and reuses it on its at
   * most two retries (1 s, then 3 s backoff) of transport errors and 5xx responses.
   *
   * Rejects with a `DashlinkError` whose `code` is one of `unauthorized`, `scope_missing`,
   * `sdk_create_disabled`, `key_owner_invalid`, `quota_exceeded`, `rate_limited` (see
   * `retryAfterSeconds`; also used for `daily_cap_exceeded` and any HTTP 429),
   * `invalid_destination`, `domain_not_allowed`, `allow_list_empty`, `template_not_found`,
   * `back_half_taken`, `network`, `api_error` (e.g. `subscription_required`, see `serverCode`),
   * or `native_version_too_old` when the bridge or the native SDK lacks the G4 API (AC-X-1).
   */
  createLink(options: CreateLinkOptions): Promise<CreatedLink> {
    let native: NativeSdk & NativeG4;
    try {
      native = requireNative() as NativeSdk & NativeG4;
    } catch (e) {
      return Promise.reject(e);
    }
    if (typeof native.createLink !== "function") {
      return Promise.reject(g4NativeTooOld("createLink"));
    }
    const args = serializeCreateLinkOptions(options);
    log("debug", "createLink start");
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(native.createLink(args));
    } catch (e) {
      p = Promise.reject(e);
    }
    return p.then(
      (raw) => {
        const link = normalizeCreatedLink(raw);
        log("info", `createLink finish: url=${sanitizeUrl(link.url)} reused=${link.reused}`);
        return link;
      },
      (e) => {
        const err = toDashlinkError(e, "createLink");
        log("error", `createLink finish: error=${err.code}${err.statusCode !== undefined ? ` status=${err.statusCode}` : ""}`);
        throw err;
      }
    );
  },

  /**
   * Overrides the API base URL used by `createLink()` (default `https://api.dashlink.ai`).
   * Testing and staging only, e.g. `setApiBaseUrl("https://stagingapi.dashlink.ai")`.
   * Rejects with `invalid_argument` when `url` is not an absolute http(s) URL, or
   * `native_version_too_old` when the bridge or native SDK lacks the G4 API (AC-X-1).
   */
  setApiBaseUrl(url: string): Promise<void> {
    const normalized = normalizeApiBaseUrl(url);
    if (normalized === null) {
      return Promise.reject(
        new DashlinkError("invalid_argument", `setApiBaseUrl needs an absolute http(s) URL, got "${String(url)}"`)
      );
    }
    let native: NativeSdk & NativeG4;
    try {
      native = requireNative() as NativeSdk & NativeG4;
    } catch (e) {
      return Promise.reject(e);
    }
    if (typeof native.setApiBaseUrl !== "function") {
      return Promise.reject(g4NativeTooOld("setApiBaseUrl"));
    }
    let p: Promise<void>;
    try {
      p = Promise.resolve(native.setApiBaseUrl(normalized));
    } catch (e) {
      p = Promise.reject(e);
    }
    return p.then(
      () => undefined,
      (e) => {
        throw toDashlinkError(e, "setApiBaseUrl");
      }
    );
  },
};

export const Dashlink = {
  sdkVersion: "1.1.0" as const,
  configure(apiKey: string): Promise<void> {
    let p: Promise<void>;
    try {
      p = requireNative().configure(apiKey);
    } catch (e) {
      return Promise.reject(e);
    }
    return p.then(
      () => {
        log("info", `configure: key=${maskApiKey(apiKey)}`);
      },
      (e) => {
        log("error", `configure: failed key=${maskApiKey(apiKey)} error=${errorMessage(e)}`);
        throw e;
      }
    );
  },
  /**
   * Hosts the SDK may treat as Dynamic Link domains. Required. An empty list
   * lets any https URL with a back-half through.
   */
  setDynamicLinkHosts(hosts: string[]): Promise<void> {
    let p: Promise<void>;
    try {
      p = requireNative().setDynamicLinkHosts(hosts);
    } catch (e) {
      return Promise.reject(e);
    }
    return p.then(() => {
      const list = Array.isArray(hosts) ? hosts.filter((h) => typeof h === "string") : [];
      log("info", `hosts set: count=${list.length} hosts=${list.map((h) => sanitizeUrl(h.includes("://") ? h : `https://${h}`)).join(",")}`);
    });
  },
  getDynamicLink(): Promise<PendingDynamicLink | null> {
    return loggedResolve("getDynamicLink", "", () => requireNative().getDynamicLink());
  },
  handleUniversalLink(url: string): Promise<PendingDynamicLink | null> {
    return loggedResolve("handleUniversalLink", ` url=${sanitizeUrl(url)}`, () =>
      requireNative().handleUniversalLink(url)
    );
  },
  /**
   * The first non-null link resolved on this install (stored locally by the
   * native SDK), or `null`. Requires native Dashlink SDK >= 1.1.0; otherwise
   * rejects with `native_version_too_old`.
   */
  getFirstLink(): Promise<PendingDynamicLink | null> {
    return callNewMethod<RawLink>("getFirstLink").then(normalizePendingDynamicLink);
  },
  /**
   * The most recent non-null link resolved on this install, or `null`.
   * Requires native Dashlink SDK >= 1.1.0.
   */
  getLatestLink(): Promise<PendingDynamicLink | null> {
    return callNewMethod<RawLink>("getLatestLink").then(normalizePendingDynamicLink);
  },
  /**
   * Clear the locally stored first and latest links. Requires native Dashlink SDK >= 1.1.0.
   */
  clearStoredLinks(): Promise<void> {
    return callNewMethod<void>("clearStoredLinks").then(() => undefined);
  },
  /**
   * Enable or disable the first-open probabilistic matching signals on Android
   * (default on). No-op on iOS, where probabilistic matching is not built.
   * Requires native Dashlink SDK >= 1.1.0.
   */
  setProbabilisticMatchingEnabled(enabled: boolean): Promise<void> {
    return callNewMethod<void>("setProbabilisticMatchingEnabled", [enabled === true]).then(() => undefined);
  },
  /**
   * Whether the first-open probabilistic matching signals are enabled
   * (Android default `true`; always `false` on iOS). Requires native Dashlink SDK >= 1.1.0.
   */
  isProbabilisticMatchingEnabled(): Promise<boolean> {
    return callNewMethod<boolean>("isProbabilisticMatchingEnabled").then((v) => v === true);
  },

  // --- Phase 2 (G3) ----------------------------------------------------------

  /**
   * Turn SDK diagnostic logging on or off. Off (`"none"`) by default.
   * `enableLogging()` or `enableLogging("debug")` enables DEBUG; `enableLogging(false)`
   * or `enableLogging("none")` turns it off. Also accepts `true` (DEBUG).
   * Rejects with `native_version_too_old` when the native bridge lacks G3, or when the
   * native Dashlink SDK behind the bridge is older than 1.1.0 (AC-X-1).
   * Lines are written to the Metro console and, through the native bridge, to
   * Logcat / os_log with tag `Dashlink`. API keys are always masked.
   */
  enableLogging(level?: LogLevel | boolean): Promise<void> {
    let next: LogLevel;
    try {
      next = parseLogLevel(level, level);
    } catch (e) {
      return Promise.reject(e);
    }
    let native: NativeSdk;
    try {
      native = requireNative();
    } catch (e) {
      return Promise.reject(e);
    }
    if (typeof native.enableLogging !== "function") {
      // Older bridge without the G3 logging hook: same code as validateIntegration (AC-X-1).
      // The level is left unchanged.
      return Promise.reject(nativeVersionTooOld("enableLogging"));
    }
    const enable = native.enableLogging;
    return (async () => {
      // The bridge may reject with native_version_too_old when the native SDK behind it
      // is too old. Only change the level once the bridge accepted the call.
      await enable(next);
      logLevel = next;
    })();
  },

  /**
   * Register (or clear with `null`) a callback that receives every Dashlink log
   * line while logging is enabled. The callback runs asynchronously; exceptions
   * it throws are swallowed and it never delays resolve (AC-G3-7).
   */
  setLogHandler(handler: LogHandler | null): void {
    logHandler = typeof handler === "function" ? handler : null;
  },

  /**
   * Debug-only integration check (API key, hosts, App Links / Universal Links
   * association, server key status, network). Never publishes analytics.
   * Resolves with `{ passed, checks }`; `passed` is `true` when no check is `FAIL`.
   */
  validateIntegration(): Promise<ValidationReport> {
    let native: NativeSdk;
    try {
      native = requireNative();
    } catch (e) {
      return Promise.reject(e);
    }
    if (typeof native.validateIntegration !== "function") {
      // Older bridge without the G3 method: same code as the Phase 1 guard (AC-X-1).
      const error = new Error(
        "Dashlink.validateIntegration() is not available in this native bridge. Update @dashlink-ai/react-native and rebuild the app."
      ) as Error & { code: string };
      error.code = NATIVE_VERSION_TOO_OLD;
      return Promise.reject(error);
    }
    log("info", "validateIntegration: start");
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(native.validateIntegration());
    } catch (e) {
      p = Promise.reject(e);
    }
    return p.then(
      (raw) => {
        const report = normalizeValidationReport(raw);
        log(
          "info",
          `validateIntegration: finish passed=${report.passed} ` +
            report.checks.map((c) => `${c.id}=${c.status}`).join(" ")
        );
        return report;
      },
      (e) => {
        log("error", `validateIntegration: failed error=${errorMessage(e)}`);
        throw e;
      }
    );
  },

};

Object.assign(Dashlink, {
  // --- Phase 2 (G4) ----------------------------------------------------------
  createLink: G4.createLink,
  setApiBaseUrl: G4.setApiBaseUrl,
});

export default Dashlink;
