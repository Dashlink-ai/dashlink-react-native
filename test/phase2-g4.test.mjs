// Phase 2 (G4) JS tests: createLink(), setApiBaseUrl(), typed errors, AC-X-1.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./rn-mock-loader.mjs", import.meta.url);

const native = {};
globalThis.__DASHLINK_NATIVE__ = native;
const {
  Dashlink,
  DashlinkError,
  DashlinkErrorCodes,
  serializeCreateLinkOptions,
  RATE_LIMIT_FALLBACK_MESSAGE,
} = await import("../test/.build/index.js");

function resetNative(extra = {}) {
  for (const k of Object.keys(native)) delete native[k];
  Object.assign(native, extra);
}

const created = { url: "https://yourbrand.dshl.in/Ab12Cd", backHalf: "Ab12Cd", domain: "yourbrand.dshl.in", reused: false };

function rejectWith(code, message, userInfo) {
  return async () => {
    throw Object.assign(new Error(message), { code, userInfo });
  };
}

test("G4 API surface is exported and version is 1.2.0", () => {
  assert.equal(typeof Dashlink.createLink, "function");
  assert.equal(typeof Dashlink.setApiBaseUrl, "function");
  assert.equal(Dashlink.sdkVersion, "1.2.0");
  assert.equal(typeof DashlinkError, "function");
  assert.deepEqual(Object.values(DashlinkErrorCodes).sort(), [
    "allow_list_empty", "api_error", "back_half_taken", "domain_not_allowed", "invalid_argument",
    "invalid_destination", "key_owner_invalid", "native_version_too_old", "network", "quota_exceeded",
    "rate_limited", "scope_missing", "sdk_create_disabled", "template_not_found", "unauthorized",
  ]);
});

test("request serialization: all options forwarded with camelCase keys", async () => {
  let seen;
  resetNative({ createLink: async (o) => { seen = o; return created; } });
  await Dashlink.createLink({
    destinationUrl: "https://example.com/p/42",
    templateId: "TPL-0001",
    deepLinkValue: "product/42",
    params: { promo: "SPRING" },
    utm: { source: "app", medium: "share", campaign: "invite", term: "t", content: "c" },
    backHalf: "spring42",
    title: "Product 42",
    dedupeKey: "user-123:product-42",
    expiresInSeconds: 3600,
  });
  assert.deepEqual(seen, {
    destinationUrl: "https://example.com/p/42",
    templateId: "TPL-0001",
    deepLinkValue: "product/42",
    params: { promo: "SPRING" },
    utm: { source: "app", medium: "share", campaign: "invite", term: "t", content: "c" },
    backHalf: "spring42",
    title: "Product 42",
    dedupeKey: "user-123:product-42",
    expiresInSeconds: 3600,
  });
});

test("request serialization: null/empty optionals omitted, unicode preserved", () => {
  assert.deepEqual(
    serializeCreateLinkOptions({ destinationUrl: "https://ex.com/é", templateId: "", title: undefined, backHalf: null, utm: {}, params: {} }),
    { destinationUrl: "https://ex.com/é" }
  );
  assert.deepEqual(serializeCreateLinkOptions({ destinationUrl: "https://ex.com", utm: { source: "アプリ", medium: "" } }), {
    destinationUrl: "https://ex.com",
    utm: { source: "アプリ" },
  });
});

test("success resolves {url, backHalf, domain, reused:false}", async () => {
  resetNative({ createLink: async () => ({ ...created }) });
  assert.deepEqual(await Dashlink.createLink({ destinationUrl: "https://example.com/p/42" }), created);
});

test("dedupe / idempotent replay resolves reused:true", async () => {
  resetNative({ createLink: async () => ({ ...created, reused: true }) });
  const link = await Dashlink.createLink({ destinationUrl: "https://example.com/p/42", dedupeKey: "k" });
  assert.equal(link.reused, true);
  assert.equal(link.url, created.url);
});

