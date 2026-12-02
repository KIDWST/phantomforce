# Independent social accounts — M21

Candidate build: `phantom-live-20261202-273`. This checkpoint extends the resumed
multi-workspace setup goal. It does not establish owner sign-in, provider consent,
real incoming activity, website installation or completion of that goal.

## Account identity and setup

Each workspace can reserve or save sixteen accounts for each of TikTok, X,
LinkedIn and Pinterest. An existing immutable connection incarnation is the
account's connection ID. Reconnect and sync bind the original account and
revision; adding, cancelling or disconnecting another account cannot replace it.
Provider-only compatibility selectors reject ambiguous collections. Native
Gmail, YouTube, Facebook Pages and Instagram retain their separate connection
and access systems.

Setup has an explicit add/reconnect intent. New starts receive one cryptographic
request ID before transport; a bounded retry retains that same request. The
encrypted attempt retains the original state and PKCE verifier so a lost start
response can recover its pending URL. Completed or consumed retries report the
saved attempt instead of exchanging a code again. Actor, workspace, session,
provider app and original target remain bound throughout the attempt.

Stable provider resource IDs establish identity. Pinterest's verified Account.id
is separate from its mutable username. LinkedIn first verifies the current
login's approved administrator organizations, then asks for an explicit choice
when more than one is available. Organization names are display metadata only;
selection rechecks current administrator access using the staged grant without
replaying the OAuth code. Duplicate verified accounts cannot replace an existing
record or revoke provider access. Unknown legacy app context requires review and
never becomes new consent automatically.

Settings lists concrete saved accounts, independent pending controls and bounded
Connect another actions. Refresh preserves the current LinkedIn choice and
focus while that exact selection remains valid. Private popup state stays in
memory and clears on workspace/sign-in changes. Public profile references remain
separate from authorization.

## Analytics and daily status

Status returns four provider envelopes containing accounts and actor-owned
attempts. A provider envelope is not an implicit account target. Channels and
Overview summarize visible counts without copying account identities or treating
authorization as recent activity.

Analytics requests identify the exact saved account and revision. Private live
account rows, errors and metric snapshots remain in memory; they cannot rewrite
the platform's saved publishing profile. History remains bound to its original
provider resource, connection incarnation and revision. Account-specific failures
retain only freshly authorized siblings; global authorization or workspace
changes clear private results. Generic grants provide neither automatic token
refresh nor an unsupported Inbox adapter. Disconnect remains local and reports
that the provider grant was not revoked.

## Custody and recovery

The v3 plaintext custody schema uses the original encrypted envelope, keys,
paths, global bounds and eight-MiB byte limit. Controlled migration preserves
original account IDs, incarnation/revisions, timestamps, OAuth actor/session/app
bindings, PKCE and all pending/consumed/completed phases. Deterministic target
mapping supplies no new grant, nonce, state or authorization.

Normal startup requires authenticated quiescence and the existing lease/broker.
It resumes an exact pending accounts migration before ordinary pending cleanup,
then performs a fresh migration only against the captured custody digest. Current
and pending ciphertext fingerprints, repository/process scope and final atomic
publication authority are checked. GET never upgrades custody. Ambiguous,
corrupt, changed or wrong-key state remains preserved and unavailable for writes.
Rollback must retain a v3-capable reader and original encrypted data; never point
the old single-account writer at a migrated collection or drop records.

This is a forward custody cutover, not a fully reversible data checkpoint. No
inverse migration or credential backup is shipped. The previous d3 runtime
rejects schema3 and pauses this custody family without overwriting it. The v2
filename/envelope must not be mistaken for an old-writer-compatible document.
Source/UI manifests establish provenance; they are not credential snapshots.
After any new account or attempt exists, restoring an older custody file would
lose lineage and is not an allowed rollback. Preserve current main/pending
ciphertext and the original key, contain affected API access if needed, and
deploy a tested v3-compatible fix. Provider rollout flags are not a verified
mutation kill switch. The current compatible launcher's authenticated
`Start-Hermes.ps1 -RepoRoot <canonical deployment> -Port 5190 -StopExisting`
supports quiescent exact-pending recovery, not reverse migration. No recovery or
incident-containment operation was performed during synthetic verification.

## Primary identity references

- [Pinterest Account schema and user-account endpoint](https://github.com/pinterest/api-description/blob/main/v5/openapi.yaml)
- [Pinterest user-account API](https://developer.pinterest.com/docs/api/v5/user_account-get/)
- [LinkedIn organization access by role](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role?view=li-lms-2026-11)
- [LinkedIn organization lookup](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-lookup-api?view=li-lms-2026-06)

## Verification

Focused synthetic client checks cover all 64 bounded account records, malformed
and cross-workspace metadata, exact target receipts, idempotent retry, independent
popup relays and organization selection without code replay. Fresh hidden browser
checks at 320, 390 and 1440 pixels exercise the actual popup and static callback
relay against loopback fixtures, retain both earlier accounts while adding,
preserve the current organization choice/focus, disconnect only the reviewed
account and clear private state on workspace switch. Provider documents are
intercepted; these checks make no provider requests and prove no real activation.

Focused verification passed before the release run:

- Provider identities53; encrypted custody97; TypeScript startup20; actual
  PowerShell migration/broker31 on each Windows PowerShell5.1 and7.
- Actual Fastify/encrypted custody/provider/normalizer150; old authority/store67,
  crash28, encryption23, HTTP boundaries340, client HTTP28, history36 and
  history fences43. Native Meta pending selection unlink remains covered.
- Multi-account client59 and actual Settings browser50; Analytics source30 and
  browser14; existing readiness117 and navigation/focus152.
- CSS startup1,118,507 bytes against the unchanged1,120,000-byte bound. Secrets
  scan reported zero verified findings. The current source fingerprint covers
  1,111 files: `b445444774a05fc84c3802d03295d6ab3651b2253a92325c8da46dde1054d239`.

All 115 registered critical groups were verified through the original 77-group
prefix and corrected 38-group continuation. Four existing Settings fixtures kept
their native-count isolation assertions with the new "social accounts" label;
inverse byte comparison reproduced their original source hashes. A final saved
label improvement was limited to one generic projection wrapper and its HTTP
regression. Removing those five lines/three overrides in memory reproduced the
original production module fingerprint. All 15 affected registered groups then
passed again, including build/typecheck, authority/recovery, multi-account,
Analytics, Channels/Overview, Studio and publishing regressions. This is combined
verification with a scoped final recheck, not one uninterrupted 115-group pass.
The continuation's preconstructed terminal message predates the final label fix;
the final fingerprint and 15-group recheck are the authoritative final evidence.
The canonical clean-main preflight passed. Live claims require the subsequent
API/manifest/public-byte verification; see the final sanitized process record.
Logs and browser artifacts are local under `tmp/m21-*`,
`tmp/multiple-social-accounts/` and `tmp/social-multi-analytics/`.
The scope is synthetic software verification; real account inventory remains
unknown until an authenticated owner connects or reviews the actual workspaces.
