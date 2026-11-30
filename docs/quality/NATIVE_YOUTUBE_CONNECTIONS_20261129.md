# Native YouTube connections — M9 release

This continues the active multi-workspace hub goal after deployed M8 commit
`81f5e784ab6d94e0c7f8f5475148bcb4c877cdf9`. App assets use build
`phantom-live-20261129-262`. The composed runtime, UI, private projections and
joint registry coverage are implemented. Activation remains independently off
by default. No real Google account grant or provider feed was established by
the synthetic fixtures; operator app configuration and actual consent remain
necessary before a workspace can connect.

## Connection and verification

Use the existing SocialSettings YouTube card and ConnectionCenter entry. An
independent `youtubeEnabled` configuration defaults to false; Gmail's existing
switch and storage remain stable. The operator configuration must preserve
`youtube-inbox` and `youtube-analytics` features when saving.

The authenticated opener binds the selected workspace, random connection record,
attempt identity/versions, login, nonce, client, feature and project authorization
fence before starting OAuth. A callback is accepted only by that exact opener.
The initial exchange uses the actual consumed-state receipt and selected-channel
proof. An exact uninstalled grant is then loaded for an actual refresh, followed
by fresh userinfo subject and `channels.list(mine=true)` verification. No existing
or legacy refresh token can substitute for the attempt's credential.

The coordinator reloads the current source under its project gate before accepting
the opaque refresh proof. It journals a bounded transaction before CAS-writing
the refreshed token bundle, then records the exact resulting credential revision.
Install requires that explicit final revision and accepted refresh verification;
the former assumption that every install equals the pre-connect revision plus one
is insufficient. Keep accepted authorization/install evidence distinct from
current credential refresh verification. Durable evidence never grants workspace
membership or permits arbitrary channel access.

Missing refresh tokens, subject/channel drift, scope loss or an interrupted
uninstalled connection require exact local compensation for that attempt's
binding and registry instances. Preserve installed peers, newer attempts, their
tokens and caches. Do not automatically revoke a shared Google principal/project.
No raw token bundle belongs in the lifecycle journal or browser storage.

## Multiple channels and registry coverage

Use one `yslot_<YouTube-domain tenant digest>.json` under the existing private
attempts root, with separate encryption and AAD domains. Preserve Gmail's
`gslot` filenames, hashes, keys and behavior. Bound the document to 20 connection
records with server-random 43-character record IDs. A whole-file revision provides
atomic CAS; each record has independent connection and pending versions plus
typed active/attempt/job state. Slots contain connection metadata, not tokens,
comments or analytics data. Reject duplicate active channel IDs within a workspace
and direct reconnect to the existing record. Never reuse a removed record ID.

Registry identity must include provider kind and, for YouTube, record ID. Use one
canonical component key `[kind, tenantId, recordId-or-null, active-or-attempt]`
for supersession, publication and cleanup. One channel's acknowledgement must not
retire another channel or Gmail. Provider-bearing data remains indexed before
publication with the existing one-use five-second lease and exact-instance CAS.

Combined namespace coverage must authenticate both Gmail and YouTube formats.
An empty child scan still needs sealed evidence that its namespace was checked;
a Gmail-only scan cannot attest complete registry coverage. Unknown/corrupt files
stay preserved and failed scans invalidate previous managed coverage with exact
revision/epoch CAS. Perform slot work between project claims and acknowledgements,
without nested project and slot locks. The existing serialized maintenance worker
remains the single maintenance driver.

Whole-document pending cleanup must preserve every unrelated YouTube record,
component, job and generation. Startup recovery uses strict typed `yslot` lock
and authenticated pending receipts under proven quiescence; a pending file never
establishes a connection or authorization.

Retired record IDs cannot identify a different channel. Same-channel shadow
reconnect retains the record while its exact old connection is eligible; a fully
removed connection requires a new random record ID. Reclaiming empty slots must
preserve outstanding indexed cleanup leases and cannot let an old writer recreate
the removed record. Saved analytics links therefore never silently retarget.

