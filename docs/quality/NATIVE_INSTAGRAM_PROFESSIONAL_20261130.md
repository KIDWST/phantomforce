# Instagram professional accounts — M15

Status: **release verified**. The previous deployed baseline was M14,
`113fbce02c6392b83b26fb2afbd12225a69c27bf`, build
`phantom-live-20261130-266`. The release app build is
`phantom-live-20261130-267`. The complete critical gate passes **100/100**,
including production build, TypeScript, native service/HTTP and browser checks.
Canonical deployment evidence is recorded separately in the shared process vault.
The persistent multi-workspace goal remains ACTIVE. Synthetic fixtures do not
establish a real Meta application, account grant or provider subscription.

## Connection and credential custody

This slice supports Page-linked Instagram professional accounts through
**Facebook Login**, using the reviewed Graph **v27.0** contract. Unified Login and
Instagram Login are not activated by it. Existing Facebook Page connections keep
their own records, consent, credentials and observations.

Instagram reads use the original **Facebook User token**, retained only after the
actual consumed Instagram authorization performs the server-side short-to-long
exchange. Its sealed provenance records `facebook_user_instagram`, actual token
type `USER`, the authorization nonce, raw token SHA-256 and exchange time. An
arbitrary short token, a Page token or an unrelated Facebook grant cannot supply
this purpose. The original User token remains encrypted in the same private Meta
app document; the linked Page credential has a separate purpose and is not a
fallback reader credential.

Each operation verifies the current User token's app, Facebook login ASID, granted
scopes and granular targets, then reloads Page tasks with that same User token,
rechecks the parent Page-to-Instagram link and verifies the exact Instagram
identity. Proofs bind the workspace, record, authorization nonce, credentials,
epochs and revisions. They are live, bounded in-memory capabilities; serialized
or cloned objects cannot authorize a commit. Actual narrowed token/data-access
deadlines constrain the result even if an earlier selection had a longer expiry.

The four requested flags are independent: **comments**, **media**, **analytics**
and **live updates**. They default off in the shared app configuration; omitting
Instagram configuration preserves existing flags. Actual granted scopes, exact
Page tasks, app configuration and the selected record's explicit intent constrain
each effective capability. Broad scopes do not silently enable an unrequested
feature. Unsupported Business Manager role paths remain unavailable rather than
adding broad management scopes or guessing a permission alias.

