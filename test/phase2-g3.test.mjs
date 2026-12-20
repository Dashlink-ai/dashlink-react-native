// Phase 2 (G3) JS tests: enableLogging, setLogHandler, validateIntegration().
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./rn-mock-loader.mjs", import.meta.url);

const native = {};
globalThis.__DASHLINK_NATIVE__ = native;
const { Dashlink, maskApiKey, sanitizeUrl, normalizeValidationReport } = await import("../test/.build/index.js");

const FULL_KEY = "dlk_sdk_abcd1234SECRETSECRET";

function resetNative(extra = {}) {
  for (const k of Object.keys(native)) delete native[k];
  Object.assign(native, extra);
}

const tick = () => new Promise((r) => setTimeout(r, 5));

function captureConsole() {
  const lines = [];
  const orig = { log: console.log, info: console.info, debug: console.debug, error: console.error, warn: console.warn };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(" "));
  return { lines, restore: () => Object.assign(console, orig) };
}

async function resetLogging() {
  Dashlink.setLogHandler(null);
  resetNative({ enableLogging: async () => null });
  await Dashlink.enableLogging("none");
}

const link = {
  appUrl: "myapp://p/1",
  clickId: "c1",
  isDeferred: true,
  matchType: "install_referrer",
  outcome: "deferred",
  isFirstOpen: true,
  params: {},
};

test("G3 API surface is exported", () => {
  for (const m of ["enableLogging", "setLogHandler", "validateIntegration"]) {
    assert.equal(typeof Dashlink[m], "function", m);
  }
  assert.equal(Dashlink.sdkVersion, "1.2.0");
});

test("AC-G3-1: logging is off by default ('none') -> zero Dashlink log lines", async () => {
  Dashlink.setLogHandler(null);
  const calls = [];
  resetNative({
    configure: async () => calls.push("configure"),
    setDynamicLinkHosts: async () => calls.push("hosts"),
    getDynamicLink: async () => ({ ...link }),
    handleUniversalLink: async () => ({ ...link }),
    enableLogging: async (l) => calls.push(`enable:${l}`),
  });
  const received = [];
  Dashlink.setLogHandler((lvl, line) => received.push([lvl, line]));
  const cap = captureConsole();
  try {
    for (let i = 0; i < 50; i++) {
      await Dashlink.configure(FULL_KEY);
      await Dashlink.setDynamicLinkHosts(["links.example.com"]);
      await Dashlink.getDynamicLink();
      await Dashlink.handleUniversalLink("https://links.example.com/abc?token=SECRET");
    }
    await tick();
  } finally {
    cap.restore();
  }
  assert.equal(cap.lines.filter((l) => l.includes("Dashlink")).length, 0);
  assert.equal(received.length, 0);
  await Dashlink.enableLogging("none");
  assert.ok(calls.includes("enable:none"));
});

test("AC-G3-1: enableLogging() defaults to debug; lines are ordered; key and URL secrets never appear in full", async () => {
  await resetLogging();
  const levels = [];
  resetNative({
    configure: async () => null,
    setDynamicLinkHosts: async () => null,
    getDynamicLink: async () => ({ ...link }),
    handleUniversalLink: async () => ({ ...link }),
    enableLogging: async (l) => levels.push(l),
  });
  const received = [];
  Dashlink.setLogHandler((lvl, line) => received.push(line));
  await Dashlink.enableLogging();
  assert.deepEqual(levels, ["debug"]);
  const cap = captureConsole();
  try {
    await Dashlink.configure(FULL_KEY);
    await Dashlink.setDynamicLinkHosts(["links.example.com"]);
    await Dashlink.getDynamicLink();
    await Dashlink.handleUniversalLink("https://user:pw@links.example.com/abc?dl_token=SECRETTOKEN#frag");
    await tick();
  } finally {
    cap.restore();
  }
  const idx = (needle) => received.findIndex((l) => l.includes(needle));
  assert.ok(idx("configure: key=") >= 0, "configure line");
  assert.ok(idx("configure: key=") < idx("hosts set:"), "configure before hosts");
  assert.ok(idx("hosts set:") < idx("getDynamicLink start"), "hosts before resolve start");
  assert.ok(idx("getDynamicLink start") < idx("getDynamicLink finish"), "start before finish");
  assert.ok(idx("getDynamicLink finish") < idx("deferred path chosen"), "finish before deferred path");
  assert.ok(received.some((l) => l.includes("outcome=deferred match_type=install_referrer click_id=c1")));
  assert.ok(received.some((l) => l.includes("deferred path chosen: install_referrer")));
  const all = [...received, ...cap.lines].join("\n");
  assert.equal(all.includes(FULL_KEY), false, "full key leaked");
  assert.equal(all.includes("SECRETSECRET"), false, "key secret leaked");
  assert.equal(all.includes("SECRETTOKEN"), false, "url token leaked");
  assert.equal(all.includes("user:pw"), false, "url userinfo leaked");
  assert.ok(all.includes("dlk_sdk_abcd..."));
  assert.ok(received.some((l) => l.includes("url=https://links.example.com/abc")));
  assert.ok(cap.lines.some((l) => l.startsWith("Dashlink: ")), "Metro console gets lines");
  await resetLogging();
});