## Recurring verification and retention

Periodic verification is an activation requirement. The current [YouTube Developer
Policies](https://developers.google.com/youtube/terms/developer-policies) and
[policy guide](https://developers.google.com/youtube/terms/developer-policies-guide)
require periodic authorization checks and bounded storage of API data; encryption
does not create a channel-identifier retention exemption. Authorization-token
retention and authorized analytics allowances have separate conditions.

The existing serialized worker performs bounded verification, using a stable local
approver and a fresh database workspace-role check. A separate opaque worker
capability binds the exact published record, grant/resource epochs, credential and
binding revisions, project fence and job lease. It conveys no human login. Actual
refresh, userinfo and selected-channel verification run outside project gates;
acceptance uses exact current-source CAS. Normal manual refresh renews the same
authoritative verification deadline. The intended renewal interval is seven days,
with a hard deadline capped at 29 days.

Permanent permission or identity loss disables exposed data and new provider work.
An encrypted reconnect grace is capped at 24 hours and the original 29-day deadline.
Only an actually verified replacement for the same project/principal/channel can
authorize eligible committed data transfer during that grace. Missing background
approver permission pauses automated reads without extending the original deadline.
At expiry, exact local binding/cache/registry retirement covers active and completed
candidate identifiers, preserving other channels and workspaces. This is local
retirement; it is not a Google-wide consent-revocation claim.

## Workspace experience and validation

Expose channel metadata, comments and daily analytics as separate capabilities.
Cached GETs are read-only. Explicit sync uses the existing bounded comment/reply
and analytics transports, complete-stage promotion and encrypted cache. A partial
or unavailable provider read preserves committed data; missing metrics remain
unknown. Workspace changes discard stale browser requests and private state.
Publishing remains unavailable in this read-only connection flow.

Unified Inbox integration is request-local and actor-authorized. Native comments
must never enter the generic inbox's saved projector snapshots: its explicit
sync and triage paths otherwise persist complete projector bodies outside the
indexed encrypted Google cache. Merge private items only into the response;
dispatch their triage to the native cache and their explicit sync to the native
runtime. Linked analytics reads the same private cache and saves only a typed
nonprincipal connection-record/metric reference. Account removal and expiry
therefore have one durable Google data owner.

Required composed checks include actual consumed-state exchange plus refresh,
explicit final revision enforcement, crashes around refresh CAS/install/publication,
missing refresh and channel drift compensation, stale callbacks, cross-workspace
and cross-record isolation, preserved peers, both-format registry coverage,
pending safety and the existing mailbox/social/analytics release regressions.
All fixtures must use synthetic provider identities and isolated encrypted roots.

## Release verification

The full critical release gate passed **90/90** checks. This includes the actual
composed OAuth/refresh/install/publication flow, multi-channel runtime and HTTP
boundaries, failure and crash recovery, recurring verification, registry union,
private Inbox/Analytics projections, existing Gmail and social regressions, and
the shared app release checks. The browser suite passed 85 checks, including
320/390/1440-pixel layouts and disconnect from a partial connection.

Focused recovery checks passed 164 assertions on each of Windows PowerShell 5
and PowerShell 7, plus 35 startup checks. Transfer checks passed 32 assertions,
including source permission loss at the final publication boundary. Joint registry
inventory passed 17 assertions. Capacity checks exercised 21 actual connect/unlink
cycles without reusing a retired record identifier. Paused maintenance cleanup
passed 34 assertions with zero provider requests, preserving the independent
fresh channel while retiring the expired one. Full source TypeScript checking
passed; change-memory guards passed 689 checks before integration.

The deployment has encryption available but no configured Google OAuth clients.
Gmail and YouTube enable flags remain false. Fixture success demonstrates local
behavior; it does not establish app verification, provider approval, actual account
ownership or production feed acceptance. Record the exact deployed commit and
SourceDoctor outcome in the shared process vault after normal source sync.