Facebook long-lived User tokens generally last about 60 days. This implementation
honors actual token and data-access expiry and requires fresh authorization when
needed. It does not promise perpetual headless refresh or use a Google-style
refresh token. [Meta's long-lived token guide](https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived).

## What the workspace can observe

Comments polling covers accessible top-level comments and **separately paginated
replies** on bounded owned media. A continuation rechecks media ownership and the
parent-comment relationship before accepting resumed bodies. The reader does not
follow provider `paging.next` URLs. It has a fixed Graph origin, denied redirects,
bounded response bytes, time and requests, and source-bound continuation state.
Authentication, scope denial and throttling stop the current transport.

The private sample is bounded to 100 media and 1,000 comment/reply identities per
record, with 12 requests per reader invocation including fresh verification.
Ordinary budget exhaustion can continue internally. `pauseKind: limit` identifies
a verified bounded sample; `unavailable` identifies an ownership, metadata or
cursor failure and cannot establish successful bounded publication. Even a
completed scan is not a promise of complete account history. Stories are outside
this media slice. [Comments](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments),
[replies](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment/replies),
[media discovery](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media).

Media `like_count` is an individually dated **snapshot**. Explicit measured zero
is valid; hidden, absent or malformed counts are unavailable. A previous saved
observation keeps its original observation time and expiry when a newer request
cannot produce a value. The slice does not infer reactor identities, daily Likes,
whole-account totals or per-media Views. Broader promoted/cross-surface fields are
not substituted for this count. [Media fields](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media).

Account Insights use an exact requested interval, normally the last **seven
complete UTC days**, represented as `[rangeStart, rangeEnd)`. The reader accepts
one to seven whole UTC days and converts the exclusive end to the provider's
inclusive `until` by subtracting one second.

| Metric | Stored reporting meaning |
| --- | --- |
| Account reach | `period=day`, `metric_type=time_series`; retain only returned observations and their actual provider `periodEndAt`, including non-midnight UTC boundaries. |
| Account Likes | `period=day`, `metric_type=total_value`; one observation of the exact requested range, with no daily point or invented period end. |
| Account Views | The same range-total contract as account Likes, with its own availability and observation time. |

Missing reports stay unavailable; sparse series are not padded with zero. A
successful metric does not make a different missing metric available. An opaque
metric reference binds its ID, mode, period and exact range, so a saved source is
not silently retargeted to another reporting interval. No media Insights request
or deprecated `impressions` source is included. Provider reporting may lag; it is
not real-time traffic. [Account Insights reference](https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights),
[media Insights reference](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights).

## Isolation, expiry and background work

Credentials, provider identifiers, comments, triage, cursors, stages, media and
Insights observations remain in the authenticated encrypted app document. Public
views use opaque record/item/media/metric references. Inbox and Analytics adapters
project authorized cached data for the current request; they do not copy native
bodies or metric rows into generic stores, and cached GETs do not call Meta.

Fresh database authority and exact current source/version fences protect reads,
publication and final responses. Sharing is an explicit record setting. A
request-local capability from one workspace, record or operation cannot authorize
another. Explicit endpoint scope loss blocks that feature; a generic successful
identity check cannot restore a denied endpoint.

Observations expire independently **29 days after their actual observation**.
Successful identity verification does not renew old comments, counts or Insights.
This is the product's conservative retention cap, not a claim that Meta imposes a
universal 29-day requirement. Continuation stages expire after 15 minutes. App
capacity is also bounded, including 100 records, 5,000 committed comment/reply
items, 2,000 staged items and 1,000 media rows; capacity is reported rather than
silently evicting unrelated records.

The existing serialized maintenance worker performs bounded work with a stable
local approver and a fresh workspace role check, without fabricating or borrowing
a human session. Verification is scheduled at 12 hours; private read eligibility
has a hard 24-hour verification deadline, further bounded by actual User-token
and data-access expiry. Deadline cleanup removes the exact local record and its
owned copies. Automatic content polling requires the record's opt-in; the Page
token's expiry is not treated as the User polling credential's expiry.

An approved, unpaused continuation is scheduled within 15 seconds rather than
waiting for the next 12-hour verification. A selected record receives at most two
bounded chunks per worker turn within the controller's existing abort deadline.
Comments and media continue independently: denied Insights or a paused media
sample cannot starve an eligible comments checkpoint. Opt-out, changed approval,
role loss and abort stop further content work. The 15-minute stage lifetime and
per-reader request bounds remain in effect.

Publication preserves current committed triage and relationship identity when a
note changes between scan batches. A reply requires its exact parent to remain
readable; triage checks that relationship again after the final asynchronous
authority check before writing, so expiry cannot mutate hidden reply notes.

## Signed callbacks and live-update limitation

The shared callback pipeline validates raw-byte signatures with the current app
secret and acknowledges only durable acceptance. Known, consented Instagram
deliveries can enqueue bounded invalidation for approved polling. Callback text
is not inserted as a created-time comment, delivery time is not invented as
comment creation time, and events do not become counters or historical backfill.

The Facebook login ASID, parent Page ID, Instagram account ID and commenter
Instagram-scoped ID are distinct namespaces. Deauthorization/deletion removes
proven ASID-owned grants, records, candidates and credential copies. An unmapped
comment author cannot be equated to that login subject. Where that mapping is
unavailable, the durable peer-content privacy barrier clears or hides affected
comment content while preserving unrelated peer credentials and safe aggregates;
the system does not claim complete identity resolution or broad remote revocation.
[Comment identity reference](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment).

**Live subscription completeness remains unresolved.** The Instagram webhook setup
guide describes a Page subscription write, while the v27 Page `subscribed_apps`
reference explicitly says that `subscribed_fields` cannot configure Instagram
webhooks and directs configuration to the app dashboard. The implementation makes
no guessed subscription POST and does not alter existing Facebook feed/ratings
subscriptions. Requested live updates therefore remain attention/unavailable;
successful REST polling or observed signed delivery alone does not establish a
complete subscription. Required app mode, access review and actual delivery must
be verified separately. [Instagram setup guide](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup),
[webhook permission matrix](https://developers.facebook.com/documentation/instagram-platform/webhooks/fields),
[Page subscription reference](https://developers.facebook.com/docs/graph-api/reference/page/subscribed_apps/).

Endpoint-specific comments/media/Insights references require the Facebook User
token, while the general comment-moderation guide lists a Page token. The reader
uses the endpoint-specific User-token contract and records this documentation
discrepancy rather than assuming interchangeability. The differing conditional
Business Manager scope lists and the replies reference's singular
`page_read_engagement` spelling are likewise not converted into guessed grants.
[General moderation guide](https://developers.facebook.com/documentation/instagram-platform/comment-moderation),
[task mapping](https://developers.facebook.com/documentation/instagram-platform/overview#tasks).

## Verification and activation

The complete release gate passed **100/100**, including production build, server
TypeScript, change memory, existing Facebook/Google behavior, actual native
HTTP/encrypted-service compositions and mobile/desktop browser coverage.
All M15 fixture TypeScript checks also passed. Change memory passed **788**.
The following focused fixture results came from that completed gate; repeated
reader request invariants are assertions rather than independent user scenarios:

- PASS static privacy: actual HTTP server with synthetic files and actual Instagram relay; uncacheable/referrer-free/frame-denied callback and missing-file404 protections; public assets/downloads/mod configs preserved; private roots, Windows/encoding aliases, traversal, directory-index and outside/private junctions denied.
- PASS native Meta peer candidate privacy: 24 actual encrypted consent/cleanup/revalidation checks; synthetic provider only.
- PASS native Instagram reader: 6432 fixed-transport/proof/continuation checks; synthetic provider only.
- PASS native Instagram foundation: 86 actual encrypted source-purpose/namespace/expiry checks; synthetic provider only.
- PASS native Instagram service: 42 actual custody/OAuth/proof/cache/worker checks; synthetic provider only.
- PASS native Instagram boundaries: 67 actual purpose/privacy/retention/capacity/publication checks; synthetic provider only.
- PASS native Instagram crash recovery: 17 actual subprocess/fsync/startup/recovery checks; synthetic provider only.
- PASS native Instagram bounded comments: 224 actual sample/pause/visibility/triage checks; synthetic provider only.
- PASS native Instagram auto continuation: 139 actual cadence/approval/opt-out/abort checks; synthetic provider only.
- PASS native-instagram-routes: 72 checks; synthetic fixture only.
- PASS native-instagram-projections: 40 checks; synthetic fixture only.
- PASS native-instagram-client-http: 52 checks; synthetic fixture only.
- PASS native-instagram-reply-visibility: 24 checks; synthetic fixture only.
- PASS instagram-callback: 22 checks; synthetic fixture only.
- PASS instagram-client: 58 checks; synthetic fixture only.
- PASS instagram-settings: 19 checks; synthetic fixture only.
- PASS instagram-browser: 91 checks; synthetic fixture only.

Canonical deployment requires the exact source commit, normal Sync, SourceDoctor,
public build/manifest and private-route probes, plus both Google and Meta startup
readiness. The sanitized deployment receipt belongs in the shared process vault.

Before claiming real-account readiness, separately establish the actual Meta app
configuration and reviewed permissions, public privacy/deletion details, a fresh
real professional-account grant, exact Page/account/task evidence, token/data
expiry, actual cached reads and unavailable behavior. Resolve or truthfully retain
the live-subscription limitation. Synthetic fixtures do not prove external app
approval, ownership, provider behavior or delivery. No real-account/provider
operation was performed to produce this document.