const cases = [
  ["unauthorized", 401],
  ["scope_missing", 403],
  ["sdk_create_disabled", 403],
  ["key_owner_invalid", 403],
  ["quota_exceeded", 402],
  ["invalid_destination", 422],
  ["domain_not_allowed", 422],
  ["allow_list_empty", 422],
  ["template_not_found", 422],
  ["back_half_taken", 422],
  ["network", undefined],
];
for (const [code, status] of cases) {
  test(`typed error: ${code}`, async () => {
    resetNative({ createLink: rejectWith(code, `failed ${code}`, status ? { statusCode: status, serverCode: code } : undefined) });
    await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
      assert.ok(e instanceof DashlinkError);
      assert.equal(e.code, code);
      assert.equal(e.statusCode, status);
      assert.equal(e.retryAfterSeconds, undefined);
      return true;
    });
  });
}

test("rate_limited carries retryAfterSeconds from Retry-After", async () => {
  resetNative({ createLink: rejectWith("rate_limited", "rate limited", { statusCode: 429, serverCode: "rate_limited", retryAfterSeconds: 17 }) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
    assert.equal(e.code, "rate_limited");
    assert.equal(e.retryAfterSeconds, 17);
    assert.equal(e.statusCode, 429);
    assert.equal(e.isRateLimited, true);
    return true;
  });
});

test("daily_cap_exceeded maps to rate_limited with retryAfterSeconds and serverCode", async () => {
  resetNative({ createLink: rejectWith("daily_cap_exceeded", "daily cap", { statusCode: 429, retryAfterSeconds: 3600 }) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
    assert.equal(e.code, "rate_limited");
    assert.equal(e.serverCode, "daily_cap_exceeded");
    assert.equal(e.retryAfterSeconds, 3600);
    return true;
  });
});

test("Option A: HTTP 429 with non-JSON HTML body and no Retry-After -> rate_limited, clean message, retryAfterSeconds undefined", async () => {
  const html = "<html><head><title>429 Too Many Requests</title></head><body><h1>Daily Usage Limit Reached</h1></body></html>";
  resetNative({ createLink: rejectWith("api_error", html, { statusCode: 429 }) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
    assert.ok(e instanceof DashlinkError);
    assert.equal(e.code, "rate_limited");
    assert.equal(e.retryAfterSeconds, undefined);
    assert.equal(e.statusCode, 429);
    assert.equal(e.message, RATE_LIMIT_FALLBACK_MESSAGE);
    assert.equal(e.message, "Rate limit exceeded. Try again later.");
    assert.doesNotMatch(e.message, /<html|Daily Usage/i);
    return true;
  });
});

test("Option A: native rate_limited whose message is an HTML page is replaced by the fallback", async () => {
  resetNative({ createLink: rejectWith("rate_limited", "<!DOCTYPE html><html><body>Too Many Requests</body></html>", undefined) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
    assert.equal(e.code, "rate_limited");
    assert.equal(e.retryAfterSeconds, undefined);
    assert.equal(e.message, "Rate limit exceeded. Try again later.");
    return true;
  });
});

test("subscription_required surfaces as api_error carrying statusCode/serverCode", async () => {
  resetNative({ createLink: rejectWith("api_error", "subscription required", { statusCode: 403, serverCode: "subscription_required" }) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
    assert.equal(e.code, "api_error");
    assert.equal(e.statusCode, 403);
    assert.equal(e.serverCode, "subscription_required");
    return true;
  });
});

