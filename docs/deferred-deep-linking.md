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

## Misses

An empty referrer, an empty pasteboard, or a URL that is not this app's Dynamic Link host is a miss. The native SDK still marks deferred consumed. There is no second chance on the next launch.

A miss is expected when the user installed from store search rather than the Dynamic Link.

## What this is not

v1 is deterministic only (Play referrer or the iOS pasteboard). There is no IP/UA fingerprint and no recovery if the store URL never carried the click.
