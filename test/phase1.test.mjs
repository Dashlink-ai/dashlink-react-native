// Phase 1 (G1/G2) JS tests. Run: npm test  (Node >= 22.6, uses built-in type stripping)
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./rn-mock-loader.mjs", import.meta.url);

const native = {};
globalThis.__DASHLINK_NATIVE__ = native;
const { Dashlink, normalizePendingDynamicLink, NATIVE_VERSION_TOO_OLD } = await import("../test/.build/index.js");

function resetNative(extra = {}) {
  for (const k of Object.keys(native)) delete native[k];
  Object.assign(native, extra);
}

const legacyPayload = {
  appUrl: "myapp://p/1",
  destinationUrl: "https://example.com/p/1",
  fallbackUrl: null,
  clickId: "c1",
  isDeferred: true,
  matchType: "install_referrer",
  outcome: "deferred",
  utmSource: "newsletter",
  utmMedium: "email",
  utmCampaign: "launch",
  shortUrl: "https://dshl.in/abc",
};

const fullPayload = {
  ...legacyPayload,
  utmTerm: "shoes",
  utmContent: "banner-a",
  utmId: "cmp-42",
  isFirstOpen: true,
  deepLinkValue: "product/42",
  params: { color: "red", size: "M" },
  matchConfidence: 0.91,
};

test("existing 1.0.x API surface is unchanged", () => {
  for (const m of ["configure", "setDynamicLinkHosts", "getDynamicLink", "handleUniversalLink"]) {
    assert.equal(typeof Dashlink[m], "function", m);
  }
  assert.equal(Dashlink.sdkVersion, "1.2.0");
});

test("new 1.1.0 methods exist", () => {
  for (const m of ["getFirstLink", "getLatestLink", "clearStoredLinks", "setProbabilisticMatchingEnabled", "isProbabilisticMatchingEnabled"]) {
    assert.equal(typeof Dashlink[m], "function", m);
  }
});

test("legacy native payload (no G1/G2 fields) normalizes with defaults and keeps old fields", async () => {
  resetNative({ getDynamicLink: async () => ({ ...legacyPayload }) });
  const link = await Dashlink.getDynamicLink();
  for (const [k, v] of Object.entries(legacyPayload)) assert.deepEqual(link[k], v, k);
  assert.equal(link.isFirstOpen, false);
  assert.deepEqual(link.params, {});
  assert.equal(link.utmTerm, null);
  assert.equal(link.utmContent, null);
  assert.equal(link.utmId, null);
  assert.equal(link.deepLinkValue, null);
  assert.equal(link.matchConfidence, null);
});

test("null native result stays null for every link getter", async () => {
  resetNative({
    getDynamicLink: async () => null,
    handleUniversalLink: async () => null,
    getFirstLink: async () => null,
    getLatestLink: async () => null,
  });
  assert.equal(await Dashlink.getDynamicLink(), null);
  assert.equal(await Dashlink.handleUniversalLink("https://dshl.in/x"), null);
  assert.equal(await Dashlink.getFirstLink(), null);
  assert.equal(await Dashlink.getLatestLink(), null);
});

test("full 1.1.0 payload passes all new fields through", async () => {
  resetNative({
    getDynamicLink: async () => ({ ...fullPayload }),
    getFirstLink: async () => ({ ...fullPayload }),
    getLatestLink: async () => ({ ...fullPayload, isFirstOpen: false }),
  });
  const link = await Dashlink.getDynamicLink();
  assert.equal(link.utmTerm, "shoes");
  assert.equal(link.utmContent, "banner-a");
  assert.equal(link.utmId, "cmp-42");
  assert.equal(link.isFirstOpen, true);
  assert.equal(link.deepLinkValue, "product/42");
  assert.deepEqual(link.params, { color: "red", size: "M" });
  assert.equal(link.matchConfidence, 0.91);
  assert.equal((await Dashlink.getFirstLink()).isFirstOpen, true);
  assert.equal((await Dashlink.getLatestLink()).isFirstOpen, false);
});

test("null new fields from native stay null; params null becomes {}", () => {
  const link = normalizePendingDynamicLink({
    ...legacyPayload,
    utmTerm: null,
    utmContent: null,
    utmId: null,
    isFirstOpen: null,
    deepLinkValue: null,
    params: null,
    matchConfidence: null,
  });
  assert.equal(link.utmTerm, null);
  assert.equal(link.deepLinkValue, null);
  assert.equal(link.isFirstOpen, false);
  assert.deepEqual(link.params, {});
  assert.equal(link.matchConfidence, null);
});

