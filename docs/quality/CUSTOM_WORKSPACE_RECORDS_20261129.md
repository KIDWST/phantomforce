# Usable custom workspace records and website analytics — M12

This extends the ongoing hub goal after commit
`6fbde398d80a1e7052dd8561bf58c2b3bba08b82`. Candidate build
`phantom-live-20261129-264` turns published Studio
record definitions into actual private workspace records and brings ChicagoShots
browser signals into the existing shared Analytics source picker. Provider app
configuration and real account consent remain separate prerequisites.

## Workspace records

One **Records** destination supports published types, manual create/edit,
category selection and filtering, archive/restore, and explicit conflict review.
The existing fixed project/production records retain their workflow rules.
Dashboard counts use only record types visible to the current workspace role;
unavailable storage is distinct from an empty authorized view. Category shortcuts
open the matching Inbox category for the same workspace without copying bodies.

The server requires a current database login and exact workspace membership.
Writes require owner/admin membership, billing write access and the published
action permission. Viewers need their exact role's published view permission.
Platform flags do not grant private record access. Records and summaries recheck
authority and configuration after asynchronous work. No user-supplied tenant,
actor, status or provider marker can override the server-owned scope.

Supported fields include literal text, finite numbers, currency/percentage values,
dates/datetimes, checkboxes, email, phone, HTTP(S) URLs, select/multiselect and
status choices. URL values are not fetched. Formula, AI, calculated, relationship,
upload/reference types and required read-only fields make a definition read-only;
they are not executed or silently omitted. The store performs no provider imports,
credential handling, outbound messages or automatic financial verification.

Records are bounded to 5,000 per workspace, 16 MiB per document and 64 KiB of
values per row. Pagination is capped at 50 and recent summaries at 20. Opaque
short-lived cursors bind actor, session, workspace, type, definition, filter and
document revision. Retry keys bind exact create content; stale record versions
and changed definitions return conflicts instead of overwriting another edit.

## Definition durability and authority

All configuration writers and record mutations share one canonical tenant
definition gate. Configuration read/CAS/impact validation/rename occurs under
that gate, including publish, rollback, reset, bootstrap and module updates.
Record files derive from the same customization root; separate environment
roots cannot accidentally bypass compatibility checks.

Server-owned object lineage is assigned only by explicit definition publication.
Cosmetic-only publication preserves legacy read-only state. Incoming lineage
values are ignored; active lineage survives compatible edits, while removal and
re-addition cannot retarget earlier instances. Definition digests remain stable
through unrelated theme edits. Legacy definitions require an explicit owner/admin
republish before record creation.

Populated types and fields, including archived rows, cannot be removed or changed
incompatibly. Requirements and option changes must remain valid for all saved
rows. Safe labels, optional additions and compatible options remain editable.
Unsafe reset/rollback requires a future explicit migration; no data is discarded.

Private files use bounded pinned reads, exact owned pending files, synchronization
and atomic publication. The last authorization check follows awaited configuration
reads; an immediate synchronous identity/byte/root fence precedes rename.
Unknown, corrupt, replaced and unowned files remain preserved. A crashed lock
requires controlled repair; fixtures remove only a lock owned by a proven exited
synthetic child. The normal app does not guess lock ownership from age.

Studio now separates cosmetic configuration from definition authority. Current
workspace owners/admins can manage definitions without platform-admin flags.
Platform/legacy operators can retain cosmetic controls while definition-bearing
patches, reset and rollback require actual workspace authority. Configuration
responses filter types/forms by role and hide unrelated workflow/dashboard
definitions, including nested preview/publication results.

## ChicagoShots website signals

The existing private metrics module aggregates page-view, CTA-click, inquiry-start
and browser submission signals. Raw session/visitor identifiers stay inside the
reader. The shared adapter permits only four fixed definitions for current
ChicagoShots members and returns daily counts over UTC today plus 29 prior dates.
Other workspaces cannot select this source.

Sparse dates remain gaps; zero counts on observed dates mean zero stored signals
of that kind. Missing/corrupt storage is unavailable. Coverage always remains
partial: instrumentation start is not established, today is incomplete, and
storage is capped at 50,000 events. Browser submission signals are not durable
inquiries, verified buyers, bookings or revenue. Events recorded after the
requested observation time do not poison a valid earlier snapshot.

## Verification and ongoing work

Focused checks use synthetic accounts and isolated private stores, including real
independent-process config/record races, fsync publication crashes, actual Fastify
routes and the actual browser client. Browser QA covers 320/390/1440 layouts,
conflict-preserved drafts, archive/restore, stale scope, category navigation and
authorized summaries. Release evidence is recorded before deployment claims.

Focused verification passed 410 checks: store 57, definitions 34, actual record
HTTP 52, independent publication boundaries 40, actual JS-client/HTTP composition
56, actual Studio authority routes 29, browser client 114 and typed/main hooks 28.
The Records browser passed 73 and the actual Hub/dashboard integration passed 22;
Studio capability checks passed 45. Website analytics passed 111, with existing
website metrics and shared Analytics (83) still passing. Strict fixture/source
TypeScript and the source build passed. Change memory passed 724 before integration.
The complete release-critical gate then passed **96/96** checks. This includes
the existing Gmail, YouTube, hosted intake, business workflows and Meta foundation
checks alongside the new record and website analytics coverage.

Read-only production parser checks validated existing v1 configurations for
ChicagoShots, Hot Flash Docs, PhantomForce and the internal workspace, each with
zero custom types. Gridiron Queens and owner-legacy configuration files were
absent; the check did not create them. The new website reader validated 30 stored
signals over 12 observed dates, returning only aggregate metadata. These checks
did not create records, alter production configuration or call a provider.

A read-only canonical-path audit found current deployment `.local`, customization
and website directories are regular directories with matching real paths; no
environment overrides were found. This supersedes the older junction premise
for the current deployment. Strict private/public path guards remain in place.

Real social/email feeds still require configured applications and account consent.
Native Meta activity runtime, callbacks, verified subscription acceptance and other
platform adapters remain ongoing work. Configurable workflow execution, public
custom-object forms and custom-record chart adapters are not activated here.
