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

export default Dashlink;
