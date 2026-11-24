# Social operations repair — 2026-11-24

Candidate build: `phantom-live-20261124-254`. Baseline: `2277785b` (November 7 build 253).

The owner requested actual social uploading, management and audience reporting. This batch addresses concrete implementation gaps; it does not establish that every provider or account is operational.

## Delivery and scheduling

- A native Facebook Page adapter publishes text or a single JPEG/PNG/GIF directly from the tenant-owned private original. The server resolves the selected Page and token, validates scopes, expiry, media ownership/retention and the 10 MB photo limit, and keeps credentials out of API results.
- Manager approval and dispatch are separate persisted transitions. A future approval remains scheduled; a 30-second worker claims approved due jobs. Historical schedules without a new explicit approval are excluded.
- Approval pins the selected Facebook Page. Changing the Page requires review and fresh approval. Known authorization/media expiry before the scheduled date blocks approval.
- Exclusive filesystem locks and durable dispatch claims prevent concurrent/restarted workers from sending the same publication twice. Unknown external outcomes remain held for reconciliation rather than automatically retried.
- A provider creation acknowledgment is stored as submitted. Only read-back `is_published` and the matching platform ID finalize native publication. Check publication performs GET requests only.
- The browser journals a stable, frozen publishing attempt before requests, without duplicating private inline photo bytes. Lost replies/reloads cannot generate a fresh ID or silently change the request.
- Submitted/in-progress publications cannot be cancelled only in PhantomForce. Managers can cancel unsent schedules; members can cancel only their own unapproved records. Approval checks authority for the selected business.
- Existing external-executor submissions and signed receipt contracts remain supported. URL/secret configuration is not a verified delivery. No executor implementation or working authorization for the other six networks is implied.

## Performance reporting and integrity

- Official YouTube/TikTok snapshots retain account/content identity, title, publication timestamp, public source URL, metric definitions and collection time.
- A tenant-scoped durable history keeps same-account observations through token refresh/reconnect. Disconnected or replacement accounts cannot expose the old account as current. In-flight authorization changes are rejected.
- Comparisons use one account and reporting window, with sample coverage and source links. Latest-video lifetime counters do not establish daily growth, audience demographics, sentiment, retention, conversion causality or best posting time.
- Empty Creator Hubs no longer generate activity. Exact untouched legacy samples are quarantined before removal; edited/user records remain. Storage failure preserves the original rows.
- Live labels require fresh data, current connection binding and successful status/sync verification. Old saved reports remain labeled accordingly.

## Verification

Tests use isolated temporary state, simulated official-provider responses and disposable headless browser sessions. They do not send actual posts or authorize production accounts.

- Publication lifecycle tests include cross-process claim races, restart persistence, dead-writer recovery, fast receipts, replay handling, cancellation and multiline captions.
- Native delivery tests check original image bytes, tenant ownership, actual receipt mapping, read-back failure/reconciliation, uncertain outcomes, due-only dispatch, destination changes and authorization expiry.
- HTTP tests check manager approval, repeated approval, cancellation and an owner of business A who is only a member of business B.
- History tests cover atomic persistence, identity/revision boundaries, provenance, null/zero, invalid/future timestamps and disconnected-account behavior.
- Frontend and browser checks cover empty workspaces, safe sample migration, schedule permission failure, freshness, source-linked comparisons and 320/390/1440 layouts.

Release gate, final candidate commit, deployment and live acceptance status are recorded separately after verification. A passing fixture suite must never be reported as a real social publication.

## Operational acceptance still required

1. Sign into the existing owner/admin account.
2. Configure the provider app and canonical callback through the supported owner setup flow, then authorize/select the actual business account.
3. Review one exact test post and destination before publishing; verify its real platform ID/public URL and collected performance.
4. Other networks, video delivery, demographic/retention reports and a unified comments/messages inbox require their respective adapters, permissions and acceptance tests. They are not completed by this batch.

Primary API references: [Facebook Page posts](https://developers.facebook.com/docs/pages-api/posts/), [Facebook Page photos](https://developers.facebook.com/docs/graph-api/reference/page/photos/), [YouTube videos.list](https://developers.google.com/youtube/v3/docs/videos/list), [TikTok video object](https://developers.tiktok.com/doc/tiktok-api-v2-video-object).
