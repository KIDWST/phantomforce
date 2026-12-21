# PhantomForce Product Decisions

Last updated: 2026-12-21

## Active Principles

- December 21, 2026: PhantomForce is the owner's private business-management
  workspace, with ChicagoShots as the primary focus. It must not offer public
  SaaS signup, free plans, or self-service customer accounts. ChicagoShots
  clients use its public inquiry and booking flows; internal access remains
  owner controlled. Generic storefront and commerce features remain available
  to the owner's separate businesses when explicitly chosen.

- October27,2026: Use local REA evidence to inform automatic production
  tradeoffs. Compare captured slice revisions inside the existing feed;
  never turn shared titles or matching model source into proof of equal
  output. Keep finishing capacity separate from printer capacity, and label
  resource ceilings and target-return scenarios as planning assumptions.
  See `REA_PRINT_LAB_20261027.md` for the bounded implementation and undo.

- October27,2026: Complete Occasionally Odd's print-to-quote workflow with
  reusable recipes, immutable estimates and separately sourced actual outcomes.
  Plan P2S/P1S at24 printing hours/day and2 hands-on hours/day. Keep unknown
  backlog, measured costs, printer completion and ten-job results truthful.
  See `PRINT_TO_QUOTE_20261027.md` for the accepted scope and undo.

- October 26, 2026: Occasionally Odd's Bambu feed automatically retains prepared
  send packages and reuses shop/product assumptions. Captured artifacts, actual
  printer outcomes and sourced market evidence remain separate. The chosen
  initial market is US/USD local/custom orders. See `BAMBU_PRINT_FEED_20261026.md`.

- PhantomForce is the command center/control plane.
- PhantomPlay is a focused separate experience that PhantomForce can configure,
  publish to, and launch.
- Workspace type is separate from user role.
- Developer is a role/capability/use case, not a default organization identity.
- Customers should select meaningful capability packages, not hundreds of
  micro-options.
- External sends, posts, payments, deploys, deletes, credentials, and production
  changes stay approval-gated with receipts.

## Decisions Made This Cycle

### D-0001 — Safe instant chat may answer locally when providers are unavailable

Harmless, short, low-risk instant chat should not hard-fail just because a local
or cheap model route is down. A bounded local fallback may answer ordinary
small-talk/preferences while marking provider/network execution as false.

This does not apply to business work, current facts, security, money, legal,
medical, production changes, sends, uploads, or anything blocked from instant
mode.

### D-0002 — Quality docs are part of the product surface

`docs/quality` is the durable checkpoint for future website quality runs.
Future cycles should update it rather than starting from memory or chat history.

### D-0003 — Desktop sidebar stays split by job type

The Business Manager desktop sidebar should keep primary business navigation at
the top and operations/settings navigation as a lower group. This makes the app
feel like a command center instead of a flat list of every capability.

Mobile keeps the bottom taskbar shell; the desktop lower group should not be
forced into mobile as a second sidebar.

### D-0004 — Active organization owns all browser context

Database-auth and customer sessions scope memory, temporary chat, request
context, and visible transcript to the active organization id. Organizations
are separate businesses; a legacy global workspace fallback must never expose
one business's context while another business is selected.

The database-auth browser fixture must prove two-way isolation and non-member
rejection. A successful organization switch clears the visible transcript
before the new organization's context is rendered.

### D-0005 — Tenant mismatch is an authorization error

An explicit tenant id is a security boundary, not a routing hint. If a
database-auth user requests an organization outside their memberships, the
server returns 403 instead of silently substituting the active organization.
All accepted records derive their tenant/workspace label from that authorized
server tenant, never from a client-supplied `ws` field.

On hydration, server-backed CRM, proposal, and approval collections are
authoritative for the active organization. Missing server rows stay deleted;
local fallback records may survive only when they are explicitly not
server-backed.

### D-0006 — Temporary chat retrieves the relevant thread, not merely the tail

Instant conversation remains bounded, organization-scoped, and temporary, but
`recent` does not mean `blindly use the final turn`. A natural implicit
follow-up uses the active casual topic. A named return may retrieve matching
turns and their nearby corrections from the bounded window while excluding
intervening unrelated subjects.

Standalone topic changes still receive a clean context packet, and unrelated
business/accounting turns must never be reintroduced into casual conversation.
This improves continuity without turning ten-day history into model memory.

### D-0007 — Exact causes and revision state are extracted, not guessed