test("Unicode and emoji in deepLinkValue and params round-trip untouched (AC-G1-5)", async () => {
  const value = "cafe\u0301/\u{1F44B}\u{1F3FD}/\u65e5\u672c\u8a9e/\u0928\u092e\u0938\u094d\u0924\u0947/\u{1F468}\u200d\u{1F469}\u200d\u{1F467}";
  const params = {
    "emoji": "\u{1F680}\u{1F525}",
    "combining": "e\u0301",
    "precomposed": "\u00e9",
    "rtl": "\u0645\u0631\u062d\u0628\u0627",
    "spaces": "  padded  ",
    "empty": "",
  };
  resetNative({ getLatestLink: async () => ({ ...legacyPayload, deepLinkValue: value, params: { ...params } }) });
  const link = await Dashlink.getLatestLink();
  assert.equal(link.deepLinkValue, value);
  assert.deepEqual(link.params, params);
  assert.equal(JSON.stringify(link.params), JSON.stringify(params));
});

test("params keeps only string values and keeps __proto__ as a plain key", () => {
  const raw = JSON.parse('{"a":"1","n":2,"o":{"x":1},"__proto__":"polluted"}');
  const link = normalizePendingDynamicLink({ params: raw });
  assert.equal(link.params.a, "1");
  assert.equal(Object.prototype.hasOwnProperty.call(link.params, "n"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(link.params, "__proto__"), true);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(normalizePendingDynamicLink({ params: ["a"] }).params, {});
});

test("matchConfidence NaN/Infinity normalize to null", () => {
  assert.equal(normalizePendingDynamicLink({ matchConfidence: NaN }).matchConfidence, null);
  assert.equal(normalizePendingDynamicLink({ matchConfidence: Infinity }).matchConfidence, null);
  assert.equal(normalizePendingDynamicLink({ matchConfidence: 0 }).matchConfidence, 0);
});

test("isFirstOpen accepts only boolean true", () => {
  assert.equal(normalizePendingDynamicLink({ isFirstOpen: true }).isFirstOpen, true);
  assert.equal(normalizePendingDynamicLink({ isFirstOpen: "true" }).isFirstOpen, false);
  assert.equal(normalizePendingDynamicLink({ isFirstOpen: 1 }).isFirstOpen, false);
});

test("stored-link bridge methods forward and normalize", async () => {
  const calls = [];
  resetNative({
    getFirstLink: async () => { calls.push("first"); return { ...legacyPayload }; },
    getLatestLink: async () => { calls.push("latest"); return { ...fullPayload }; },
    clearStoredLinks: async () => { calls.push("clear"); },
  });
  assert.equal((await Dashlink.getFirstLink()).params && true, true);
  assert.deepEqual((await Dashlink.getFirstLink()).params, {});
  assert.equal((await Dashlink.getLatestLink()).deepLinkValue, "product/42");
  assert.equal(await Dashlink.clearStoredLinks(), undefined);
  assert.deepEqual(calls, ["first", "first", "latest", "clear"]);
});

test("probabilistic opt-out bridge methods forward the boolean", async () => {
  let state = true;
  resetNative({
    setProbabilisticMatchingEnabled: async (v) => { state = v; },
    isProbabilisticMatchingEnabled: async () => state,
  });
  assert.equal(await Dashlink.isProbabilisticMatchingEnabled(), true);
  await Dashlink.setProbabilisticMatchingEnabled(false);
  assert.equal(state, false);
  assert.equal(await Dashlink.isProbabilisticMatchingEnabled(), false);
});

test("older bridge without new methods rejects with native_version_too_old; old methods still work", async () => {
  resetNative({ getDynamicLink: async () => ({ ...legacyPayload }), handleUniversalLink: async () => null });
  for (const call of [
    () => Dashlink.getFirstLink(),
    () => Dashlink.getLatestLink(),
    () => Dashlink.clearStoredLinks(),
    () => Dashlink.setProbabilisticMatchingEnabled(false),
    () => Dashlink.isProbabilisticMatchingEnabled(),
  ]) {
    await assert.rejects(call, (e) => e.code === NATIVE_VERSION_TOO_OLD);
  }
  assert.equal((await Dashlink.getDynamicLink()).isFirstOpen, false);
  assert.equal(await Dashlink.handleUniversalLink("https://dshl.in/x"), null);
});

test("native rejection native_version_too_old propagates", async () => {
  const err = Object.assign(new Error("old"), { code: "native_version_too_old" });
  resetNative({ getFirstLink: async () => { throw err; } });
  await assert.rejects(() => Dashlink.getFirstLink(), (e) => e.code === NATIVE_VERSION_TOO_OLD);
});
