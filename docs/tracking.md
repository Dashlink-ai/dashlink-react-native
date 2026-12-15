# Tracking

The store 302 is the **click**. SDK JSON resolve is an **outcome on that click** when `click_id` matches, not a second campaign click. This package forwards the native SDK result. It does not publish its own events.

| Event | When | Join |
|---|---|---|
| `store_redirect` | Browser path, app missing | Edge mints `click_id` |
| `deferred_open` | First open, referrer or pasteboard recovered | Same `click_id` |
| `deferred_miss` | First open, no Dashlink URL in the referrer or on the pasteboard | One native miss report per install; no `click_id`, so no join |
| `app_open` | Installed tap, JSON resolve | New `click_id` |

`PendingDynamicLink` fields: `appUrl`, `destinationUrl`, `fallbackUrl`, `clickId`, `isDeferred`, `matchType`, `outcome`, `utmSource`, `utmMedium`, `utmCampaign`, `shortUrl`.

JSON resolve sends `X-API-Key` (the Dynamic Link key). Outcomes publish only when that key's organization matches the shortlink. Replay of the same `click_id` still returns `appUrl` but does not publish a second `deferred_open`.

Campaign totals should unique-count by `click_id`. Do not add `deferred_open` to click volume.

This wrapper is not SKAdNetwork, Branch, or AppsFlyer. It joins a Dashlink tap to first open. Paid-install attribution still needs an MMP.
