# Changelog

## Unreleased

## 1.2.0

- Phase 2 G4: in-app link creation with `Dashlink.createLink(options)` (resolves `{ url, backHalf, domain, reused }`) and `Dashlink.setApiBaseUrl(url)` (testing/staging only). Failures reject with a typed `DashlinkError` (`code`, `statusCode`, `serverCode`, `retryAfterSeconds`). Any HTTP 429, including a proxy HTML page without `Retry-After`, maps to `rate_limited` with the message "Rate limit exceeded. Try again later.". Both methods reject with `native_version_too_old` when the bridge or the native Dashlink SDK lacks the G4 API (AC-X-1). On iOS the bridge calls the Dashlink iOS 1.2.0 G4 API directly (the runtime symbol lookup and trampoline used while compiling against iOS 1.1.0 are removed).

- G3 diagnostics: `enableLogging()` and `validateIntegration()` reject with `native_version_too_old` when the native bridge lacks G3 or the native Dashlink SDK is older than 1.1.0 (AC-X-1). `enableLogging()` previously succeeded on an older bridge.
- Requires native Dashlink Android **1.2.0** (`compileOnly ai.dashlink:dashlink-android:1.2.0`) and Dashlink iOS **1.2.0** (podspec `Dashlink ~> 1.2.0`).


## 1.1.0

- Phase 1 G1/G2 parity: `PendingDynamicLink` adds `deepLinkValue`, `params` (custom key/value data, default `{}`), `utmTerm`, `utmContent`, `utmId`, `isFirstOpen` and `matchConfidence`. Older native payloads are normalized to these defaults.
- Stored links: `Dashlink.getFirstLink()`, `Dashlink.getLatestLink()` and `Dashlink.clearStoredLinks()`.
- Probabilistic matching opt-out on Android: `Dashlink.setProbabilisticMatchingEnabled(enabled)` / `Dashlink.isProbabilisticMatchingEnabled()` (no-op on iOS, always `false`).
- New methods reject with `native_version_too_old` on a native Dashlink SDK older than 1.1.0.
- Requires native Dashlink Android **1.1.0** (`compileOnly ai.dashlink:dashlink-android:1.1.0`) and Dashlink iOS **1.1.0** (podspec `Dashlink ~> 1.1.0`).

## 1.0.4

- Pin native Dashlink Android **1.0.3** and Dashlink iOS **1.0.3** (podspec `Dashlink ~> 1.0.3`): first-open `deferred_miss` reporting on both platforms, and the iOS deferred check now keeps the pasteboard link until the resolve succeeds (retryable failures retry on the next launch, up to 3 attempts or 72 hours). No JS API change; `getDynamicLink()` still returns `null` on a miss.

## 1.0.3

- Docs and metadata patch: GitHub description, npm description and keywords.
- README Docs links now point to the GitHub copies (the docs/ folder is not in the npm tarball).
- README: add "Deferred first open" and "Migrating from Firebase Dynamic Links" sections.
- Native pins stay on Dashlink Android **1.0.2** and iOS **1.0.2**.

## 1.0.2

- Align native pins with Dashlink Android **1.0.2** and iOS **1.0.2**.
- Publish `@dashlink-ai/react-native` to npm (public).
- Fix repository metadata to `Dashlink-ai/dashlink-react-native`.

## 1.0.0

- React Native bridge around Dashlink Android and iOS SDKs.
- `Dashlink.getDynamicLink` / `handleUniversalLink`.
- **Breaking:** `Dashlink.configure(apiKey)` is required before resolve. Use a Dynamic Link key (`dlk_sdk_…`).