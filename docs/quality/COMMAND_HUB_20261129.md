# Multi-workspace operations inbox

Status: first release candidate passed 79/79 critical checks. Publication and production verification are pending. This document is not evidence of live provider authorization.

The owner requested a central PhantomForce hub with separate ChicagoShots, Hot Flash Docs and Gridiron Queens workspaces, incoming activity, source-specific analytics and extensible categories. Build on the existing organization boundary and navigation rather than creating a second dashboard shell.

## Implementation

- Existing `comms` route becomes Inbox. The original CRM email draft/sending view remains available under Email drafts. Existing CRM use of that view is unchanged.
- Hot Flash Docs and Gridiron Queens have dedicated profiles, production workflows, templates and analytics navigation. Profiles are presentation/policy, never membership grants. The additive bootstrap requires an exact existing verified platform owner and explicit tenant IDs. Retired Occasionally Odd is excluded and cannot be bootstrapped by this script.
- Inbox documents use exact authorized tenants, hashed filenames, schema/scope validation, atomic replacement, serialization/file locks, manager and entitlement checks, and optimistic versions. Manual entries cannot identify themselves as provider-imported items. Source identity deduplicates within a tenant. Saved triage is separate from source content.
- `GET /api/business-workspaces/inbox` projects local website inquiries and verified reply receipts in memory; it never creates or writes files or calls external providers. `POST .../sync` is the explicit manager synchronization action. Source errors preserve prior saved items.
- `POST .../items`, `PATCH .../items/:id`, `POST .../categories`, and `PATCH .../categories/:id` support manual notes, questions/reviews/concerns, triage, assignment, priority and custom category names. Writes never send messages or publish reviews.
- ChicagoShots website inquiries reuse the existing intake and CRM workflow. Email activity includes only verified reply events tied to saved sent-message receipts; this does not import a full mailbox.
- A bounded read-only YouTube comment reader verifies the selected channel and saved authorization revision, paginates replies, limits requests/time/items, and returns honest partial/error status. Only explicit synchronization calls it. The connection is rechecked before committing imported rows, so switching/reconnecting cannot attach stale account data.
- Production YouTube reader activation remains disabled unless `PHANTOMFORCE_YOUTUBE_INBOX_ENABLED=true`. Do not enable this flag until account identity and project-wide Google consent revocation/purge handling are accepted. The preparatory revocation helper is tested but is not wired into generic disconnect: Google revocation can invalidate all scopes granted to the project for the same Google user, including other brand connections. [Google revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).
- Cached YouTube comments have server-owned observation/expiry metadata, a conservative expiry ahead of the 30-day refresh/delete deadline, read-only hiding of expired content, explicit source cleanup, and an hourly validated retention sweep. Disconnect removes this workspace's cached YouTube comments. These controls are distinct from the still-gated project-wide authorization lifecycle. [YouTube data policy](https://developers.google.com/youtube/terms/developer-policies#handling-youtube-data-and-content).
- Social analytics and inbox capabilities are reported independently. Facebook/Instagram/TikTok/X/LinkedIn/Pinterest are not represented as having comment or message adapters. Missing connections are unavailable, not fabricated zero activity.

## Provider prerequisites

Current intake found all seven social providers unconfigured for the three requested brands. The optional Metricool ChatGPT connection is also unconfirmed and is not a backend integration.

- YouTube published video comments use the existing `youtube.readonly` permission; moderation and direct messages are excluded. [Comment threads](https://developers.google.com/youtube/v3/docs/commentThreads/list), [complete replies](https://developers.google.com/youtube/v3/docs/comments/list).
- Facebook user-generated Page comments require `pages_read_user_content` in addition to the current Page permissions. [Page comments](https://developers.facebook.com/docs/graph-api/reference/page-post/comments/).
- Instagram comments require `instagram_manage_comments` for the existing Facebook Login connection path. [Comment moderation](https://developers.facebook.com/documentation/instagram-platform/comment-moderation).
- Full Gmail content requires a distinct account authorization with `gmail.readonly`, resource binding and incremental history synchronization. Existing social Google grants do not authorize a mailbox. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes).
- Google Business reviews require approved API access, a managed verified location and `business.manage`; this is a separate future integration. [Reviews](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews/list).

## Verification

Focused tests use disposable documents and simulated providers. They establish behavior, not actual account connectivity. Checks cover tenant/role/header isolation, manual-source provenance, source deduplication and failures, concurrent writes, optimistic conflicts, corrupted state, stale workspace responses, safe rendering/links, channel binding, bounded reply pagination and reconnection races.

Baseline deployment/source preflight passed on clean canonical main `82609b309dbbadd23db1c068ea3b883477104b09`. The nominal editing checkout was stale and dirty with unrelated work, so this release uses `G:/Codex/Documents/Codex/worktrees/phantomforce-command-hub-20261129`. Production remains serve/sync only.

Desktop Computer Use stopped because it could not determine the browser URL with sufficient confidence. No account credentials or authorization dialogs were automated. Keep interactive real-account acceptance distinct from repository fixture checks.

The new UI fixture passed 15 layouts at 320, 390 and 1440 pixels, including manager/member, empty/error, category create/rename, manual entries, triage, optimistic conflicts and stale switching. The pure client suite passed 62 checks; the YouTube reader passed 59 assertions and the preparatory revocation helper passed 29. The full-app business integration suite passed 79 assertions, including an actual routed two-brand inbox read/write denial journey. Full release log: `tmp/command-hub-release-critical.log`. Independent review then found and fixed disappearing sync diagnostics and starvation of later retention documents; focused client/browser/store checks were repeated after those corrections. Retention uses root-bound continuation batches with a worker time budget and explicit shutdown cleanup.

Coverage limit: the initial ChicagoShots inquiry projection uses the existing source reader's most recent 200 records. The interface reports this limit. Complete-source pagination and durable review intake are subsequent work, not a claim that every historical interaction is already imported.

## Next milestones

1. Complete provider-cache expiry, release checks and the first deployment; add the two brand organizations/memberships using the verified owner without changing existing roles or records.
2. Configure official provider applications and select each brand's exact accounts; complete real read-only acceptance before presenting a feed as live.
3. Add separate authorized mailbox readers and Facebook/Instagram comment adapters with capability-specific grants, resource binding, cursors and retention.
4. Replace ChicagoShots mailto review capture with protected durable feedback intake; preserve publication consent and do not automatically publish quotations.
5. Add multiple accounts per platform, provider-backed review sources, appropriate activity alerts and more workspace-specific reporting.