When the user explicitly supplies multiple cause/outcome pairs, ordinal and
reason callbacks resolve from those pairs without asking a model to reconstruct
them. When a structured plan or design is revised, `original` means the newest
explicit base statement in that revision chain. Full rollback restores that
base; named-field rollback restores only those fields and preserves the other
accepted changes.

These resolvers are bounded to explicit supported shapes. They must decline
ambiguous input instead of inventing state, stay inside temporary
organization-scoped context, and never perform an external action.

### D-0008 — Owner time stays separate from project cash

ChicagoShots project finance can record the owner's minutes and an internal
hourly rate as an estimate. Report that amount separately from actual expenses
and payments, and label the combined figure as contribution after owner labor,
not profit. Keep currencies separate and preserve unavailable cash evidence as
unknown. Clearing the estimate must not alter accounting records.

## Decisions Needed Later

- Exact subscription package names and module bundles.
- Public pricing and billing provider timing.
- Whether PhantomPlay gets a separate public URL/brand shell.
- Official supported browsers and device matrix.
- Exact mobile navigation strategy for heavy admin modules.

## 2026-12-04 - Retained editors and real video evidence

Keep both editors; the owner revoked their removal. Make actual Deliverables reachable, preserve every existing publishing tab, expose individual video evidence beside account charts, and provide an honest free bulk file handoff. Unknown metrics remain unavailable; a transfer package is not a provider upload. After analytics, prioritize organization, follow-ups, CRM, employee onboarding and AI work under oversight using genuine scoped records. See VIDEO_INTELLIGENCE_20261204.md.

## 2026-12-04 - Exact business actions and evidence-based readiness

AI status must distinguish configured credentials, service health and completed model execution. First hydration performs scoped reads; explicit manual refresh remains available. Organization actions target only the selected business and preserve their captured identity/version through preview and publish. Legacy verified configuration authority does not imply database people membership. Simplify retained media controls while keeping every action and actual file preparation. See OPERATOR_READINESS_20261204.md.

## 2026-12-04 - Employee admission and available observations

Invitation creation exposes the returned link for explicit private sharing, without claiming email delivery. Account links must work for restored sessions without automatic logout. Admission preserves existing roles; owner/removal operations use current database authority and atomic invariants. Analytics headlines show the selected metric's latest available dated observation while keeping newer nulls and gaps visible. The account report remains14 days, actual video content coverage is unresolved, and source-only rollback requires the compatible reader for new fragment links. See EMPLOYEE_ANALYTICS_READINESS_20261204.md.

## 2026-12-05 - Saved multi-platform content drafts

Put compose-once, per-network versions directly in Drafts while retaining Ideas, Deliverables, native Publish and Planner. Save editable compositions independently of scheduling. Preserve each network's caption, ordered originals, format and time. Require a separate explicit Metricool publishing authorization and exact review/confirmation; existing analytics consent remains read-only. Count each destination against the shared Free allowance without inventing used/remaining totals. An unknown provider outcome requires review rather than an automatic new send. Preserve local editing for other businesses and members. See METRICOOL_MULTI_PLATFORM_DRAFTS_20261205.md.

## 2026-12-07 - Whole-workspace data and action followthrough

Treat the owner's empty-page complaint as a data and workflow defect, not permission to seed sample businesses. Connect existing native sources to Files, Money, Projects and Studio. A source outage is unknown, not zero records. A successful template or project handoff opens its exact server-acknowledged plan. Original booking requests, production plans and provider reservations keep their separate meanings. Preserve both editors and authored drafts. Await lazy renderers, recover failures with Retry, and prevent old-page updates from cancelling navigation. Keep the PhantomForce public-site starter as an explicit PhantomForce suggestion; never create a live site, products or activity merely because another business opens Websites. See WORKSPACE_COMPLETENESS_20261207.md and the source/action audit.

## 2026-12-08 - Internal analysis and client interactions

The owner clarified that PhantomForce is for staff to analyze statistics and handle client interactions. Client booking forms belong on ChicagoShots. Replace PhantomForce's booking-form builder and its duplicate Calendar setup panel with internal request review: original saved briefs, search, loaded-page counts, manual AI analysis, internal stages and source-linked project work. Quote and calendar panels show saved evidence without authoring or scheduling controls. Retire the generic Bookings navigation and call suggestion; normalize old shortcuts to the permitted internal Client requests or Inbox destination. Preserve all public ChicagoShots endpoints, original records and history. This does not retire the video/photo editors or other internal business tools. Resumed and released December 9; see INTERNAL_REQUEST_BOUNDARY_20261208.md.
