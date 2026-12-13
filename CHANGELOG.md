# Changelog

## Unreleased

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