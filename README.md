# @dashlink-ai/react-native

React Native wrapper around the native Dashlink SDKs:

- Android: [dashlink-android](https://github.com/Dashlink-ai/dashlink-android)
- iOS: [dashlink-ios](https://github.com/Dashlink-ai/dashlink-ios)

Routing still requires an `autoVerify` intent-filter / `applinks:` host in the native project. This package does not replace association. It is not an MMP: no SKAdNetwork, no in-app events, no link creation.

```ts
import { Linking } from "react-native";
import Dashlink from "@dashlink-ai/react-native";

await Dashlink.configure("dlk_sdk_…");
await Dashlink.setDynamicLinkHosts(["demo.dshl.in"]);

const pending = await Dashlink.getDynamicLink();
pending?.appUrl;

async function open(url: string | null) {
  if (!url) return;
  const live = await Dashlink.handleUniversalLink(url);
  live?.appUrl;
}
Linking.getInitialURL().then(open);
Linking.addEventListener("url", (event) => open(event.url));
```

## Two calls

| Call | What it does |
|---|---|
| `getDynamicLink()` | Startup. Android reads the current activity intent and, on first open, Play Install Referrer. iOS runs the pasteboard deferred check only. |
| `handleUniversalLink(url)` | Live tap. Subscribe to React Native `Linking` and forward every URL. Required on iOS. On Android this resolves the URL you pass. |

`setDynamicLinkHosts` is required the same way as the native SDKs. Call it after `configure`. An empty list lets any https URL with a back-half through. Android `configure` replaces the native singleton, so the wrapper reapplies the host list before each resolve.

## Install

```bash
npm install @dashlink-ai/react-native@1.0.2
```

Host app must also depend on the native SDKs:

- Android: Maven `implementation("ai.dashlink:dashlink-android:1.0.2")`, or JitPack `com.github.Dashlink-ai:dashlink-android:1.0.2` (add `jitpack.io`)
- iOS: SPM or `pod 'Dashlink', :git => 'https://github.com/Dashlink-ai/dashlink-ios.git', :tag => '1.0.2'` (see [dashlink-ios](https://github.com/Dashlink-ai/dashlink-ios))

Register `DashlinkPackage` on Android if autolinking does not pick it up. Rebuild the native app after installing.

## API key

Create a Dynamic Link API key (Settings → API Keys → Type Dynamic Link) and call `configure` before resolve. REST keys (`dlk_live_`) are rejected.

## Docs

- [Getting started](docs/getting-started.md)
- [Deferred deep linking](docs/deferred-deep-linking.md)
- [Tracking](docs/tracking.md)
