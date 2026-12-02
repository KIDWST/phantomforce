# Prepared code deployment checkpoints — M24

This checkpoint fixes a real operational error: a clean sync could write an OK
manifest and say "synced" before the API had successfully restarted or verified
its code. A normal sync now verifies the actual static root/source, actual API
commit, prepared contracts and observable workforce startup gate before reporting
success. Failed verification is bounded, nonzero and marked blocked. An offline
Git fetch still permits local health repair. Dirty deployment work is preserved.
Explicit SkipHermes is a limited UI operation with a blocked API receipt.

No application, server, private-data, typed-action, provider, startup-maintenance,
encryption, authorization or dependency kernel changes in this pilot. The UI
remains build276 because its files do not change. Native-family startup flags
are not exposed by the existing health protocol: the receipt distinguishes
fixed launcher observations from unknown current state. Workforce readiness
does not establish real account consent, workflow activation or incoming work.

## A real prepared rollback

Before publishing candidate C, the preparer creates all actual commit objects:

| Phase | Parent | Complete Git tree |
| --- | --- | --- |
| B | existing verified main parent | verified M23 baseline |
| C | B | deployment tooling and verification changes |
| R | C | exactly B, including prior deployment tooling |
| C2 | R | exactly C |

R is an actual rollback of the new sync/tooling behavior. It does not disable
M23 task controls, pending-work priority, Analytics, multiple accounts or truthful
status2/activity1 semantics. C2 returns to the same candidate tree. These commits
are prepared before C is deployed, rather than writing a new patch after failure.

`ops/admin-live/release-checkpoint.mjs` exports a self-contained Node runner,
strict manifest and thin Git bundle to a new directory outside any checkout.
The operator pins the manifest SHA256. The manifest pins the runner, bundle,
exact parents/commits/trees, unchanged protected tree, contracts and app build.
Only the three prepared refs are bundled; baseline B is a prerequisite. No full
history, unrelated refs, private store, environment file or credential is copied.
The runner remains usable when exact R removes the new source tooling.

The protected tree covers every tracked path outside the exact reviewed list of
deployment tooling, new synthetic verification, documentation, change memory and
test registration. All app/server/package source and dependency locks remain
identical. Even allowed package.json edits must preserve every non-script field.
This is deliberately an ops-only compatibility proof; it cannot admit a future
product/schema migration or retroactively invert M21 custody migration.

## Admission and verification

Every live advance requires the canonical Windows G: serving checkout on clean
main, exactly one canonical resolved fetch AND push URL, the exact expected
local/remote SHA and target parent, immutable checked artifacts, matching private
kernel and contracts. Hidden assume-unchanged/skip-worktree flags are rejected.
The publisher holds the existing OS sync.lock while rechecking and performing a
normal fast-forward Git push, then releases it before invoking normal Sync.
An unrelated newer main invalidates the package. No force push, branch reset,
stale lock deletion or restoration over later legitimate work is available.

Candidate and return require a verified source runtime. Rollback permits a failed
or unavailable API/startup gate, but still requires the unchanged static server's
canonical identity and exact source/remote state. The unchanged Start-Hermes
broker alone proves process identity/quiescence before replacing writers. Missing
health never grants permission to kill an unknown process. This pilot does not
recover a dead or unidentifiable static service, an unknown competing writer,
corrupt source, lost encryption material or a missing current authorization DB.

After any advance, actual target HEAD, remote, clean source, prepared contracts,
API commit, workforce gate, static root/hash, sync manifest and twelve public
application asset bytes must match. A launcher exit, pushed commit or scheduled
sync lock alone is insufficient. Verification is bounded; failure remains
unverified and does not automatically overwrite source or rewind data. Each
successful phase writes a sanitized receipt in the external package.

Keep the package directory under exclusive operator control during an advance.
Its original package/receipt directory identities are captured before publication
and checked before the final exclusive receipt write; existing links are refused.
This source recovery tool does not defend against an administrator replacing
filesystem objects during a check/open instruction boundary. The 180-second
post-verification value is a retry budget; each subprocess and HTTP read is
separately bounded. A slow owned sync launcher is preserved and reported rather
than killed or replaced because observation expired.

Normal code rollback preserves CURRENT private state in place: accounts,
authorization, revocations, deletion/disconnect tombstones, tasks, new unrelated
records, original idempotency receipts, pending operations and consumed OAuth
attempts. The checkpoint tool issues no provider sync/send and never restores an older database,
grant file or snapshot. Uncertain interrupted manual commands remain Attention.
Existing startup recovery retains its own narrower, authenticated purposes.
The normal running service retains its configured permissions and schedules;
code rollback neither rewinds external effects nor proves they did not occur.

