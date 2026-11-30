# Native Google registry maintenance — M8

This is a server-only candidate retaining app build
`phantom-live-20261129-261`. It is not a deployment receipt. Native YouTube UI
and account/feed activation remain off.

## Publication and cleanup

Provider-bearing Gmail `active` and `attempt` components receive separate
registry instances. Each binds the project, workspace, hashed slot, component,
random instance ID, provider-field digest and binding fingerprint. The project
journal records the instance and lease before issuing permission to publish
those fields in the encrypted slot. Merely indexing metadata never authorizes
an account, grants a workspace role or proves a mailbox/channel connection.

Forward publication uses a process-local, one-use permit with a **five-second**
lease and exact slot-revision CAS. Consuming it under the slot lock produces a
live publication handle; the final write rechecks that handle before rename.
UTC expiry and a monotonic deadline bound its lifetime. A local outstanding-
publication map also prevents an absence acknowledgment while a matching writer
could still publish. Copies, JSON and caller-made objects carry no permission.

The lock order is deliberately sequential: journal/claim under the project gate,
release that gate, acquire the slot lock for exact-instance cleanup, then return
to the project gate for acknowledgment. No project gate is nested inside a slot
lock. Cleanup claims are also short-lived live capabilities scoped to the exact
project, gate root, storage root, registry epoch, claim and instance.

Retirement waits out the durable forward lease. Cleanup clears only its matching
component, preserving unrelated active/attempt state, worker jobs and generations.
An active removal clears its own worker job and advances the connection version;
an attempt removal advances the pending version. Unrelated pending records or
changes to an unrelated component/job/generation fail closed and retain both
files. Absence is acknowledged only after the publication window has elapsed.

Retired instance correlation and retry receipts have a 24-hour bound. An
unresolved instance reaching that deadline becomes a nonprincipal project repair
barrier and invalidates coverage; this does **not** prove the private slot bytes
were deleted. Unknown or ambiguous data is preserved for controlled repair.

## Legacy adoption and coverage

Legacy observations come only from authenticated committed **main** slot bytes.
Pending data, filenames, a JWT, an ordinary workspace membership or a borrowed
human session cannot establish account authority. Metadata adoption uses exact
project/slot revision and payload checks and preserves existing connection and
callback generations.

Keeping an adopted instance current additionally requires the already installed
lifecycle binding, stored vault status, canonical active ACL, and exact active
cache revision/binding digest/epoch. The cache inspector authenticates and
validates encrypted storage internally and returns only registry metadata, never
messages, headers, cursors or policies. This migration makes no provider request
and does not exchange or expose tokens. Other records are cleanup-only; an
ambiguous live grant or incomplete installation raises a nonprincipal repair
barrier instead of silently deleting broader credentials.

Adoption durably changes coverage to `unverified`. A fresh complete authenticated
namespace scan must match the current registry epoch and coverage revision before
coverage becomes `managed`. Unknown entries, corrupt data, incomplete scans and
scan exceptions cannot retain an earlier successful coverage claim: the driver
records failure using exact in-process scan evidence and CAS. Stale failure
evidence cannot downgrade a newer successful inventory. Explicit unknown/corrupt
repair evidence can also fence the project; transient incomplete scans alone do
not permanently declare corruption.

The existing serialized native worker runs this maintenance without a human
login. Its normal invocation permits one cleanup plus an independent opportunity
to adopt one legacy component, subject to the remaining bounded work budget.
The helper supports an explicit cleanup limit of 1–5 and budget up to five
seconds; checks occur between operations, whose own lock/capability bounds still
apply. A successful coverage scan is normally rechecked after 60 seconds;
unverified coverage and forced checks remain eligible sooner. Adoption always
requires a later fresh scan, so a failed old cleanup cannot permanently starve
legacy migration.

Registry status uses `scope: indexed_google_stores_and_native_registries`.
`runtimeRegistryCleanupRequired` remains true while coverage is unverified,
repair is required or an instance is retiring. `privacyComplete` also requires
the other indexed retirement/revocation work and project repair barriers to be
clear. These fields do not attest to Google-side token revocation, provider data
outside the indexed stores, arbitrary backups or other product registries.

