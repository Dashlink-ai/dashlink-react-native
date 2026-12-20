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

export const Dashlink = {
  sdkVersion: "1.1.0" as const,
  configure(apiKey: string): Promise<void> {
    return requireNative().configure(apiKey);
  },
  /**
   * Hosts the SDK may treat as Dynamic Link domains. Required. An empty list
   * lets any https URL with a back-half through.
   */
  setDynamicLinkHosts(hosts: string[]): Promise<void> {
    return requireNative().setDynamicLinkHosts(hosts);
  },
  getDynamicLink(): Promise<PendingDynamicLink | null> {
    return normalizeResult(requireNative().getDynamicLink());
  },
  handleUniversalLink(url: string): Promise<PendingDynamicLink | null> {
    return normalizeResult(requireNative().handleUniversalLink(url));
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
};

export default Dashlink;
