# @dashlink/react-native

React Native wrapper around the native Dashlink SDKs:

- Android: [dashlink-android](https://github.com/dashlink/dashlink-android)
- iOS: [dashlink-ios](https://github.com/dashlink/dashlink-ios)

Routing still requires an `autoVerify` intent-filter / `applinks:` host in the native project. This package does not replace association.

```ts
import Dashlink from "@dashlink/react-native";

const pending = await Dashlink.getDynamicLink();
pending?.appUrl; // plus isDeferred, clickId, utm*
```

## Install

```bash
npm install @dashlink/react-native
```

Host app must also depend on the native SDKs:

- Android: `implementation("ai.dashlink:dashlink-android:1.0.0")`
- iOS: CocoaPods `pod 'Dashlink', '~> 1.0.0'` (the RN podspec already declares this)

Register `DashlinkPackage` on Android if autolinking does not pick it up.

## Deferred

Call `getDynamicLink()` at startup. Native Android reads Play Install Referrer; native iOS reads the pasteboard (iOS 14 paste banner). See native deferred docs.

## Tracking

Same `click_id` join as native. Not an MMP / SKAN SDK.