## Operator procedure

Use the reviewed clean candidate worktree after committing C directly on B.
Run the evolution preflight, change memory, build and registered checks first.
The package output parent must exist and be outside every Git checkout.

```powershell
node ops/admin-live/release-checkpoint.mjs prepare --repo-root <candidate-worktree> --base <full-B-SHA> --output <new-external-package-directory>
node <package-directory>/runner.mjs verify --package <package-directory> --sha256 <manifest-SHA256> --repo-root <candidate-worktree>
node scripts/test-release-checkpoint-state.mjs --package <package-directory> --sha256 <manifest-SHA256>
```

Review the exact four commit/tree hashes and artifact pins. The package must be
tested before C goes to main. Run a single named transition and verify its receipt
before proceeding. An old open tab must be refreshed if its protocol is outdated.

```powershell
node <package-directory>/runner.mjs advance --package <package-directory> --sha256 <manifest-SHA256> --phase candidate
node <package-directory>/runner.mjs advance --package <package-directory> --sha256 <manifest-SHA256> --phase rollback
node <package-directory>/runner.mjs advance --package <package-directory> --sha256 <manifest-SHA256> --phase return
```

The exact package is single-use per phase and becomes stale after C2 or unrelated
main changes. Retained artifacts are source recovery aids, not access grants or
private backups. A new code change needs a newly reviewed compatibility package.

## Verification and release evidence

`npm run test:release-checkpoints` covers real synthetic Git objects/bare remotes,
artifact tampering/links/bounds, stale admission and actual locked PowerShell
publication logic, production sync verification with isolated mocked command
boundaries, and persistent synthetic encrypted accounts/work graph state through
extracted B/C/R/C2 production modules. No user browser, production private data or
provider account is used. Prepared-package verification repeats the continuity
round trip against the final exact committed artifacts before deployment.

The precise test results, prepared manifest/hash and live phase receipts belong
in the shared process vault. This file cannot embed its own descendant commit
hashes without a circular artifact identity. No deployment claim follows merely
from this procedure or a fixture pass.

Frozen-source verification before preparing C: the new group passes457 checks
(Git/artifact/receipt186, actual Windows PowerShell5/7 sync105 each, persistent
synthetic state61). The186 include actual native Git pushes through the exact
production checked-command function: successful stderr is accepted, real nonzero
rejection preserves newer remote work, and strict error handling is restored. Build, change memory891, verified secret findings0, existing
internal workflow/daily-loop groups and all four affected startup families pass.
The first build attempt required generating the local Prisma client after an
ignore-scripts dependency install; the subsequent actual build passes. No schema
or dependency changed. These are targeted M24 checks, not a new uninterrupted
run of all121 registered release groups. The final exact-package rehearsal and
live phase receipts remain separate evidence.

The full three-brand setup goal remains incomplete until genuine owner identity,
workspace memberships, official brand mappings, provider consent, current website
installations, activation and actual incoming activity have been verified.


## Concurrent updater source coherence — M25 follow-up

M24's actual C/R/C2 round trip finished on canonical6f9e4a74, with a transient
C-to-R verification failure retained in its receipt. Scratch tests subsequently
reproduced a newer parsed Sync body loading the original older helper before
sync.lock: the receipt function was absent. The historical original exception
was discarded, so this reproduction proves the failure class, not its exact
cause in that particular live attempt.

The follow-up captures the AST the host actually loaded. Under the existing
exclusive sync lock, it binds the executing folder to RepoRoot, compares the
loaded AST with a fresh disk parse, and verifies actual script/helper Git blob
identities against the locked HEAD. Capped same-handle source reads prevent
unbounded growth; read-sharing handles protect the validation window. The
helper's required functions and consumed named parameters are validated before
executing its verified text snapshot. Source handles are released before this
invocation's own fast-forward; coherent retained helpers can finish that merge.

A stale or incoherent invocation returns a fixed source-changed failure before
helper execution, fetch, service replacement or manifest mutation. Existing
services and the prior manifest remain. This is a source-loading fence; it grants
no new private recovery purpose, authorization, consent or writer-quiescence
power. Runtime verification and normal existing startup brokers remain required.