test("unknown native server code becomes api_error and is kept as serverCode", async () => {
  resetNative({ createLink: rejectWith("deep_link_data_invalid", "bad params", { statusCode: 422 }) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => {
    assert.equal(e.code, "api_error");
    assert.equal(e.serverCode, "deep_link_data_invalid");
    return true;
  });
});

test("not_configured from native maps to unauthorized", async () => {
  resetNative({ createLink: rejectWith("not_configured", "no key", undefined) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => e.code === "unauthorized");
});

test("setApiBaseUrl forwards a normalized absolute http(s) URL", async () => {
  let seen;
  resetNative({ setApiBaseUrl: async (u) => { seen = u; } });
  await Dashlink.setApiBaseUrl("https://stagingapi.dashlink.ai/");
  assert.equal(seen, "https://stagingapi.dashlink.ai");
  await Dashlink.setApiBaseUrl("http://localhost:8000");
  assert.equal(seen, "http://localhost:8000");
});

test("setApiBaseUrl rejects invalid URLs with invalid_argument without calling native", async () => {
  let called = false;
  resetNative({ setApiBaseUrl: async () => { called = true; } });
  for (const bad of ["stagingapi.dashlink.ai", "ftp://x.com", "", "https://"]) {
    await assert.rejects(Dashlink.setApiBaseUrl(bad), (e) => e instanceof DashlinkError && e.code === "invalid_argument");
  }
  assert.equal(called, false);
});

test("AC-X-1: createLink/setApiBaseUrl on a bridge without G4 reject with native_version_too_old", async () => {
  resetNative({ enableLogging: async () => null, validateIntegration: async () => ({ checks: [] }) });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => e.code === "native_version_too_old");
  await assert.rejects(Dashlink.setApiBaseUrl("https://stagingapi.dashlink.ai"), (e) => e.code === "native_version_too_old");
});

test("AC-X-1: native native_version_too_old (native SDK 1.1.0 without G4) propagates as DashlinkError", async () => {
  resetNative({
    createLink: rejectWith("native_version_too_old", "native too old"),
    setApiBaseUrl: rejectWith("native_version_too_old", "native too old"),
  });
  await assert.rejects(Dashlink.createLink({ destinationUrl: "https://example.com" }), (e) => e instanceof DashlinkError && e.code === "native_version_too_old");
  await assert.rejects(Dashlink.setApiBaseUrl("https://stagingapi.dashlink.ai"), (e) => e.code === "native_version_too_old");
});

test("existing methods still work when G4 is unavailable", async () => {
  resetNative({ configure: async () => null });
  await Dashlink.configure("dlk_sdk_abcd1234");
});

// Gate (a) B1: omitted/blank destinationUrl with templateId must stay omitted on both bridges so the
// template's destination applies (spec v3.1 section 6 req 3(a), AC-G4-15).
import { readFileSync } from "node:fs";
const repoFile = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("B1: omitted or blank destinationUrl with templateId is forwarded to the bridges as blank", async () => {
  for (const opts of [{ templateId: "TPL-0001" }, { destinationUrl: "", templateId: "TPL-0001" }, { destinationUrl: null, templateId: "TPL-0001" }]) {
    let seen;
    resetNative({ createLink: async (o) => { seen = o; return created; } });
    await Dashlink.createLink(opts);
    assert.equal(seen.destinationUrl, "");
    assert.equal(seen.templateId, "TPL-0001");
  }
});

test("B1 iOS bridge: omitted/blank destinationUrl becomes nil (URL?), passed to Dashlink iOS 1.2.0 CreateLinkOptions", () => {
  const swift = repoFile("ios/DashlinkCreateLinkBridge.swift");
  // Release 1.2.0: the bridge uses the native Dashlink.CreateLinkOptions (destinationUrl: URL?) directly.
  assert.match(swift, /static func options\(from dict: \[String: Any\]\) -> CreateLinkOptions\? \{/);
  assert.match(swift, /import Dashlink\n/);
  assert.doesNotMatch(swift, /RNMirror|dlsym|unsafeBitCast|DashlinkRNCallSwiftMethod/);
  const body = swift.slice(swift.indexOf("static func options(from dict"), swift.indexOf("static func looksLikeHTML"));
  assert.match(body, /var url: URL\? = nil/);
  assert.match(body, /if !destination\.isEmpty \{/);
  assert.match(body, /destinationUrl: url,/);
  // No placeholder destination is substituted anywhere in the iOS sources.
  for (const f of ["ios/DashlinkCreateLinkBridge.swift", "ios/DashlinkModule.swift", "ios/DashlinkModule.m"]) {
    assert.doesNotMatch(repoFile(f), /invalid\.invalid/, `${f} must not contain the invalid.invalid sentinel`);
  }
});

test("B1 Android bridge: omitted/blank destinationUrl is passed as \"\" (Android PR #6 omits blank destination_url)", () => {
  const kt = repoFile("android/src/main/java/ai/dashlink/rn/DashlinkCreateLinkBridge.kt");
  assert.match(kt, /map\?\.stringOrNull\("destinationUrl"\) \?: "",/);
  assert.doesNotMatch(kt, /invalid\.invalid/);
});

// QA BUG-P2SDK-RN-1 / RN-2: createLink and setApiBaseUrl must be declared on the Dashlink object
// literal (not attached with Object.assign) so the default and named exports carry their types,
// and CreateLinkOptions.destinationUrl must be optional.
const mod = await import("../test/.build/index.js");

test("RN-1: default export exposes createLink and setApiBaseUrl, declared on the Dashlink literal", () => {
  assert.equal(mod.default, mod.Dashlink);
  assert.equal(typeof mod.default.createLink, "function");
  assert.equal(typeof mod.default.setApiBaseUrl, "function");
  assert.equal(mod.default.createLink, Dashlink.createLink);
  assert.equal(mod.default.setApiBaseUrl, Dashlink.setApiBaseUrl);
  const src = repoFile("src/index.ts");
  assert.doesNotMatch(src, /Object\.assign\(\s*Dashlink\b/);
  const literal = src.slice(src.indexOf("export const Dashlink = {"));
  assert.match(literal, /\n  createLink\(options: CreateLinkOptions\): Promise<CreatedLink> \{/);
  assert.match(literal, /\n  setApiBaseUrl\(url: string\): Promise<void> \{/);
});

test("RN-1: default export createLink/setApiBaseUrl call through to the native bridge", async () => {
  let seen;
  let base;
  resetNative({
    createLink: async (o) => { seen = o; return created; },
    setApiBaseUrl: async (u) => { base = u; },
  });
  await mod.default.setApiBaseUrl("https://stagingapi.dashlink.ai");
  assert.equal(base, "https://stagingapi.dashlink.ai");
  const link = await mod.default.createLink({ destinationUrl: "https://example.com", templateId: "dlt_123" });
  assert.deepEqual(link, created);
  assert.deepEqual(seen, { destinationUrl: "https://example.com", templateId: "dlt_123" });
});

test("RN-2: CreateLinkOptions.destinationUrl is optional", () => {
  const src = repoFile("src/index.ts");
  const block = src.slice(src.indexOf("export type CreateLinkOptions = {"), src.indexOf("};", src.indexOf("export type CreateLinkOptions = {")));
  assert.match(block, /\n  destinationUrl\?: string;\n/);
  assert.doesNotMatch(block, /\n  destinationUrl: string;\n/);
});

test("RN-2: omitted destinationUrl behaves like blank (forwarded as \"\") via the default export", async () => {
  for (const opts of [{ templateId: "dlt_123" }, { destinationUrl: undefined, templateId: "dlt_123" }, { destinationUrl: "", templateId: "dlt_123" }]) {
    let seen;
    resetNative({ createLink: async (o) => { seen = o; return created; } });
    await mod.default.createLink(opts);
    assert.deepEqual(seen, { destinationUrl: "", templateId: "dlt_123" });
  }
  assert.deepEqual(serializeCreateLinkOptions({ templateId: "dlt_123" }), { destinationUrl: "", templateId: "dlt_123" });
});