test("enableLogging accepts levels and booleans, rejects unknown levels, forwards to bridge", async () => {
  await resetLogging();
  const levels = [];
  resetNative({ enableLogging: async (l) => levels.push(l), configure: async () => null });
  await Dashlink.enableLogging("INFO");
  await Dashlink.enableLogging(true);
  await Dashlink.enableLogging(false);
  await Dashlink.enableLogging("error");
  assert.deepEqual(levels, ["info", "debug", "none", "error"]);
  await assert.rejects(Dashlink.enableLogging("verbose"), TypeError);
  const received = [];
  Dashlink.setLogHandler((lvl, line) => received.push(line));
  const cap = captureConsole();
  try {
    await Dashlink.configure(FULL_KEY);
    await tick();
  } finally {
    cap.restore();
  }
  assert.equal(received.length, 0);
  await resetLogging();
});

test("AC-X-1: enableLogging on an older bridge without the G3 method rejects with native_version_too_old", async () => {
  resetNative({});
  await assert.rejects(Dashlink.enableLogging("debug"), (e) => e.code === "native_version_too_old");
  await assert.rejects(Dashlink.enableLogging(false), (e) => e.code === "native_version_too_old");
});

test("AC-X-1: validateIntegration on a bridge without G3 rejects with native_version_too_old even when logging hook exists", async () => {
  resetNative({ enableLogging: async () => null });
  await assert.rejects(Dashlink.validateIntegration(), (e) => e.code === "native_version_too_old");
});

test("AC-X-1: native native_version_too_old rejection from enableLogging propagates", async () => {
  resetNative({
    enableLogging: async () => {
      throw Object.assign(new Error("native Dashlink SDK too old"), { code: "native_version_too_old" });
    },
  });
  await assert.rejects(Dashlink.enableLogging("debug"), (e) => e.code === "native_version_too_old");
});

test("maskApiKey and sanitizeUrl", () => {
  assert.equal(maskApiKey(FULL_KEY), "dlk_sdk_abcd...");
  assert.equal(maskApiKey("dlk_sdk_ab"), "<redacted>");
  assert.equal(maskApiKey("dlk_live_abcdef"), "<redacted>");
  assert.equal(maskApiKey(undefined), "<redacted>");
  assert.equal(sanitizeUrl("https://a.example.com/p/q?x=1#y"), "https://a.example.com/p/q");
  assert.equal(sanitizeUrl("myapp://open/path?token=abc"), "myapp://open/path");
  assert.equal(sanitizeUrl(null), "<none>");
});

test("AC-G3-7: logHandler receives lines; logging works on and off", async () => {
  await resetLogging();
  resetNative({ configure: async () => null, enableLogging: async () => null });
  const received = [];
  Dashlink.setLogHandler((lvl, line) => received.push([lvl, line]));
  await Dashlink.enableLogging("debug");
  const cap = captureConsole();
  try {
    await Dashlink.configure(FULL_KEY);
    assert.equal(received.length, 0, "handler is delivered asynchronously");
    await tick();
    await Dashlink.enableLogging("none");
    await Dashlink.configure(FULL_KEY);
    await tick();
  } finally {
    cap.restore();
  }
  assert.equal(received.length, 1);
  assert.equal(received[0][0], "info");
  await resetLogging();
});

