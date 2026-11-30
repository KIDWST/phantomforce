# Verified Google authorization and indexed-store retirement — M7

This continues the multi-workspace hub. It strengthens real account connections
and removal without claiming that a provider account or YouTube feed is live.
App assets retain build `phantom-live-20261129-261`.

## Authorization namespaces

Fresh Gmail and YouTube authorizations carry a server-random authorization ID,
saved in the encrypted attempt before OAuth starts. It is bound to encrypted
one-use state, the exact authenticated login, actor, workspace, client, requested
feature, connection-attempt version and project fence. Code exchange verifies the
actual consumed state reference, Google's identity and actual granted scopes
before issuing an empty, process-local sealed receipt. Copying or serializing a
receipt does not preserve authority. Receipts expire within five minutes and the
state/access/identity expiry bounds.

The credential identity includes that authorization ID. Fully removing an account
and connecting it again creates a different path; restoring an old valid encrypted
file cannot substitute for the new authorization. Active legacy Gmail identities,
mail, triage and delegates remain stable through an authorized reconnect. Legacy
fresh attempts without a namespace require a fresh authorization rather than
replaying an exchanged code. Reconnects preserve the current namespace and CAS.

Explicit `youtube-analytics` consent requests both YouTube Data and Analytics read
scopes. The actual token bundle and chosen feature are bound to the receipt;
an inbox-only receipt cannot enable analytics through an already broad provider
grant. Refresh-token omission preserves the exact existing credential; explicit
null has different meaning and cannot impersonate provider omission. Gmail and
YouTube proofs remain separate from current workspace and channel/mailbox access.

## Retirement and recovery

Typed helpers inspect and retire only known, authenticated, empty cache/policy
tombstones or detached vault records under exact live project capabilities.
Current active peers retain their complete tokens, identities and data. The
coordinator records an opaque deleting intent before any unlink or prune. A
missing file is completion only under that prior intent. Retrying an acknowledged
prune can handle a peer's later legitimate revision without changing peer data.

Retirement removes raw provider locators from the shared journal after verified
leaf cleanup. Bounded retry receipts expire within 24 hours, without extension on
retry. Shared revocation snapshots its affected PhantomForce tenants before
compaction so deleting raw bindings cannot reduce the authority required for a
provider action. Local workspace unlink remains distinct from Google consent
revocation across clients and workspaces.

Unresolved remote outcomes never reopen on a timer. At the privacy deadline, a
project fence and project-level repair barrier replace the principal correlation
after verified indexed local cleanup. New authorizations/connections/installs in
that project remain blocked. Independently active principals retain authorized
reads and refresh. Restart, secret rotation and registry removal/re-addition do
not clear the barrier. A different dedicated project requires fresh consent.

The status explicitly says `scope: indexed_google_stores` and
`runtimeRegistryCleanupRequired: true`. Product-wide account-registry cleanup,
including other workspaces' native slots and accepted attempt candidates, is
still an activation requirement. An ordinary native Gmail disconnect clears its
own matching terminal attempt along with its active connection. This does not
claim that all registry copies across a shared project have been removed.

## Interrupted writes and maintenance

New vault and project-journal writes use deterministic encrypted pending files.
They are authenticated against the exact indexed project/credential and current
or next revision before cleanup. Last-detach pending records with no identity
still use the committed identity to validate scope when it exists.

Controlled quiescent startup emits only exact file/hash/size receipts. Windows
recovery validates the same exclusive no-follow file handle, length, streaming
SHA-256, identity and current lease before disposition. Exact pending types and
limits are vault 2 MiB, lifecycle 4 MiB and YouTube 12 MiB. Unknown, corrupt,
partial and old random temporary copies remain preserved and block coverage;
they cannot produce a successful retirement receipt.

The existing serialized native service worker advances one project per invocation,
using remaining bounded work time for indexed retirement and YouTube expiry after
escrow maintenance. It does not borrow a human login, read provider content or
add an independent background worker. Configuration changes retain the same
pause/drain guards. Incomplete coverage is reported without erasing unknown data.

## Activation and verification

Native YouTube remains off. The account/runtime/UI, full runtime-registry cleanup,
metadata/content retention and actual authorization-plus-refresh channel checks
remain required. Retaining current provider metadata also requires its scheduled
revalidation or deletion; cache expiry alone is not a blanket retention exemption.
See the [M6 policy references](SHARED_ANALYTICS_GOOGLE_DATA_20261129.md).

The candidate passed all **88/88 release checks**, including the existing app,
workspace, social, mailbox, browser and analytics regressions. Focused checks
passed: OAuth state 74; code exchange 125; vault 173; credential retirement 58;
retired Gmail leaves 97; composed indexed retirement 83; native Gmail authorization
71, runtime 72 and slot store 201. The authorization suite covers maintenance
without login, independent peer preservation, legacy reconnect and old-envelope
rejection. A peer-review follow-up guards both recovery-failure branches against
an unrelated newer attempt; the delayed recovery/unlink/new-start test preserves
the newer encrypted state byte-for-byte and performs no provider requests.

Windows PowerShell 5.1 and 7 each passed 136 recovery checks. Existing native
inventory 30, launcher 66 and authenticated startup 22 checks also passed. Strict
fixture/server TypeScript, final build, 670 change-memory checks and the clean
canonical preflight passed. Final deployment receipts are recorded in the shared
process vault. All provider identities and account data in fixtures are synthetic.

The encrypted formats are additive for forward reads. Preserve private keys and
data during any deployment repair; do not replace live journals with older
snapshots or reset credential roots. Older code may pause on newer fields. A
forward repair is preferable to a data-format downgrade. Offline restoration of
an entire private journal is outside the rollback resistance claimed here.
