# Changelog

## Unreleased

## 1.0.2

- Align native pins with Dashlink Android **1.0.2** and iOS **1.0.2**.
- Publish `@dashlink-ai/react-native` to npm (public).
- Fix repository metadata to `Dashlink-ai/dashlink-react-native`.

## 1.0.0

- React Native bridge around Dashlink Android and iOS SDKs.
- `Dashlink.getDynamicLink` / `handleUniversalLink`.
- **Breaking:** `Dashlink.configure(apiKey)` is required before resolve. Use a Dynamic Link key (`dlk_sdk_…`).