test("AC-G3-7: throwing, rejecting and blocking logHandlers never crash or stall resolve", async () => {
  await resetLogging();
  let resolveCalls = 0;
  resetNative({
    enableLogging: async () => null,
    getDynamicLink: async () => {
      resolveCalls++;
      return { ...link };
    },
  });
  await Dashlink.enableLogging("debug");
  const cap = captureConsole();
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    Dashlink.setLogHandler(() => {
      throw new Error("handler boom");
    });
    for (let i = 0; i < 100; i++) {
      const r = await Dashlink.getDynamicLink();
      assert.equal(r.clickId, "c1");
    }
    Dashlink.setLogHandler(async () => {
      throw new Error("async boom");
    });
    await Dashlink.getDynamicLink();
    let handlerRan = false;
    Dashlink.setLogHandler(() => {
      handlerRan = true;
      const end = Date.now() + 300;
      while (Date.now() < end) {
        /* block */
      }
    });
    const before = Date.now();
    await Dashlink.getDynamicLink();
    const elapsed = Date.now() - before;
    assert.equal(handlerRan, false, "handler must not run inline on the resolve path");
    assert.ok(elapsed < 250, `resolve stalled: ${elapsed}ms`);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(handlerRan, true);
    await tick();
  } finally {
    cap.restore();
    process.off("unhandledRejection", onUnhandled);
  }
  assert.equal(unhandled.length, 0);
  assert.equal(resolveCalls, 102);
  await resetLogging();
});

const androidReport = {
  passed: true,
  checks: [
    { id: "key.present", status: "PASS", message: "ok", fix: null },
    { id: "hosts.set", status: "PASS", message: "ok", fix: null },
    { id: "manifest.intentFilter", status: "PASS", message: "ok", fix: null },
    { id: "domain.verified", status: "INFO", message: "verification state not readable below API 31", fix: "Test on Android 12+" },
    { id: "association.file", status: "PASS", message: "ok", fix: null },
    { id: "server.key", status: "PASS", message: "ok", fix: null },
    { id: "server.features", status: "INFO", message: "create_enabled=false", fix: "Configure" },
    { id: "network", status: "PASS", message: "ok", fix: null },
  ],
};

test("AC-G3-2/AC-G3-5: validateIntegration returns passed + checks with cross-platform ids (Android)", async () => {
  resetNative({ validateIntegration: async () => androidReport });
  const report = await Dashlink.validateIntegration();
  assert.equal(report.passed, true);
  assert.deepEqual(
    report.checks.map((c) => c.id),
    ["key.present", "hosts.set", "manifest.intentFilter", "domain.verified", "association.file", "server.key", "server.features", "network"]
  );
  for (const c of report.checks) {
    assert.ok(["PASS", "WARN", "FAIL", "INFO"].includes(c.status));
    assert.equal(typeof c.message, "string");
    assert.ok(c.fix === null || typeof c.fix === "string");
  }
});

test("AC-G3-5: iOS report ids, entitlement INFO allowed with passed=true", async () => {
  resetNative({
    validateIntegration: async () => ({
      passed: true,
      checks: [
        { id: "key.present", status: "PASS", message: "ok" },
        { id: "hosts.set", status: "PASS", message: "ok" },
        { id: "entitlement.associatedDomains", status: "INFO", message: "verify applinks", fix: "Verify applinks" },
        { id: "association.file", status: "PASS", message: "ok" },
        { id: "server.key", status: "PASS", message: "ok" },
        { id: "server.features", status: "INFO", message: "flags" },
        { id: "network", status: "PASS", message: "ok" },
      ],
    }),
  });
  const report = await Dashlink.validateIntegration();
  assert.equal(report.passed, true);
  assert.deepEqual(
    report.checks.map((c) => c.id),
    ["key.present", "hosts.set", "entitlement.associatedDomains", "association.file", "server.key", "server.features", "network"]
  );
  assert.equal(report.checks[2].fix, "Verify applinks");
  assert.equal(report.checks[0].fix, null);
});

