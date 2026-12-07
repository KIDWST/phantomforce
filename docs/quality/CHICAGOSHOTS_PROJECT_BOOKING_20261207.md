# One customizable ChicagoShots project booking form — December 7, 2026

The owner rejected the call scheduler and requested one booking form that can be
changed to describe the actual project. The website now has a single project
request form. All booking links open that same form. There is no public call
modal, fixed appointment length or calendar-authorization step in this journey.

## Form and project workflow

The published form starts with a detailed brief, goals, multiple deliverables,
flexible dates or a date range, approximate times, location/travel, budget,
references and contact details. Only the configured visible required fields are
required. Date and time answers describe the requested production; they do not
reserve a conversation or create a provider event.

ChicagoShots managers edit the form in PhantomForce Bookings or Calendar:
title, introduction, submit/success wording, questions, types, help, placeholder,
choices, required/visible settings and order. Fields can be added or removed,
including default contact fields. Optional semantic mappings identify useful
project-summary/date fields without making those questions mandatory. Eleven
safe field types cover text, long text, email, phone, URL, number, date, time,
select, multiple choices and checkbox. Arbitrary HTML/scripts are not executed.

Save draft does not publish. Explicit Publish promotes the exact saved draft;
Pause controls new submissions. The live website fetches the published schema,
so later form edits do not require a GitHub Pages deployment. A changed form
requires the visitor to review the current questions before creating a new
request. Interrupted submissions retain the exact original request identity.

Bookings and Calendar show the project summary, requested date/range, workflow
stage and original answers. Opening details retrieves the immutable form and
answer snapshot from that submission. Later wording/type/deletion changes do
not rewrite old briefs. Review stages are internal manager decisions. Marking
a project booked requires a verified, source-bound calendar reservation; a
requested date or an availability result alone cannot confirm it. Inbox receives a bounded,
read-only projection of the same records rather than another private copy.

## Authority and compatibility

The new project form and submissions use an isolated encrypted namespace. The
previous fixed hosted contact/review intake, detailed inquiry records, legacy
consultation journal and provider receipt readers are preserved. Earlier
consultations appear only in secondary history when actual saved rows exist.
They are not converted into project bookings. Project calendar authorization
uses a separate native grant and full project intervals; the public form stays
usable while that provider setup is incomplete. ChatGPT's Calendar connection
does not authorize PhantomForce.

Native owner/admin membership, current login/session, write authority, exact
saved versions and final private response fences remain required. Public
submissions validate the exact published form identity/version/digest and typed
answers, enforce origin/rate/size boundaries, and store content-bound original
retry receipts. Existing receipts can be recovered after later form edits or
pausing; a reused key with changed content cannot create or claim another brief.
Public responses never return contact details or saved answers.

Project Inbox projections add at most 100 records to the existing bounded
private source view. The aggregate cap changes from 3200 to 3300 while the old
provider caps and source-specific failure isolation remain. Source failure or
permission revocation cannot delete another source's response or copy private
project records into the generic inbox journal.

## Release practice

Development stays in the C: operations worktree. The G: deployment remains
serve/sync only. No live dummy project, email, message, consent, provider event
or grant is used for testing. Tests exercise actual encrypted state, Fastify
routes, source fences, real response/client contracts and owned hidden loopback
browser profiles. Private stores are never restored on source rollback.

The prior call-oriented interface tests are superseded where they asserted the
rejected primary call widget. Its standalone custody/receipt tests remain;
new project-form and actual Bookings/Calendar tests establish the accepted flow.
Final checks, deployed commits and public asset verification belong in the
shared process vault. This release does not claim the broader PhantomForce
product goal is complete.

## Connected review checkpoint

Build `phantom-live-20261207-289` composes original briefs with advisory project
intelligence, private draft rates and exact server quote receipts, and a separate
full-project Google Calendar workflow. Rates can be reviewed before the first
real submission. The proposal starts at seven editable packages and a 30%
credited deposit; approval is explicit and payment collection stays disabled.
No merchant or payment terms have been activated.

AI reviews require the saved business route and its own credential or a verified
installed local model. The observed ChicagoShots route is saved, but its tenant
provider credentials are absent. An Analyze button cannot create missing access.
Automatic review/notifications are off. See `PROJECT_INTELLIGENCE_20261207.md`.

Calendar setup, consent and owned-calendar selection are explicit in Bookings.
The provider app and grant are still missing. Source-bound reservations check
the entire selected interval and buffers, save a pending claim, and verify the
exact Google event. Saving Booked rechecks that event and carries the Calendar
head fence through the final project publication and response. Google has no
atomic free/busy-and-insert API, so independent simultaneous writes from other
apps remain a limit. See `PROJECT_CALENDAR_20261207.md`.

The owner asked for background work only. Implementation and verification use
files, API fixtures and owned hidden test profiles; no signed-in browser or
desktop is controlled and no real event, message, submission or charge is used
as a test. Public byte/build/API checks after deployment are read-only.
