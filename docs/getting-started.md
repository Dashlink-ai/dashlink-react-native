# Getting started

## 1. Create a Dynamic Link API key and configure

In Dashlink: Settings → API Keys → Type **Dynamic Link**. Copy the `dlk_sdk_…` key (shown once).

Call `configure`, then `setDynamicLinkHosts`, before any resolve. REST keys (`dlk_live_`) are rejected.

```ts
import Dashlink from "@dashlink/react-native";

await Dashlink.configure("dlk_sdk_…");
await Dashlink.setDynamicLinkHosts(["yourbrand.dshl.in"]);
```

`setDynamicLinkHosts` restricts which https URLs the native SDK treats as Dashlink short URLs. If you skip it, any https URL with a back-half is resolved. On Android the wrapper stores the list and reapplies it after `configure`, because native `configure` replaces the singleton.

## 2. Add the package

```bash
npm install @dashlink/react-native
```

The host app also depends on the native SDKs:

- Android: `implementation("ai.dashlink:dashlink-android:1.0.0")`
- iOS: CocoaPods `pod 'Dashlink', '~> 1.0.0'` (this package's podspec already declares it)

Register `DashlinkPackage` if Android autolinking does not pick it up. Rebuild the native app.

## 3. Declare the Dynamic Link host

Association stays in the native project. This package does not invent OS intercept.

- Android: `autoVerify` intent-filter for `yourbrand.dshl.in` (`{subdomain}.dshl.in`), not only the marketing site.
- iOS: Associated Domains `applinks:yourbrand.dshl.in`.

Reinstall after changing the filter or entitlement so verification runs again.

## 4. Receive a live tap

Subscribe to React Native `Linking` and forward every URL into `handleUniversalLink`.

```ts
import { Linking } from "react-native";

async function open(url: string | null) {
  if (!url) return;
  const pending = await Dashlink.handleUniversalLink(url);
  pending?.appUrl; // route
}

Linking.getInitialURL().then(open);
Linking.addEventListener("url", (event) => open(event.url));
```

On Android, `getDynamicLink()` also reads the current activity intent, so a cold start from an App Link is covered there. On iOS, `getDynamicLink()` is only the pasteboard check. A live Universal Link must go through `handleUniversalLink`.

## 5. Decide whether you need the SDK

- **Routing only** (app already installed, host declared): the OS delivers `https://yourbrand.dshl.in/Ab12Cd`. You can parse it yourself or call JSON resolve.
- **Deferred + joinable tracking**: keep this package. Call `getDynamicLink()` once at startup. Android reads Play Install Referrer. iOS reads the pasteboard.

Without the SDK, a fresh install opens on the home screen and the store tap cannot be joined to first open.
