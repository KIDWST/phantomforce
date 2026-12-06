# ChicagoShots quick booking — December 6, 2026

Owner-requested integration of ChicagoShots.com, PhantomForce Bookings and
Calendar. Existing detailed shoot inquiries, dated shoot plans, editors and
Metricool lanes remain available. A consultation does not reserve a shoot.

## Visitor and studio workflow

The website's quick-call control uses the native public booking service. A
preferred-time request is durable and appears in both PhantomForce Bookings and
Calendar with its exact time, time zone and project context. It remains a request
awaiting confirmation, never an available slot or a verified Google appointment.
Requested times do not block the calendar's actual available slots.

With a configured Google app, explicit owner consent, an owned calendar and
enabled availability, visitors can choose a returned available slot. The service
checks busy windows and its own held appointments before writing a deterministic
private Google event. Only a verified matching provider receipt confirms the
appointment. Unknown provider outcomes remain pending/attention and retain their
original retry identity. Client-side retries reuse the original submission.
The visitor can download an appointment file only after verified confirmation.

The studio view shows actual requests and appointments before connection setup.
Schedule settings are secondary. The current native workspace identity, session,
management authority and saved revision fence every owner operation. Old pages
cannot accept delayed results after a workspace or sign-in switch.

## Separate provider authorization

The Google Calendar connector in this chat is not PhantomForce's backend grant.
A sanitized read of the current native Google application configuration found no
configured clients. Real Google availability and event writes therefore remain
unavailable until the dedicated server-side Calendar client is configured and
the owner explicitly connects and enables a calendar. No existing Gmail,
YouTube or ChatGPT grant is copied, widened or presented as Calendar consent.

The private server setting is `PHANTOMFORCE_CALENDAR_GOOGLE_CLIENT`; its exact
validated JSON schema and required callback are in
`server/src/connectors/native-calendar-client.ts`. Client secrets belong in
protected server configuration, never the website, repository, chat or process
vault. Keep provider app configuration, owner authorization and schedule
activation as distinct readiness states. Do not expose technical setup details
to public visitors.

The existing no-store/no-referrer Google relay is reused. It clears query
parameters before messaging the exact requesting popup. Reusing the relay does
not reuse a mailbox authorization. The private calendar journal is encrypted,
separate from older grants and outside public source roots.

## Release and verification

Development uses the C: operations worktree; the G: deployment remains
serve/sync only. No live dummy booking, provider appointment, consent, email or
customer message is used for testing. Synthetic transport, storage and browser
fixtures exercise the production functions with isolated data and hidden owned
profiles. Public paths and paywall exemptions are exact. Booking JSON keeps
no-store/no-referrer headers through the outer gateway.

Final verification results, source commit, website deployment and actual
provider activation state are recorded in the shared process vault after
publication. This feature does not complete the broader PhantomForce product
goal or establish Google consent merely by deployment.

Focused checks pass: encrypted booking core 50, real Fastify HTTP 31, native
Calendar transport/OIDC 30, scoped client 55, outer HTTP gateway 35 and owner
browser 35. A real HTTP response also passes the actual owner UI parser; an
additional four response/parser checks bridge the actual ChicagoShots website
module (35 combined HTTP checks). Website checks pass 86 unit and 160 browser checks
at 320/390/1440 widths. Existing enterprise shell 585, business experience 293,
business isolation 25, media boundary 27, website analytics 111, static privacy,
business priorities, admin UI, TypeScript build and change memory 974 pass.
The legacy Studio UI checks pass; its old demo-auth server fixture still expects
200 from a private route that now requires native database authority and returns
503 without that authority. Neither that route nor its test was changed, and
the native authority was not weakened. Unrelated full release suites were not
rerun. The expired July preflight was executed and reports the isolated editing
branch/dirty candidate plus the retired admin hostname; local services and the
current app hostname are healthy. Final canonical source checks follow publish.

For source recovery, preserve the exact prior commit and current encrypted
booking journal. This release adds an isolated journal and does not migrate old
private stores. Never restore private data to roll back source. If actual Google
booking has since been activated, retain the compatible receipt/custody backend
while any provider outcome remains unresolved; reverting a screen cannot undo
an external appointment.
