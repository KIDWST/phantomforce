# Whole-workspace followthrough — December 7, 2026

This owner-requested checkpoint follows build289. The owner reported that many
PhantomForce tabs still looked empty and asked for the whole application to work.
It does not resume the expired July evolution schedule or claim all integrations
are activated. Development and verification stay in the background, using owned
hidden profiles and synthetic loopback APIs rather than the owner's browser.

## Repaired journeys

- **Navigation:** lazy render promises are awaited. Failed imports/renderers show
  a real Retry action. Old-page store notifications cannot cancel an explicit
  transition. Late render completions cannot replace a newer route. Worklist CSS
  loads directly for its route instead of depending on a previous Home visit.
- **Files and editors:** Files reads the real uploaded-original and Asset Cloud
  sources independently. Search, pagination and explicit retry expose existing
  media. Asset Cloud no longer skips the file at each page boundary. Media Lab
  pages its catalogue and retains separate native user/business editor drafts.
  Leaving pauses/detaches the old timeline; both video and photo editors remain.
- **Studio:** all native reads, file callbacks and thumbnails capture their
  original identity. Independent saved production records remain available when
  the aggregate Studio source fails. Missing totals are not fabricated as zero.
- **Content:** original-file failures are retryable. Failed publication history
  cannot enter a read/render loop. Blank previews do not invent captions, call
  invitations, PhantomForce branding, approval or publication. Authored copy and
  existing multi-platform draft/publishing flows remain intact.
- **Money:** an unavailable ledger shows unknown values, preserves unfinished
  manual/CSV drafts and exposes exact retry. Saved native invoices have their
  own paginated list and details, independent of ledger availability. Currency
  and recorded statuses retain their source meaning.
- **Projects and templates:** incoming original booking requests are visible in
  Projects for authorized managers. Opening a brief fetches its original snapshot.
  A successful template save can open the exact acknowledged record immediately.
  Requested dates and owner review stages remain distinct from reservations.
  After reviewing the original request, Create production plan saves one native
  draft with an immutable source link. Retry/reload resolves the same current plan
  and preserves owner edits. Open linked plan opens that exact acknowledged record.
- **Websites and integrations:** website starter suggestions respect the current
  business and require an explicit action. Opening a page cannot create a fake
  live site or activity. Existing authored site records are preserved. A native
  site build cannot trigger a publish-request with a replacement login. Failed
  repository reads cannot advertise a verified scan or current scan readiness.
  PhantomStore's local fallback retains preview entries without claiming live
  products, verified reviews, ownership or checkout. A stale checkout response
  cannot launch after the native catalogue becomes unavailable.
  Runtime separates neutral capability definitions from a dated, successfully
  returned worker snapshot. Source failure leaves counts unknown and exposes Retry.

The focused media and source details are in
[MEDIA_ASSET_VISIBILITY_20261207.md](MEDIA_ASSET_VISIBILITY_20261207.md) and
[WORKSPACE_SOURCE_FOLLOWTHROUGH_20261207.md](WORKSPACE_SOURCE_FOLLOWTHROUGH_20261207.md).
The route/action matrix is in [WORKSPACE_AUDIT_20261207.md](WORKSPACE_AUDIT_20261207.md).

## Verification boundaries

The full shell audit exercises ChicagoShots owner and PhantomForce operator
navigation at phone/desktop widths. Its synthetic unavailable-provider responses
prove rendering, retry, draft forms and route behavior; they do not prove actual
provider availability, real account contents or all possible action combinations.
Separate real native-store/HTTP fixtures verify saved data and authority semantics.
No live business record, customer message, social post, game, payment, calendar
event, provider consent or deployment approval was created as a test.

Focused source suites, browser fixtures, retained shell/editor checks, the build,
change-memory guard and canonical source verification are recorded in the release
receipt. Tests produce inspectable JSON/screenshots under ignored `tmp/` folders.
These are synthetic test screenshots, not authenticated production screenshots.

## Remaining product work

- Source availability still depends on the selected business's actual credentials
  and provider grants. This checkpoint does not turn an unavailable service into
  data or infer analytics from an empty response.
- The native project Calendar app/grant, merchant connection and selected AI
  credential remain separate setup requirements recorded in the booking release.
  No appointment, charge or model inference is implied by a saved plan.
- Existing originals, generic production plans, Studio campaign deliverables,
  incoming requests and Calendar receipts retain distinct source identities.
  Gear remains owner-maintained physical inventory.
- A broad render audit is not certification that every business workflow or
  third-party automation is production ready. Continue from concrete failed
  journeys and source coverage, rather than inserting samples to fill screens.
- The generic record document retains its existing single native writer-process
  assumption. This release does not claim independent concurrent API-process
  writer safety or introduce a data migration.

## Deployment and backout

Only `origin/main` and the clean canonical G: deployment are served. Source-only
backout must preserve durable record bytes and optional source links/receipts;
the old generic record reader/writer compatibility fixture checks this. Never
delete the data namespace, saved media or authored site drafts as a UI rollback.
The first December 7 preflight saw the expected feature branch/dirty candidate;
current app/local health passed and the retired admin hostname failed DNS.

## Build290 release checks

- Full frozen-source sidebar/action replay: 112 page captures plus two policy skips,
  178 candidate action checks, no flagged blank/action exception/document overflow,
  no protocol failures. Four intentionally blocked fixture operations remain
  recorded. Artifact: `tmp/workspace-completeness/2026-12-07T14-47-10-702Z`.
- After the final isolated Runtime/Store/Studio changes: Runtime23 source and14
  actual-shell browser checks, Store23 actual-function/handler checks plus a
  two-width main-shell replay, and Studio19 scope checks plus a two-width layout
  replay. Studio's saved production entry is explicitly checked inside the
  initial viewport; notice height is below300 pixels at both tested widths.
- Route recovery2 cases and direct-record styling8 cases passed on build290.
  Their exact captures are `14-55-16-610Z` and `14-55-20-159Z` under
  `tmp/workspace-completeness`. Final compact Studio: `14-56-30-769Z`;
  Store: `14-56-38-575Z`. Original screenshots were visually inspected.
- Native project handoff33 HTTP/store/compatibility checks,17 typed client checks
  and29 actual native-store/browser checks. Native worklist87 retained checks.
- Files25 client/source checks,16 actual paginator checks and20 browser checks;
  Media21 scope checks and13 browser checks; Content22 source and22 browser checks;
  Money28 browser checks; Sites22 browser and8 native publish-scope checks;
  Hunter8 availability checks. Retained shell585, video editor28, Deliverables135,
  content-draft64, mobile integrity and source-contract checks passed.
- TypeScript/contracts build passed. Change-memory passed994 checks. Diff checks
  passed. New text sources were checked with strict UTF-8 decoding; the two new
  CP1252 files found during integration were converted without semantic changes.

These are development verification counts, not real provider activity or a sum
of unique end-to-end business outcomes. Canonical commit/health verification is
recorded separately after deployment.
