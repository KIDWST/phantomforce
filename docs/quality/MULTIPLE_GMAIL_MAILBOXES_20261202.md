# Multiple dedicated Gmail mailboxes — M20

Candidate build: `phantom-live-20261202-272`. This completes the existing
single-mailbox slice's independent multi-account implementation, with actual
owner/provider onboarding still separate. It does not establish real installed
accounts, received mail or complete the original multi-workspace goal.

## Behavior and custody

Each workspace can hold sixteen independently installed or reserved dedicated
Gmail records. Every record has its own identity, connection/pending versions,
attempt, approval and job. New records have distinct registry locators; the
original record retains its legacy locator and original authorization context.
Installing, changing or disconnecting B cannot supersede A. Duplicate verified
Google principals in the same client/project/workspace direct the owner to the
existing account; display email is not identity. HTTP errors expose no reconnect
target identifiers. Shared cross-workspace routing remains separate.

The v2 encrypted tenant journal preserves optimistic document CAS and explicit
record operations. Existing v1 data is normalized for reads and preserved for
ordinary legacy updates. Adding another record requires a controlled, quiescent
migration. Existing bindings, grants, authorization IDs, cache, cursors, policy,
triage, counters and recovery phases remain intact. Migration never refreshes
tokens, exchanges OAuth codes or regenerates keys. The bounded sixteen-record
schema uses 512 KiB plaintext/704 KiB envelope limits; a 414,295-byte preservation
fixture covers an original maximum-sized legacy record plus fifteen large
records. The previous 128 KiB journal limit could not hold that bounded workload.

Start requests receive a cryptographic request ID before transport. One bounded
network retry retains it. Matching actor/session/client/intent/approval retries
reuse the exact saved attempt, including the original record's nonzero reused
generation. Explicitly different keys can create separate pending attempts.
Callbacks, recovery and receipts remain tied to the exact attempt and record.
Server-selected versions are accepted only for an unaddressed new-connect
reservation; targeted stale versions remain conflicts.

Private responses retain original record/binding/cache proofs and fresh
session, role and mailbox ACL checks. The final HTTP send guard revalidates
those proofs, retrying shared-file signature races a bounded number of times
without rebinding A to newer A data or implementing a second crypto format.
Disconnect advances the target's version before purge to fence human/worker
requests immediately. Maintenance is bounded and fair across records.

## Setup and Inbox

Settings shows multiple installed accounts, independently targeted pending
status/recovery/cancel controls and Connect another below verified capacity.
Reader access does not imply manage permission; unknown capacity never becomes
a free slot. Channels and the daily Overview summarize visible multi-account
metadata without copying identities or claiming real activation.

Inbox preserves freshly authorized siblings when one account fails. It removes
the failed account's messages/cursors/triage before a fresh metadata fence.
Hidden accounts retain no address. Global 401, sign-out or scope changes clear
the owning private Inbox. Sync all continues eligible siblings after an
account-specific failure. A triage 409 retains only the exact authorized draft
behind an explicit review gate against current cache/item versions. All private
state remains in memory.

## Controlled startup

Normal trusted Start-Hermes obtains authoritative quiescence and the existing
startup lease, recovers proven locks, invokes authenticated `gmail-resume`,
replans and recovers ordinary pending publications, invokes authenticated
`gmail-migrate`, then requires complete final inventory with zero remaining
locks and a current lease. Exact migration ciphertext is promoted before any
generic cleanup can discard it. Broker operations retain repo/process/nonce,
plan digest and channel checks; the child rechecks authority at atomic rename.
Operation, environment, plan, repository and lease are captured before awaiting.
Fresh/already-v2 installations stay unchanged; ambiguity is preserved and pauses
native readiness. No bare quiescent flag authorizes private mutations.

## Verification

Synthetic encrypted-store, registry, runtime/capacity/HTTP, migration/lease,
client and actual headless component fixtures cover sixteen records, legacy
recovery and exact ciphertext preservation, no sibling supersession, lost start
responses, approval-intent changes, target disconnect races, late ACL/session
revocation, private response fencing, independent message IDs/cursors/triage,
partial failures, conflict review, role-restricted controls and narrow screens.
PowerShell 5.1 and 7 both exercise the authenticated startup/migration protocol.
No real account, private production root or provider operation is used by these
fixtures. Full release and exact public/canonical rollout receipts are recorded
in the shared process vault after validation.

All112 critical groups passed in combined validation:96 groups on the frozen
product, then16 corrected continuation groups with terminal exit0. The original
runner stopped at a YouTube cross-feature fixture using the retired single-slot
read API against a fresh v2 document. Its two snapshot reads now use
readDocument and compare every record/field/generation. The original1101-file
fingerprint was reproduced exactly by reverting only that tests-only change in
memory, proving no product change during verification. Logs remain in
`tmp/m20-release.log` and `tmp/m20-release-continuation.log`. This is not a claim
that one uninterrupted112-group runner exited0. Change memory853 and a
verified-result secrets scan with zero findings also passed. Initial shell CSS
remains1,118,308 bytes under the existing1,120,000-byte budget.

Recovery must preserve the v2 reader and original master/grant/cache/policy
lineage. Do not blindly start an older single-slot-only runtime against migrated
collections or remove records to make older tooling accept them. Controlled
compatibility recovery must retain every installed record and current counter.

Remaining goal work includes generic social multi-account support, actual
brand/account consent and website installation/receipt checks. Executable custom
workflow scope and additional provider adapters must follow actual authorized
business needs; stored definitions alone are not executing workflows.
