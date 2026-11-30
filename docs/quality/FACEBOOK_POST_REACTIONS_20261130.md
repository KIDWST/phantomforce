# Facebook post reaction snapshots — M14

Status: **release verified**. The previous deployed baseline was
`f633b16e819270cc9b0cfb90d81847723d98b755`, build
`phantom-live-20261129-265`. The persistent multi-workspace goal remains active.
The release app build is `phantom-live-20261130-266`.

## What the workspace can show

Each authorized Facebook Page has a provider-free saved-post view and an explicit
bounded reaction sync. Each accessible published Page-owned post can show current
total reactions and **Likes including Care**, with independent observation times,
availability and expiry. Measured zero is distinct from unavailable data. If a
new check fails, a previous saved value keeps its original timestamp and expiry.
Counts may decrease. They are snapshots, not daily reaction flows or complete
Page totals, and do not establish the identities of people who reacted.

Only the latest observation of each count is retained initially. The post sample
is bounded to 100 posts per connection and 1,000 per app. It covers accessible
owned posts in the saved 29-day window; ranking, permission limitations and scan
limits keep coverage explicitly partial. No silent tail eviction or identifier
retargeting turns a different post into an old saved source.
Reaction refresh is explicit in this slice. The existing Inbox auto-sync option
does not imply automatic post-count polling.

## Permission and custody

The first-class `facebook.post_reactions.read` capability is separate from Page
Insights. New explicit analytics consent requests the feed scopes as well as
Insights scopes; withholding `read_insights` can still yield an independently
verified reaction capability. Existing grants are not relabeled or upgraded by
their broad token scopes. An old connection requires explicit reconnect before
the new reaction source may perform provider reads.

An existing M13 app catalog can support that explicit new consent only when its
encrypted native analytics group is enabled and the app already permits Page
Insights. The new attempt records the separate reaction purpose. The app catalog
and old bindings are not silently changed. Disabled or cold foundation state
cannot use this compatibility path.

The reader verifies the current token app/principal/target scopes and Page
identity, then applies exact feed task evidence from the installed authorization.
It does not claim to freshly reload task assignments on each read. Explicit NPE
task aliases are an application mapping; the actual current Graph requests must
still succeed before a count is accepted.

Reaction posts, private provider IDs, cursors, count observations and permission
state live in the same encrypted app document as M13. The UI and saved custom
charts use opaque post references. Request-local projections and final exact
resource/role/expiry guards protect held results after asynchronous authority
checks. App-scoped human privacy callbacks remove proven owned copies; independent
safe peer aggregates retain their existing authority.

Explicit endpoint permission denial pauses reaction access. A generic successful
profile check cannot reactivate a source blocked by an actual count endpoint.
Authentication, scope denial and rate limits stop the current transport rather
than continuing to the next field, including terminal HTTP statuses with malformed
or non-JSON bodies. Ordinary unavailable post fields remain distinct from zero.

## Analytics without expanding the picker

The picker retains its 200-per-adapter and 500-total candidate limits. The post
adapter advertises at most 100 recent posts. An exact optional resolver can select
an authorized post outside that sample by its tenant-bound candidate ID, including
from a post's **Track snapshot** control. Linked creation and saved projection
validate the issuing adapter and exact typed reference, with current source fences
at mutation admission and final response. A missing or retired post fails closed;
native values and content are not copied into the generic Analytics store.
Existing saved sources resolve against their own validated adapter snapshot even
when an unrelated adapter fails or the aggregate picker reaches its capacity.

## Verification and activation

Focused checks cover the real fixed transport, explicit zero and malformed counts,
partial consent, legacy catalog compatibility, original binding preservation,
pagination/scan bounds, independent timestamps, scope loss, HTTP rate limits,
opaque source resolution, late revocation and mobile/desktop rendering. The
complete release gate passes **98/98**, including production build and all new
service, legacy-upgrade, retention, boundary, HTTP and browser fixtures. Focused
evidence includes fixed reader 394, explicit authorization 14, actual encrypted
M13 upgrade 42, service 47, boundaries 57, exact resolver 175, post projections 40,
actual client/HTTP/encrypted-service composition 61, browser 131 and client 32.
Source and isolated fixture TypeScript pass; change memory passes 765.

Final deployment needs canonical preflight, fetch/rebase/push, normal Sync,
SourceDoctor, exact commit/build/contracts and both startup readiness checks.
The sanitized deployment receipt belongs in the shared process vault.

No real Meta application registration, account grant or provider feed has been
established by these synthetic fixtures. Public policy/operator details and real
account onboarding remain separate activation prerequisites. Instagram and other
networks remain subsequent work.

## Primary contract references

- [Post reactions](https://developers.facebook.com/docs/graph-api/reference/post/reactions)
- [Object reactions and LIKE/Care semantics](https://developers.facebook.com/docs/graph-api/reference/object/reactions/)
- [Page feed permissions and coverage](https://developers.facebook.com/docs/graph-api/reference/page/feed/)
- [Current Page task enum](https://developers.facebook.com/docs/graph-api/reference/page/assigned_users/)
- [Rate limits](https://developers.facebook.com/docs/graph-api/overview/rate-limiting/)
- [Error handling](https://developers.facebook.com/docs/graph-api/guides/error-handling/)
