# Daily operations - December 5, 2026

Manual owner-requested release, build `phantom-live-20261205-287`, based on
`aa4894cb200bf774612796982aa029b8e314f3c1`. The expired July scheduled mission
is not resumed or incremented. Preserve the intervening Trivy dependency fixes
and PhantomPlay ZIP compatibility changes.

## Usable saved work

- CRM contact, follow-up, stage and status changes remain pending until the
  original organization returns a verified save. A failed edit remains available
  for retry; no success activity or local completion is invented. Updates use
  targeted fields and the returned contact. Unknown creates require an explicit
  reload/check before another creation attempt.
- Ordinary saved tasks have a filterable work list, current priority,
  due date and context, exact details, and explicit done/reopen controls. The
  existing WorkGraph is the only durable task engine. Existing browser-only
  Planner items remain clearly labeled drafts; they are not silently imported.
- Task creation receipts are labeled as creation, not completion of the work.
  Smart-command creation and approved AI decision follow-through resolve the
  exact creation receipt and task identity before navigating. Owner operators
  use Work planner; customer businesses use the permitted Studio assistant
  Activity pane. No internal Planner access is granted to customer profiles.
- Planner recommendations and agent counts distinguish retrieved snapshots,
  configured automation and unverified activity. Provider actions retain their
  existing gates. Editors, native publishing and Metricool drafts remain.

## Authority and persistence

GET `/api/workforce/tasks` and GET `/api/workforce/tasks/:taskId` project task
metadata only. POST `/api/workforce/tasks/:taskId/status` requires current native
membership, manager/write authority, an exact reviewed revision and an original
request identity. A repeated request recovers its original receipt while showing
the task's current status. Conflicting writes require a fresh read. The existing
hosted-intake decision route remains separate and cannot be bypassed through the
ordinary task controls. Unavailable legacy origins stay read-only.

The optional `manualStatus` journal is covered by the existing document hash,
strictly validated, and linked to retained audit evidence. No schema migration,
document-version bump, evidence pruning, new store or dependency change is
introduced. Full action/audit capacity fails atomically instead of evicting
lineage. Actual release-base `aa4894cb` readers AND unrelated writers preserve
the journal, task status, unknown fields and audit links. This is bounded
compatibility evidence for that exact base, not arbitrary historical writers.

CRM uses its existing route format. Only that legacy CRM envelope may omit the
outer tenant field; exact original organization and contact acknowledgments are
still mandatory, and supplied foreign tenant fields are rejected. CRM does not
gain a server-side multiwriter revision check in this release.

Client actions and handoffs are fenced by original workspace, native identity,
token/session, role and navigation lifetime. A switch, sign-in change or hidden
old page cannot accept a delayed result into another workspace. Ambiguous writes
are presented as unknown; a local draft is never substituted for a failed
native task creation.

## Development and verification

The G: drive had less than 0.5 GiB free and could not create the intended editing
worktree. Development therefore used
`C:/Users/jorda/Documents/Codex/worktrees/phantomforce-operations-20261205`,
with its own dependencies generated from the unchanged lockfile. It was never
served. The canonical deployment remains
`G:/Codex/Documents/Codex/deployments/phantomforce-live`.

Focused verification executes production functions and actual Fastify routes
with synthetic scoped records, held responses and isolated temporary state.
Browser fixtures use owned hidden profiles on loopback; no user browser or
screen is controlled. No real contact, invitation, post, consent, provider
request or private task is created for testing. Final check counts, visual
evidence and deployed-source proof are recorded in the release log.

Final merged-source checks passed: ordinary task/core HTTP/actual-base
compatibility/client/navigation/composer 489 checks, task browser 48, CRM client
75/state 24/browser 73, existing hosted-intake daily loop 323, and full app shell
585 across 320/390/768/1024/1440/3840 widths. Existing queue browser 70 and client
41, dashboard quality 56, intent, command surface, Planner/attention/navigation
guards, TypeScript build and change memory 968 also passed. Final task and CRM
screenshots were inspected at desktop and phone widths; no horizontal overflow.
Full unrelated game/provider/database release suites were not rerun.

An old intent fixture omitted business IDs from approval records. It now supplies
the original workspace and a foreign record that must remain excluded. Static
Planner guards were aligned with the actual scoped wrapper, existing responsive
styles and saved configuration; obsolete auto-enabled seeds and unsupported
completion claims were not reintroduced to satisfy old assertions.

## Source recovery and limits

A source-only backout package is prepared before publication and independently
imports the exact baseline, candidate and forward backout/return commits.
Current private stores, encryption keys, jobs, grants and task journals stay in
place. Never restore an old private store or prune evidence. The exact baseline
reader/writer compatibility fixture is required before source backout. Existing
Metricool media-delivery support remains in both versions.

Broader goal remains open: actual analytics content coverage, native connection
readiness and business-specific workflow usefulness require their own evidence.
This release does not establish missing provider metrics, active background
automation, real publishing acceptance or full product completion.

Next focused product batch: connect the saved CRM follow-up to its exact
reviewable draft and returned inbox evidence, preserving destination permission
and explicit sending approval. Verify against available native connections
before claiming the business follow-up loop is operational.
