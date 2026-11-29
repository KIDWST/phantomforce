# Shared workspace analytics and native Google data — M6

This is another milestone toward the full multi-workspace operations hub. It
does not establish live social accounts or finish the overall goal.

## Shared analytics

Custom analytics sources move from one browser into a durable tenant-scoped
registry. Current workspace members can read; a current owner/admin with write
entitlement can create, edit, archive, restore and record values. The API checks
the real login and exact selected workspace, including after asynchronous work.

Manual sources distinguish snapshots from daily totals. Snapshots are never
summed, real zero remains zero, and absent dates remain gaps. Linked sources use
typed, server-controlled projections of already saved workspace records; a
custom source cannot become a provider token or arbitrary URL fetch. Counts of
saved records do not imply publication, delivery, payment or a connected feed.

Existing browser copies remain intact. Their values and workspace assignment
are reviewed before an explicit, idempotent import; ambiguous global copies are
labelled unassigned and never silently shared. Source versions and atomic writes
protect concurrent edits. Missing/corrupt/unavailable storage is not an empty
successful result. Private data roots cannot resolve into public static paths.

## Native startup inventory

WMI is replaced for Google writer discovery by a bounded native Windows reader.
It reads only documented process metadata and the published command-line
structures, using pinned process identity, image and creation-time checks.
Private command lines stay inside bounded process IPC and are never logged.

The reader is currently limited to native AMD64 processes. Unsupported layouts,
denied or malformed reads, changing metadata, overflow and timeouts remain an
incomplete inventory. Microsoft warns that its process structures can change;
the feature does not guess through an unsupported result.

A relative script argument cannot prove a current directory. Relative API
entries require the exact private root/port identity receipt; relative bootstrap
entries pause Google. Future launches use an absolute entry path with Windows
argument quoting. All recovery still requires the startup mutex, verified stopped
writers and fresh post-stop snapshots. There is no online stale-lock deletion.

## YouTube transport and data lifecycle

Native reads verify the access token's Google user-info subject and the channel
returned by `channels.list(mine=true)`. A public handle, Google email, PF role or
YouTube Studio invitation never substitutes for that proof. This verifies the
selected OAuth channel context; it does not enumerate every Brand Account.

Published comments and replies use bounded resumable checkpoints. Completing a
recent top-level-thread window does not cover replies to older threads,
community posts, DMs, moderation or complete historical activity. Disabled or
partial results do not promote an empty/full snapshot. Daily analytics requires
both actual YouTube and Analytics read scopes, preserves Pacific reporting dates
and distinguishes processing gaps from zero. No publishing or sending occurs.

The private cache encrypts comments, likes, profile data, analytics, triage and
continuations. Live project capabilities and current workspace authorization are
separate checks. Typed staged commits, CAS versions, expiry and indexed recovery
preserve the committed snapshot on failures. API records expire within a 29-day
margin; staging expires after 24 hours. Shared project revocation must account
for Gmail and every indexed YouTube resource before claiming local completion.

Selected channels receive separate authorization contexts inside the same
project/client/principal. Existing uncontexted Gmail credential identifiers are
unchanged. Adding or refreshing one channel cannot replace another channel's
token bundle or borrow its refresh token. Project/principal revocation continues
to cover every client, channel context and workspace. The live channel proof is
checked against the exact tokens and predicted credential revision before the
connection intent, and against the stored bundle before installation. A local
disconnect retires the resource epoch and binding revision; reactivation requires
both a new binding revision and epoch. Comment-window comparisons use actual
instants, including timestamps with different offsets.

Interrupted writes use one deterministic encrypted pending file per known
resource. Under the exclusive leaf lock, normal writes, expiry and purge verify
its exact project/group/family/binding/epoch and current-or-next revision before
removing it. Quiescent startup authenticates that same indexed file and passes
only an exact path, ciphertext hash and size into private recovery. Windows
recovery verifies those values through the same exclusive file handle before
disposition. Unknown, partial or corrupt pending files remain preserved and
require repair; they cannot yield a successful cleanup receipt. Bounded internal
retention can reconcile an interrupted cache intent from unchanged ciphertext
or authenticated next-revision evidence without borrowing a human login. It
does not complete OAuth, remote revocation or other unknown intents.

