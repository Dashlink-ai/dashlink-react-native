# @dashlink-ai/react-native

React Native wrapper around the native Dashlink SDKs:

- Android: [dashlink-android](https://github.com/Dashlink-ai/dashlink-android)
- iOS: [dashlink-ios](https://github.com/Dashlink-ai/dashlink-ios)

Routing still requires an `autoVerify` intent-filter / `applinks:` host in the native project. This package does not replace association. It is not an MMP: no SKAdNetwork, no fingerprinting, and no paid-install attribution.

```ts
import { Linking } from "react-native";
import Dashlink from "@dashlink-ai/react-native";

await Dashlink.configure("dlk_sdk_…");
await Dashlink.setDynamicLinkHosts(["demo.dshl.in"]);

async function open(url?: string | null) {
  if (!url) return;
  const live = await Dashlink.handleUniversalLink(url);
  live?.appUrl;
}
Linking.addEventListener("url", (event) => open(event.url));

// iOS: handle the launch URL (if any) first, then run the deferred check.
await open(await Linking.getInitialURL());
const pending = await Dashlink.getDynamicLink();
pending?.appUrl;
```

**Order matters on iOS:** call `handleUniversalLink` with the launch URL (if there is one) before `getDynamicLink()`. On iOS `getDynamicLink()` runs the deferred check, and if it runs first the SDK can't tell that the launch came from a link and may report it as a `deferred_miss`.

## Two calls

| Call | What it does |
|---|---|
| `getDynamicLink()` | Startup. Android reads the current activity intent and, on first open, Play Install Referrer. iOS runs the pasteboard deferred check only. |
| `handleUniversalLink(url)` | Live tap. Subscribe to React Native `Linking` and forward every URL. Required on iOS. On Android this resolves the URL you pass. |

`setDynamicLinkHosts` is required the same way as the native SDKs. Call it after `configure`. An empty list lets any https URL with a back-half through. Android `configure` replaces the native singleton, so the wrapper reapplies the host list before each resolve.

## Install

```bash
npm install @dashlink-ai/react-native@1.2.0
```

Host app must also depend on the native SDKs:

- Android: Maven `implementation("ai.dashlink:dashlink-android:1.2.0")`, or JitPack `com.github.Dashlink-ai:dashlink-android:1.2.0` (add `jitpack.io`)
- iOS: CocoaPods Trunk no longer accepts new pods, so add `pod 'Dashlink', :git => 'https://github.com/Dashlink-ai/dashlink-ios.git', :tag => '1.2.0'` to your app's `ios/Podfile` (inside your app target) and run `pod install` (see [dashlink-ios](https://github.com/Dashlink-ai/dashlink-ios)). The package podspec depends on `Dashlink ~> 1.2.0`, which this line satisfies.

Register `DashlinkPackage` on Android if autolinking does not pick it up. Rebuild the native app after installing.

Not supported in Expo Go; use an Expo development build or prebuild.

## API key

Create a Dynamic Link API key (Settings → API Keys → Type Dynamic Link) and call `configure` before resolve. REST keys (`dlk_live_`) are rejected.

## Docs

- [Getting started](https://github.com/Dashlink-ai/dashlink-react-native/blob/main/docs/getting-started.md)
- [Deferred deep linking](https://github.com/Dashlink-ai/dashlink-react-native/blob/main/docs/deferred-deep-linking.md)
- [Tracking](https://github.com/Dashlink-ai/dashlink-react-native/blob/main/docs/tracking.md)
- [React Native SDK guide on docs.dashlink.ai](https://docs.dashlink.ai/guides/app-dynamic-links/react-native)

## Deferred first open

Call `Dashlink.getDynamicLink()` once at startup, after `configure` and `setDynamicLinkHosts`.

- Android: reads Play Install Referrer on first open. If the launch intent is already a Dynamic Link, that wins.
- iOS: reads the pasteboard once and may show the system paste prompt. A live Universal Link is not handled here; forward it with `Dashlink.handleUniversalLink(url)` from React Native `Linking`.
- A failed resolve rejects the promise; it does not resolve to `null`. Wrap the call in `try/catch`. `null` means the resolve worked and found no link. On the first open with no Dashlink URL in the referrer or on the pasteboard, the native SDK also sends one `deferred_miss` report per install (no `click_id`, no device identifiers). On iOS a retryable failure (408, 429, 5xx or network) rejects and the next launch retries, up to 3 attempts or 72 hours.

The result is a `PendingDynamicLink` with `appUrl`, `destinationUrl`, `fallbackUrl`, `clickId`, `isDeferred`, `matchType`, `outcome`, `utmSource`, `utmMedium`, `utmCampaign` and `shortUrl`. Matching is deterministic; there is no fingerprinting. Without the SDK, a fresh install opens the app home screen.

## Creating links from your app (`createLink`)

SDK `1.2.0` can create App Dynamic Links from inside your app via `POST /api/v1/sdk/create_link`.

**Prerequisites:**
- Enable **Allow SDK link creation** (`sdk_create_enabled`, off by default) on your `dlk_sdk_` key in **Settings → API Keys**.
- Configure an allowed destination host (your organization website or allowed destination domains) and a Dynamic Link Template in **Settings → Dynamic Links**. The template chooses the short domain, store URLs, and platform behavior; requests cannot pick a domain directly.

```ts
import { Dashlink, DashlinkError, DashlinkErrorCodes } from "@dashlink-ai/react-native";

try {
  const created = await Dashlink.createLink({
    destinationUrl: "https://example.com/product/42", // optional when a template provides a default
    templateId: "tpl_abc123",                         // optional; uses the org default template
    deepLinkValue: "product/42",
    params: { sku: "42", ref: "share" },
    utm: { source: "app_share", medium: "react_native", campaign: "referral" },
    dedupeKey: "product-42-share",                    // optional 24 h dedupe
  });
  // created.url, created.backHalf, created.domain, created.reused
} catch (err) {
  if (err instanceof DashlinkError) {
    switch (err.code) {
      case DashlinkErrorCodes.quotaExceeded:
        // HTTP 402: plan Dynamic Link quota exhausted (hard stop)
        break;
      case DashlinkErrorCodes.rateLimited:
        // HTTP 429: Free 10/min & 100/day, Paid 30/min & 1,000/day (UTC)
        // Check err.retryAfterSeconds
        break;
      case DashlinkErrorCodes.scopeMissing:
        // HTTP 403: sdk_create_enabled is off on this key
        break;
      case DashlinkErrorCodes.sdkCreateDisabled:
        // HTTP 403: org kill switch is off
        break;
      default:
        // unauthorized, key_owner_invalid, invalid_destination, domain_not_allowed,
        // allow_list_empty, template_not_found, back_half_taken, network,
        // api_error (see err.serverCode, e.g. subscription_required), native_version_too_old
        break;
    }
  }
}
```

Each call attaches an `Idempotency-Key` header reused across up to 2 automatic retries (1 s, then 3 s) on network errors and 5xx responses. Links created via the SDK count toward the same plan Dynamic Link quota (HTTP `402 quota_exceeded` hard stop) and are subject to per-key rate limits (**Free:** 10/min & 100/day; **Paid:** 30/min & 1,000/day, UTC).

## Diagnostics

Enable opt-in logging (`await Dashlink.enableLogging("debug")`, `Dashlink.setLogHandler((level, line) => ...)`) and run `await Dashlink.validateIntegration()` in debug builds to verify your API key, hosts, native app association, and server key status without publishing analytics events.

## Migrating from Firebase Dynamic Links

Google says Firebase Dynamic Links will shut down on **11 January 2027**. Until then, existing links keep working. After shutdown, links served by Firebase Dynamic Links stop working. Dashlink does not run on Firebase; Dashlink App Dynamic Links are a separate replacement.

| Firebase Dynamic Links | Dashlink React Native package |
|---|---|
| Link opened the app when installed | The OS opens the app through Universal Links / App Links on your Dynamic Link host. Forward URLs from `Linking` to `Dashlink.handleUniversalLink(url)`. |
| Link sent users to the store when not installed | Set the iOS, Android and fallback destinations on the Dynamic Link in Dashlink. |
| Original content recovered after a fresh install | Call `Dashlink.getDynamicLink()` once at startup (see above). |
| `*.page.link` links | These cannot be moved to another provider. Create new links on your Dashlink domain and replace the old links before 11 January 2027. |

Steps:

1. Set up a Dynamic Link domain in Dashlink. There is no default domain: a Free account can claim one `yourbrand.dshl.in` subdomain; connecting your own domain or subdomain starts on Plus and needs an ownership TXT record plus a routing record.
2. Declare that host in the native project (`autoVerify` intent-filter on Android, Associated Domains `applinks:` on iOS). Dashlink serves the association files on your link domain, mirrored from your website; the app still has to declare the host.
3. Create a Dynamic Link API key (Settings → API Keys → Type Dynamic Link) and call `Dashlink.configure(...)`, then `Dashlink.setDynamicLinkHosts([...])`.
4. Recreate each link with its destinations, test on a device with the app installed and without it, then replace the old Firebase links in your content.

This package is not an MMP and does not do install attribution.

More: [React Native SDK guide](https://docs.dashlink.ai/guides/app-dynamic-links/react-native) · [Replacing Firebase Dynamic Links](https://dashlink.ai/alternatives/firebase-dynamic-links)
