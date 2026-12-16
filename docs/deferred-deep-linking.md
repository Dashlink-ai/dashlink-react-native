# Deferred deep linking (React Native)

`getDynamicLink()` is the startup deferred check. It calls the native SDK and does not add a second recovery path.

## Android

On first open after install the native SDK:

1. Calls Play Install Referrer once.
2. Decodes the urlencoded short URL and `dl_cid`.
3. JSON-resolves with `deferred=1`, `match=referrer`, `sdk=android`, and the Dynamic Link key.
4. Returns `PendingDynamicLink` (`appUrl`, UTMs, `isDeferred=true`, `clickId`).
5. Marks deferred consumed so a later launch does not re-fire.

If the current activity intent is already a Dashlink URL (installed tap), that wins and the referrer is skipped. That is why Android `getDynamicLink()` covers both a cold-start App Link and first-open recovery.

## iOS

`getDynamicLink()` calls `performDeferredCheckIfNeeded` only. It reads the pasteboard once, may show the system paste banner, and JSON-resolves with `match=pasteboard` and `sdk=ios`. A live Universal Link is not inside that call. Forward it with `handleUniversalLink`.

**Order matters on iOS:** call `handleUniversalLink` with the launch URL (if there is one) before `getDynamicLink()`. On iOS `getDynamicLink()` runs the deferred check, and if it runs first the SDK can't tell that the launch came from a link and may report it as a `deferred_miss`.

## Misses

An empty or missing Install Referrer (or one with no Dashlink short URL), an empty pasteboard, denied paste, or a URL that is not this app's Dynamic Link host is a miss. The native SDK marks deferred consumed, `getDynamicLink()` returns `null`, and the native SDK sends exactly one `deferred_miss` report per install (`POST https://{first Dynamic Link host, else dshl.in}/_dl/deferred-miss` with `reason=no_referrer` on Android or `reason=pasteboard_empty` on iOS, `X-API-Key`, no body, no `click_id`, no device identifiers). It is never sent on a later launch, when the app was opened by a link, or after a successful recovery.

On iOS a Dashlink URL whose resolve fails with a retryable error (408, 429, 5xx, timeout or network) is not a miss: `getDynamicLink()` rejects, and the next launch retries with the saved URL, up to 3 attempts or 72 hours.

A miss is expected when the user installed from store search rather than the Dynamic Link.

## What this is not

v1 is deterministic only (Play referrer or the iOS pasteboard). There is no IP/UA fingerprint and no recovery if the store URL never carried the click.