## Interrupted files and startup

Slot writes use one deterministic encrypted
`gslot_<64 lowercase hex>.json.pending`. Its authenticated tenant, envelope and
current/next revision must be valid before it can produce a cleanup receipt.
Pending files never grant connection authority. The slot envelope is bounded to
192 KiB; plaintext is bounded to 128 KiB.

The startup planner emits exact pending path/SHA-256/byte-length receipts only
under the launcher's proven writer quiescence. The Windows recovery helper
rechecks the startup lease, canonical immediate root, regular nonreparse file,
single link, hash and length using the same exclusively opened file handle before
deletion. Slot pending recovery is distinct from narrowly scoped online instance
cleanup. Existing vault, lifecycle and YouTube pending protocols remain in force.
Unknown files, unproven locks, corrupt envelopes and unsupported ownership pause
native Google readiness; they are not glob-deleted or stolen by age/PID guesses.
The rest of the core API can remain available while native readiness is paused.

Preserve the dedicated keys and private roots during repair. Do not restore older
private journals, reset encryption, manually mark coverage managed, or remove
unknown files to manufacture a successful startup/cleanup result. Use the
canonical launcher and its stopped-writer startup maintenance for pending cleanup.

## YouTube foundation and validation

`native-youtube-refresh.ts` is a standalone, unwired foundation. It refreshes the
exact supplied stored grant, then rechecks the actual Google subject through
userinfo and selected channel through `channels.list(mine=true)`. Its opaque
proof binds actor/login/workspace, project/client/principal/channel/authorization
namespace, feature, source token fingerprints and revisions/fences, exact returned
tokens and predicted credential revision. It expires within five minutes and the
token/channel-proof expiry. This does not yet activate a YouTube runtime, UI,
reader, refresh acceptance or installed verification record. See the
[M6 policy references](SHARED_ANALYTICS_GOOGLE_DATA_20261129.md) and
[M7 authorization/retirement context](GOOGLE_AUTHORIZATION_RETIREMENT_20261129.md).

Focused checks independently observed while drafting:

| Fixture | Passed |
| --- | ---: |
| Standalone YouTube refresh evidence | 140 |
| Mailbox registry metadata inspection | 58 |
| Existing mailbox cache | 99 |
| Retired Gmail storage | 97 |
| Shared native registry permits | 33 |
| Actual native registry lifecycle | 43 |
| Native Gmail registry integration, including unrelated pending preservation | 62 |
| Composed native registry maintenance | 21 |
| Authenticated startup discovery | 28 |
| Native Gmail runtime, including interrupted first-install rollback | 74 |
| Native YouTube lifecycle, including empty and shared-principal failed-install rollback | 123 |

Strict server and fixture TypeScript and the final build passed. All fixture
identities, grants, messages and encrypted stores are synthetic; no live provider
calls or production private-data reads were used. The composed driver fixture
includes a deterministic old-cleanup failure followed by one successful adoption
in the same invocation. The integrated release gate passed **89/89 checks**,
including mailbox/browser, workspace, analytics and social regressions. The
change-memory guard passed 676 checks. Windows PowerShell 5.1 and 7 each passed
150 recovery checks; startup discovery passed 28. Canonical preflight passed.
Deployment receipts are recorded separately in the shared process vault after
the running source and startup evidence are verified.

Exact no-grant recovery also removes an uninstalled zero-revision binding and
clears the account principal from a truly empty group. Opaque cleanup references
retain only their required group ownership. A shared group with another installed
mailbox or channel preserves that peer's credential, cache and permissions.

Implementation sources: `native-google-registry.ts`,
`native-google-registry-maintenance.ts`, `native-gmail-store.ts`,
`google-grant-lifecycle.ts`, `gmail-mailbox-cache.ts`,
`native-google-startup.ts`, and `Recover-GooglePrivateLocks.ps1`.
