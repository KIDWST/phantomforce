# Internal request review boundary

The owner clarified that PhantomForce is the internal analysis and client-interaction workspace. Clients submit their project requests on ChicagoShots. PhantomForce's main request journey must not present a client booking form, public form builder, commercial rate-card editor, consultation setup, or calendar application setup.

## Retained behavior

- ChicagoShots' existing `business-bookings` route opens internal request review. The legacy `bookings` shortcut resolves to that route for ChicagoShots and to Inbox for the other workspaces; normal destination authorization still applies.
- Requests are read from the existing private journal. Opening an original preserves its saved question labels, answers and dates. Request stages, analysis and linked production work remain internal actions.
- An explicitly opened linked plan uses the exact native source-linked plan identifier, including the owner's current edits. Reading requests or opening a saved plan does not create another plan.
- Saved quote and calendar receipts remain read-only evidence. A saved request, requested date, review stage or draft plan does not establish a newly verified calendar booking, payment or external send.
- Calendar retains existing dated production records without duplicating the request desk. Historical records, public ChicagoShots form endpoints and credential custody remain intact.

## Focused verification

`node scripts/test-internal-request-boundary-browser.mjs` executes the actual business Hub and request desk in a fresh hidden Chrome profile against an owned synthetic loopback HTTP server. The fixture never launches the admin static gateway, a native API, or its recovery path. All other API paths return a synthetic unavailable response; external requests are blocked.

The fixture checks Requests and Calendar at 320px and 1440px, absence of client/setup controls, GET-only hydration, explicit original access, escaped saved answers, cached analysis and internal review controls, read-only quote/calendar evidence, exact linked-plan editor integration, and current denial/tenant/session invalidation. Screenshots and an assertion report are written beneath `tmp/internal-request-boundary/`.

December 8 verification: **92 checks passed**. Component screenshots were inspected at both widths; original answers, linked work, analysis and expanded evidence fit without horizontal overflow. Evidence: `tmp/internal-request-boundary/2026-12-08T20-34-57-146Z/report.json`. The owned browser and loopback listener were closed after the run.

Existing server and public-site form compatibility suites remain required. This fixture uses synthetic source DTOs and is not evidence of real provider activation, real client submissions or a production calendar reservation.

## December 9 completion

Build291 resumes the interrupted implementation. Client requests now has loaded-page
search/filter/counts, original saved briefs, explicit manual analysis, internal
stage updates and exact linked production work. Quote and Calendar evidence is
read-only and lazily loaded. Historical consultations remain a separate read-only
disclosure. The form editor and publication/setup controls are not mounted by the
PhantomForce Hub; Calendar lists existing internal production dates instead.

The legacy generic Bookings entry is removed from navigation and search. Both
initial deep links and normal shell routes resolve it to Client requests for
ChicagoShots and Inbox elsewhere, through ordinary current permissions. The old
call suggestion and dashboard appointment-intake card are replaced by client
follow-up guidance. Other internal tools and the ChicagoShots public form remain.

Independent review found and repaired a stuck plan retry after a source-revision
change. A failed/unknown command keeps its original immutable fields and nonce.
Only a fresh canonical read of the same original fingerprint with no linked plan,
plus a matching refreshed detail revision, offers an explicit current-source reset.
Reset itself writes nothing. A later explicit Create action prepares the new
command; an ordinary unknown-outcome retry stays exact.

Focused checks: request summaries10, evidence31, dashboard7; request-desk browser60
at320/390/1440; actual Hub boundary92 at320/1440; actual-main legacy route4 at390/1440.
The retained shell passed579 checks across320,390,768,1024,1440,3840 widths. Native
template/project followthrough passed29. Public form and saved-data compatibility
checks cover68 core,37 HTTP/Inbox,11 confirmation,9 composed Calendar,54 client and
79 gateway assertions with synthetic records only. Contracts/TypeScript build,
change-memory and diff checks are required release gates.

Browser captures are synthetic source evidence, not authenticated production data.
No live client request, contact, message, quote, reservation, payment, provider
grant or inference was created for these tests. The known provider/credential
requirements are not changed by replacing the interface. Canonical source/commit
and public build must be verified before reporting this release live.