The exact-package state rehearsal now verifies the manifest first and derives
its exact baseline commit/tree/parent before fetching ONLY that baseline into an
independent repository. No alternates or already-shared candidate objects can
satisfy an incomplete bundle. Default rehearsal captures its actual current HEAD;
malformed arguments, pins and bases are rejected before object selection.

M25 prepares a fresh C/R/C2 chain from the verified M24 return. Its rollback
restores that exact baseline tree, with all current private data retained; the
return restores the exact candidate tree. App build276, all app/server/package
source, dependencies, current authorization and existing work remain unchanged.
The prior M24 test counts above remain historical evidence. M25 frozen-source
verification passes540 targeted checks:186 artifact/native-Git publication,
141 production sync checks on each actual PS5.1/PS7, and72 current-baseline
persistent-state checks. Build, change memory897 and verified secret findings0
pass; no dependency or private runtime source changes. The final exact-package
rehearsal and live C/R/C2 receipts remain separate evidence in the shared vault.


## Portable native-host verification — M26 follow-up

An actual fresh Node-to-Windows-PowerShell5 process on this host could not resolve
Get-FileHash. The early hash failure caused an unnecessary static restart; the
uncaught final hash produced SYNC_VERIFICATION_FAILED after a healthy API start.
A real local Git fast-forward reproduced it on both LF/CRLF configurations;
a no-fast-forward command probe independently reproduced missing availability.
The earlier successful global hash mock concealed this seam. It is a distinct
proved failure from M25's independently reproduced source/helper race.

Sync now uses .NET SHA256 over exact bytes of its fixed public static source,
returns the same lowercase16-character fingerprint and closes its stream and
hash object. No module-path changes, imports, private-store changes or startup
permission bypass are used. The existing fixture hash mock is removed. Permanent
fresh-host tests execute actual local-bare Git fetch/fast-forward/object checks,
inert service/HTTP boundaries, LF/CRLF and exact old-source failure controls.
Independent Node SHA256 byte expectations and a throwing cmdlet tripwire prove
the new routine works without relying on optional command availability.

The checkpoint controller may invoke the fresh target updater ONCE if the first
owned launcher has actually exited with a positive integer code, no timeout,
a known PID and exact clean target local/remote main. It records both attempts.
It never retries a live/timed-out/signalled/spawn-error launcher or superseded
source. The new invocation still acquires the normal sync lock and uses existing
startup brokers; final actual health/source/contracts/public byte checks remain
mandatory. This removes reliance on manual follow-up after an old updater has
replaced itself and failed its final verification.

For pre-return ONLY, an exact current rollback can retain its original canonical
blocked/SYNC_VERIFICATION_FAILED receipt if every actual source, clean main,
remote, contracts, API/workforce, static and public-byte check passes. The literal
legacy reason and verification scope are required; explicit readiness/source/
contracts failures, malformed identity and captured launcher attention remain
rejected. The prior blocked receipt is never rewritten green and its status is
recorded in the new phase receipt. Candidate admission and final return-target
verification still require an actual fresh ok receipt. This prevents the restored
old hash dependency from trapping a healthy rollback before it can return to the
fix; it does not waive any private startup authority.

A fresh prepared package starts from the verified M25 return code. Its exact
rollback and return artifacts are rehearsed against one persistent synthetic
state root before deployment. After successful candidate deployment, leave that
candidate current with the prepared rollback still available; M24/M25 already
exercised the live multi-phase controller. Do not consume the fresh backout merely
to repeat a pilot. Prepared recovery does not restore old data or rewind provider
effects, and it remains invalid after unrelated newer main changes.

The M25 return CLI timed out unverified with all private startup families paused.
A read-only native process inventory later was complete (one API, six other
processes), then the existing normal startup broker restored all four readiness
lines and actual workforce readiness without flag overrides or data restoration.
An operator post-timeout receipt separately records exact dc155 return/source
and12 public byte matches; it does not pretend the original CLI succeeded.

M26 frozen-source verification passes681 targeted checks:225 artifact/retry/
native-publication checks,141 production Sync checks per PS5.1/PS7 host,102
fresh-host portable-hash/native-FF/failure-control checks and72 persisted-state
checks. Build, change memory903, verified secret findings0 and canonical evolution
preflight pass. This is not a new whole121-group release run. The final exact
committed-package rehearsal and candidate live receipt remain separate evidence.

All app/server/package/runtime/dependency source and build276 remain unchanged.
Actual brand account authorization, site installation, workflow activation and
incoming activity remain separate, unverified requirements of the full goal.
