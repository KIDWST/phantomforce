# Bounded, truthful local sync receipt

`Sync-AdminMain.ps1` verifies local source, static service identity/root/hash,
actual API commit/contracts and the observable workforce startup boolean before
writing `sync_status:ok` or saying the deployment was synced and verified.
Health retries are loopback-only, reject redirects and allow at most four pairs
of three-second reads with three half-second waits. Source and generated
contracts are checked again after the reads. A clean-run verification failure
writes a fixed sanitized blocked reason and fails the invocation.

An unavailable Git remote still permits local health repair. A verified local
deployment then says `local deployment verified; remote update unavailable`.
Dirty source stays blocked and preserved under the existing nonthrowing path.
Explicit `-SkipHermes` verifies only the static service, leaves the overall
manifest blocked and says API verification was skipped.

Current health exposes `workforceStartupReady`, not Google/Meta/legacy startup
readiness. Those families are **not inferred ready**. The manifest's
`native_startup_observation` is `not_observed` unless the actual launcher emitted
its fixed readiness lines in this invocation. Any captured false family line
prevents success. Exactly one true line for each of the four expected families
is `launcher_reported_ready`; omitted or duplicate lines remain partial.
Captured true lines describe that launch, not an authenticated
current account inventory or universal provider readiness.

This changes no private-data schema, consent, recovery purpose or startup gate.
It does not restore data or make a prior runtime compatible. The separate pinned
checkpoint toolkit must still validate its exact phase/parent/artifact and
public source evidence; Sync's return alone is not that package admission.

Run `node scripts/test-admin-sync-receipt.mjs` for Windows PowerShell5.1 and7.
The test executes a byte-identical production script in disposable roots and
nonproduction ports. Only the fresh isolated test process injects synthetic
git/Node/HTTP/listener/sleep command boundaries and inert launchers. Production
has no fixture switches or transport bypass. No real services, private
environment files, database, provider, credentials or user screen are accessed.
