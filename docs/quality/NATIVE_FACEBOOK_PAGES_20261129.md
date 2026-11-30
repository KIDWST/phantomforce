# Native Facebook Pages — M13

Status: **release verified**. The prior deployed baseline was
`87c69c9bffffc1ddd4c5f87ae1276928b7b1d7e6`, build
`phantom-live-20261129-264`, with the M12 release gate passing 96/96.
The release candidate uses `phantom-live-20261129-265`. Component fixtures do not
establish a real account grant. Deployment evidence is recorded separately below.

## Account setup and workspace separation

The platform owner configures one Meta application through the authenticated
Meta setup dialog. App secrets and the webhook verification token enter a bounded
JSON POST and are never returned by configuration GETs or stored in the browser.
The OAuth redirect is fixed to
`https://app.phantomforce.online/app/meta-callback.html`.

Each workspace owner/admin then starts Facebook authorization, chooses a Page,
and explicitly chooses recurring synchronization and optional workspace sharing.
The selected Page and approving user are verified before installation. Other
workspace members can read only explicitly shared Pages; platform ownership is
not private workspace permission. Read-only synchronization does not enable
publishing, sending, moderation or provider-side replies.

One encrypted app document owns configuration, grants, candidates, Page records,
cached items/metrics, staged pagination, triage, worker claims and callback
receipts. There is no separate provider-bearing record catalog or generic Inbox
copy. The controller discovers an app envelope, then authenticates its contents;
a filename, header or display name is never account authority. A second app,
unknown files, invalid ciphertext or uncertain pending state pauses activation.

The Meta master key uses an independent purpose and Windows CurrentUser DPAPI
entropy. Runtime reads cannot bootstrap a key. Controlled startup can initialize
only an empty store, preserving unknown files and original keys. Google roots,
credentials and authorization proofs remain separate.

## Authorized activity and analytics

The reader uses an explicit Graph v27.0 allowlist and fixed Graph origin. It
validates token app/principal, actual Page identity, scope targets and
operation-specific task evidence. It reconstructs pagination requests from
bounded opaque cursors and never follows a provider's `paging.next` URL.
Meta released v27 on November 4, 2026. Older-version availability alone does not
establish that a newly configured application is eligible to use it; first-use
history also matters. This candidate was updated from the earlier v26 design
before activation. Changelog review is compatibility evidence rather than a real
account acceptance test. See the [v27 changelog](https://developers.facebook.com/documentation/development/graph-api/changelog/version27.0)
and [Graph versioning guide](https://developers.facebook.com/docs/graph-api/guides/versioning/).

Comment batches cover accessible comments/replies on published Page-owned feed
posts created within the saved window. Coverage remains partial and excludes
older posts, ads, Reels and unavailable threads. A normal bounded batch is
resumable; a hard scan/capacity limit is an explicit pause. Continuation binds the
original app, workspace, record, binding, epoch and cache baseline while commit
checks the current document revision. Provider bodies are literal bounded text.

The supported metrics are Page followers, media views and post engagements,
subject to actual current provider responses. Followers retain snapshot
semantics. Provider period-end instants and literal reporting dates are retained;
missing or retired metrics are unavailable rather than substituted zeros. Native
observations stay in encrypted custody; saved custom charts contain typed opaque
record references and user-supplied configuration only.

Historical recommendation reads remain unavailable on current Graph versions.
Forward recommendation events require actual app and Page subscription readback,
a valid raw-body signature, a known authorized Page and a strictly validated
payload. Unsupported, missing or unordered updates must not fabricate content.
See the [Recommendation reference](https://developers.facebook.com/docs/graph-api/reference/recommendation/)
and [Page webhook reference](https://developers.facebook.com/docs/graph-api/webhooks/reference/page/).

Private Inbox and Analytics projections exist only for the current request.
After other sources and final database authority checks finish, synchronous
exact-document fences suppress stale private bodies, candidate metadata and
points. A changed Facebook source must preserve unrelated authorized sources.
Private triage needs the same final protection after its outer request awaits;
an uncertain response does not imply that an accepted mutation was rolled back.

## Maintenance and privacy

The API process owns one bounded maintenance loop. Stable current workspace
management approval authorizes recurring verification; no human JWT is borrowed
by a worker. The product targets verification every 12 hours and gates stale
access after 24 hours. The 29-day data ceiling is a product retention bound,
not an asserted provider retention permission. Rechecking token identity does
not renew the observation time of untouched comment bodies.

Signed webhook, deauthorization and deletion endpoints retain app-secret
verification independently of disabled provider reads. Success acknowledgments
require durable acceptance. Human app-scoped IDs are never equated with Page
comment-author IDs or Unified business integration identities. Proven owned
grants and copies are removed; unresolved peer-content identity mapping requires
a persistent privacy repair barrier while preserving independent grants and
safe aggregates. Status receipts reveal no principal or provider content.

The launcher authenticates pending documents and exact lock families while all
writers are quiescent. A fresh startup generation is process evidence; durable
`.env` preferences cannot supply readiness. Unknown, corrupt or unowned files
are preserved. Unified Login and Instagram activation are outside this candidate.

## Verification status

Actual service fixtures exercise authorization, encrypted candidate installation,
selected Page verification, staged/cache commits, Inbox/Analytics projections,
approved recurring verification, signed deletion and restart. They also exercise
feature-specific scope loss, cross-workspace Page bindings, stale observation
expiry, role changes after asynchronous reads, replaced OS locks and subprocess
crash recovery. Provider responses are synthetic throughout these checks.

Focused evidence includes encryption/authority 35, reader 53, operator HTTP 20,
controller 20, post-publication authority 14, service 54, adverse boundaries 55,
subprocess recovery 15, callback proof 70, callback HTTP 51, pure callback state
172, composed encrypted callback/restart 56, startup 49, private response fences
33 and Analytics final view 17. The public gateway fixture passes 8 actual HTTP
checks, including a signed 7 MiB webhook and rejection above the 8 MiB limit.
The original YouTube recovery suite remains intact and adds three assertions
for an accepted encrypted MAIN cache while its coordinator acknowledgment is
pending. The full native YouTube suite passes.

Strict source TypeScript and the production build pass. Local change memory
passes 749 checks. The complete critical release gate passes **98/98**, including the repaired
browser fixture that waits for the actual workspace response before asserting
selection state. Facebook UI punctuation is checked without encoding corruption. Canonical preflight passed against
the clean M12 deployment. No real Meta application, account grant, provider read
or production data mutation has been performed by these synthetic fixtures.

## Remaining activation and product work

Real use requires a configured Meta application, its exact redirect/callback
registration, applicable published policies, permissions/access approval and
each workspace manager's account consent and Page selection. Existing workspace
memberships do not establish any of those provider prerequisites. Credentials
belong in the authenticated private setup dialog, never in chat or process notes.

This release does not activate Instagram, Unified Login, direct messages,
provider-side replies, publishing or historical recommendations. Post reaction
snapshots and Instagram professional accounts are subsequent work; missing
provider data must remain unavailable rather than be presented as zero or as a
connected source.

## Canonical deployment verification

The deployment receipt belongs in the shared PhantomForce Command Center process
note after canonical Sync, SourceDoctor and live probes finish. Verify the exact
pushed commit, build 265, contracts fingerprint, clean main and sync manifest;
require both Google and Meta startup maintenance ready. A successful Sync command
alone is insufficient. Missing app configuration must remain unconfigured.