The current [YouTube Developer Policies](https://developers.google.com/youtube/terms/developer-policies),
III.D.3 and III.E.4, require other cached API data to be refreshed or deleted
within 30 days. Authorized analytics/statistics have a longer-retention allowance
with authorization reconfirmed every 30 days. In-app consent revocation requires
immediate programmatic token revocation and Authorized Data deletion as soon as
possible, within seven days. Revocation through Google's permissions page requires
deletion as soon as possible, within 30 days; user deletion/prevent-access requests
have a seven-day deadline. A workspace unlink is a local operation and must not be
presented as Google consent revocation. Google documents that [token revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)
removes granted scopes across clients in the project.

The encrypted journal currently retains raw channel/ownership locators after
content purge. No explicit policy exemption was found for encrypted locators.
Our engineering requirement before activation: compact completed YouTube
journal/vault records; remove raw identifiers and ownership mappings; preserve
independently authorized Gmail records. Keep bounded operational receipts with
opaque retirement references, epochs, revisions and completion state. Hashing
minimizes retained information, without a documented indefinite-retention exemption.

Official help notes that [Brand Account tools can select the wrong/default channel](https://support.google.com/youtube/answer/3046478?hl=en)
and [Studio invitations do not grant YouTube API access](https://support.google.com/youtube/answer/9481328?hl=en).
Google documents [refreshing access tokens without renewed consent](https://developers.google.com/youtube/data/guides/authentication),
but we found no explicit guarantee that a selected Brand Account context persists
through refresh. A cache fixture is not evidence of that provider behavior.

YouTube activation remains off until the account/runtime/UI and complete data
lifecycle are composed and verified. Legacy plaintext Google credentials are not
copied into the native system, and the older optional reader stays disabled.

Required before activation:

- Demonstrate actual authorization and refresh for each selected channel, checking
  the verified principal, granted scopes and exact `channels.list(mine=true)` match
  after both exchanges; reject mismatches.
- Compose the account runtime and workspace UI with truthful committed/staged
  coverage and separate unlink/revoke controls.
- Schedule and verify native expiry, including interrupted-write cleanup.
- Verify scoped content and raw-locator purge across cache, journal and vault,
  including disconnect, revocation and resumable recovery.

## Remaining goal work

Actual Google app/account authorization, native YouTube connection/feed UI,
multiple mailboxes, explicit shared-resource routing, paged larger caches,
Outlook, additional incoming social adapters, public review providers, verified
Hot Flash Docs/Gridiron Queens websites and account mappings remain in scope.
The existing seven social analytics adapters do not prove real account grants.

## Verification

Initial commit `34f735c` / build `phantom-live-20261129-261` passed all **87/87 release checks**,
including build/typecheck, existing workspace/mail/social boundaries and the
new suites. Focused results: shared analytics 83 server, 54 client and 88 browser
checks; YouTube 122 transport, 70 cache and 100 lifecycle checks; Google
foundation/mailbox 1,005 checks. Browser checks used 320, 390 and 1440-pixel
layouts plus desktop-to-phone resize, with root visual inspection.

Windows PowerShell 5.1 and PowerShell 7 each passed 30 native-inventory, 57
launcher and 83 recovery checks. Real owned child processes were interrupted
after encrypted pending-file fsync for stage and triage. Purge recovery initially
proved cleanup of an orphaned triage write.
All provider/login/account data in these fixtures is synthetic. A read-only
native inventory of this workstation completed in 1,560 ms across 12 Node
processes; the current API was verified by absolute canonical entry, executable
and creation time. This was not a quiescence claim or production restart.

Change memory passed 659 checks. The required canonical preflight passed;
the optional admin hostname did not resolve. Rollout requires normal
main synchronization, exact app/API commit verification and the live source
doctor. Final deployment receipts are recorded in the shared process vault.

The rollout exposed an existing receipt-replacement failure: PowerShell converted
the null backup argument to an empty string. The follow-up uses
`[NullString]::Value`, publishes only after verified API binding, and rechecks the
pinned executable, creation time and sole port owner before atomic replacement.
Actual Node restart fixtures replace an existing receipt with the new PID/ticks;
both PowerShell versions pass 66 launcher checks. The YouTube lifecycle suite now
passes 112 checks, adding an actual crash during purge plus exact comparison of
the planner's ciphertext hash/size with the pending file. This follow-up changes
no app assets and retains build 261.
Focused follow-up validation passed the full native Gmail runner (including
startup/recovery), all three native YouTube suites, 661 change-memory checks and
the clean canonical preflight.
