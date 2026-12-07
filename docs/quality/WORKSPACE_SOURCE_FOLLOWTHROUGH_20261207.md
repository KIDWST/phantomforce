# Workspace source followthrough — 2026-12-07

The repaired paths connect existing sources and successful saves. They do not populate businesses with sample records or invent work, appointments, invoices, provider consent or outcomes.

## Files

Authenticated Files reads saved uploaded originals and, for actual database sessions, the current organization's Asset Cloud. The two sources retain their identity and show independent availability. A source error is not an empty library; an authenticated error never falls back to browser-local drafts. Native tenant/session/token/user/role scope is captured, requests are aborted on invalidation, and 401/403 is handled from headers before reading a possibly held HTML body. Search and explicit Load more expose the retained source pages. Upload/Open library routes to the existing Content Hub or Media Lab; this view does not create another upload engine.

The native Asset Cloud paginator previously returned a look-ahead row as its next cursor while the following query skipped that row. It now resumes after the last examined raw row, with a stable ID tie-breaker, scoped cursor validation and strict page limits. Orientation postfilters can return an empty visible page while retaining the next raw cursor; that is not described as the end of the source. Existing stored bytes and the original source's embedded NUL constant remain unchanged outside the reviewed pagination code.

## Template save acknowledgement

Templates retain the concrete acknowledged record's ID, title, version, kind, source and current native identity. Open saved plan appears only after a validated successful save and opens that exact current record in place. It does not choose the first record or match by title. An old tenant/login response cannot create a new-context acknowledgement. Failed writes preserve edits and do not invent a successful receipt or toast. The in-place action preserves the route/hash; it does not silently navigate away from Templates.

## Incoming project requests

ChicagoShots Projects now includes a read-only projection of the existing project-booking source for authorized managers. The source remains explicitly Requested and separate from saved production plans. Original questions and answers are fetched only after Review brief; later form edits do not reinterpret the saved snapshot. Requests retain source IDs, form version/digest, requested dates and the actual owner review stage. The component supports real source pagination, explicit refresh and Open Bookings. Denial or native scope change clears the private parent. Viewing this projection creates no record. Only the explicit source-bound handoff below can create a production draft.

## Explicit request-to-production handoff

After explicitly expanding the original brief, a current native manager can choose Create production plan. The dedicated authenticated handoff endpoint constructs only a draft from canonical snapshot semantic fields and returns an actual native business-record acknowledgement. It leaves dates unscheduled and performs no Calendar, CRM, provider or outbound action. The full original brief remains accessible through the exact immutable source link; a bounded working-brief excerpt is labeled when needed.

The native record has an optional server-only source link containing submission ID, original form ID/version/digest and immutable content hash. Generic record create/patch schemas cannot forge this link. Bounded native handoff receipts bind the original actor, cryptographic request ID and reviewed source tuple. Same-process concurrent requests, repeated clicks, lost replies and fresh service instances resolve one deterministic source-linked plan. Current owner changes to the working plan are returned, never overwritten by retry. Unknown or mismatched persisted links fail closed.

Open linked plan opens the exact acknowledged current record in place. A fresh page can resolve the native source link again without a browser-side identity map. The original source is checked before work and synchronously at guarded publication; native authority and the source/current plan are rechecked at the final response boundary. The exact release-base reader/writer preserves the new optional source link and receipt extension during compatibility verification. The existing document schemaVersion remains 1 and no migration or restore occurs.

This bounded addition retains the generic store's existing single-owner-process mutation queue. Cross-process writers to that legacy document are not covered by this checkpoint; it does not add a process-wide filesystem gate or claim multi-process durability. Guarded handoff publication uses a synchronous rename after final admission, with bounded Windows busy-file retry that rechecks original authority/source before each attempt. Existing unguarded generic writer behavior is retained.

## Remaining actual journey gaps

The previous inquiry-to-CRM endpoint reads the old inquiry journal and accepts UUID inquiry IDs. It cannot consume new opaque project-submission IDs. A new source-bound Add to CRM command remains separate work: use original semantic contact roles, request missing contact details when absent, and retain an actual Contact/audit link under current native authority. This checkpoint does not create contacts or send client messages.

Studio campaign deliverables, generic production plans, saved originals and verified Calendar reservations are different real sources. They must retain their source labels and safe Open original actions rather than being merged by title or contact name. Gear remains owner-maintained physical inventory, not media-file inventory.

## Verification

- Workspace Files client/source/authority tests: 25 checks.
- Actual production Asset Cloud paginator/projection tests: 16 checks, including a committed-baseline negative control that reproduces missing page-boundary rows.
- Actual Hub Files before/after hidden-browser fixture: 20 checks at 320 and 1440 pixels; 53 originals + 53 Asset Cloud files, search/paging, bounded keyboard scrolling, retry, held denial and session purge.
- Actual Hub followthrough hidden-browser fixture: 29 checks using the real native business-record store and encrypted project store over an owned synthetic HTTP server; exact acknowledged create/edit/CAS/reload, failed/late write outcomes, read-only original projection, explicit full-brief expansion and native denial.
- Retained enterprise Hub/worklist browser regression: 87 checks.

Fixtures use synthetic data, keys, native identity and owned loopback APIs. No live private data, native API process, provider account, customer record or outbound message was accessed or changed.


Additional handoff verification: 33 real-store/native HTTP/compatibility checks, 17 typed client/scope checks and the expanded 29-check actual native-store/browser journey. No real business writes or provider calls.