test("AC-G3-3: injected failure -> matching check FAIL with non-empty fix; passed=false; server.key INFO when key.present fails", async () => {
  resetNative({
    validateIntegration: async () => ({
      passed: false,
      checks: [
        { id: "key.present", status: "FAIL", message: "wrong prefix", fix: "Call Dashlink.configure(apiKey) with your dlk_sdk_ API key." },
        { id: "hosts.set", status: "PASS", message: "ok", fix: null },
        { id: "manifest.intentFilter", status: "PASS", message: "ok", fix: null },
        { id: "domain.verified", status: "PASS", message: "ok", fix: null },
        { id: "association.file", status: "PASS", message: "ok", fix: null },
        { id: "server.key", status: "INFO", message: "not run — fix key.present", fix: "Configure a valid dlk_sdk_ API key first, then re-run validateIntegration()." },
        { id: "server.features", status: "INFO", message: "not run — fix key.present", fix: "Configure a valid dlk_sdk_ API key first, then re-run validateIntegration()." },
        { id: "network", status: "PASS", message: "ok", fix: null },
      ],
    }),
  });
  const report = await Dashlink.validateIntegration();
  assert.equal(report.passed, false);
  const byId = Object.fromEntries(report.checks.map((c) => [c.id, c]));
  assert.equal(byId["key.present"].status, "FAIL");
  assert.ok(byId["key.present"].fix.length >= 10);
  assert.equal(byId["server.key"].status, "INFO");
  assert.deepEqual(report.checks.filter((c) => c.status === "FAIL").map((c) => c.id), ["key.present"]);
});

test("passed is recomputed as 'no check is FAIL' and statuses are normalized", () => {
  const r = normalizeValidationReport({
    passed: true,
    checks: [
      { id: "network", status: "warn", message: "x", fix: "y" },
      { id: "server.key", status: "fail", message: "x" },
      { id: "hosts.set", status: "weird", message: "x" },
      { message: "no id" },
    ],
  });
  assert.equal(r.passed, false);
  assert.deepEqual(r.checks.map((c) => c.status), ["WARN", "FAIL", "WARN"]);
  assert.equal(normalizeValidationReport(null).passed, true);
});

test("AC-G3-4: validateIntegration makes no resolve/analytics-producing native calls", async () => {
  const calls = [];
  resetNative({
    configure: async () => calls.push("configure"),
    getDynamicLink: async () => (calls.push("getDynamicLink"), null),
    handleUniversalLink: async () => (calls.push("handleUniversalLink"), null),
    getFirstLink: async () => (calls.push("getFirstLink"), null),
    getLatestLink: async () => (calls.push("getLatestLink"), null),
    validateIntegration: async () => (calls.push("validateIntegration"), androidReport),
  });
  for (let i = 0; i < 10; i++) await Dashlink.validateIntegration();
  assert.deepEqual([...new Set(calls)], ["validateIntegration"]);
  assert.equal(calls.length, 10);
});

test("AC-X-1: validateIntegration on a bridge without G3 rejects with native_version_too_old", async () => {
  resetNative({});
  await assert.rejects(
    Dashlink.validateIntegration(),
    (e) => e.code === "native_version_too_old"
  );
});

test("AC-X-1: native rejection codes propagate unchanged; native_version_too_old is preserved", async () => {
  resetNative({
    validateIntegration: async () => {
      const e = new Error("native Dashlink SDK too old");
      e.code = "native_version_too_old";
      throw e;
    },
  });
  await assert.rejects(Dashlink.validateIntegration(), (e) => e.code === "native_version_too_old");
});

test("validateIntegration native rejection propagates", async () => {
  resetNative({
    validateIntegration: async () => {
      const e = new Error("boom");
      e.code = "validate";
      throw e;
    },
  });
  await assert.rejects(Dashlink.validateIntegration(), /boom/);
});
