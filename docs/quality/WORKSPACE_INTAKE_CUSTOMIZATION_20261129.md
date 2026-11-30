# Workspace intake and effective customization — M10

This continues the active hub goal after M9 commit
`e0904b6b6b6c7d954098d7e10fdc4820b1f31848`. Candidate build
`phantom-live-20261129-263` adds first-party
hosted contact forms and makes existing published workspace cosmetics effective.
This is not evidence of a connected external social account or brand website.

## First-party intake

Workspace owners and administrators can create a contact form from **Channels**.
Creation starts paused; the manager reviews its title and introduction, then
explicitly enables it. The server binds an immutable random form identifier to
the workspace. The hosted URL can be shared or linked from an owned website.
Hot Flash Docs and Gridiron Queens therefore need no guessed website mappings.
Actual website deployment and account mappings remain separate work.

Anonymous visitors submit a question, review or concern, with optional contact
details. Submitted identity is unverified. The form grants no quote-publication
permission and performs no email, reply, testimonial or social publication.
Only a committed private submission yields a receipt. Ambiguous sends preserve
the draft and retry the same content-bound key; an exact committed retry retains
its receipt after the form pauses. Changing content under an existing key fails.

Configuration, submissions and local triage share one bounded private document
and lock, so pause, receipt creation and triage linearize. Configuration versions
are independent from submission and triage writes. Corruption, invalid paths,
unknown locks and unowned pending files remain preserved. The store holds at most
1,000 submissions per form and the Inbox projects at most 200 newest records,
with explicit partial coverage. The public route has bounded JSON, observed-peer
rate limits and a honeypot; it does not trust forwarded client-IP headers.

The public page has no authenticated app boot or third-party resources. Its API
client omits credentials and follows no redirects. The static server supplies a
self-only content policy and prevents framing. No browser storage saves messages.
The private settings client captures workspace and login, aborts on scope changes,
rejects mismatched responses and validates the exact canonical share link.

## Inbox and separate analytics

Hosted submissions and native YouTube comments retain independent durable owners.
Their request-local adapters are composed for the authenticated current manager.
One adapter failure yields only that source's unavailable status; it cannot erase
the other's items or block its local triage. Generic Inbox persistence rejects
reserved private sources, so it cannot copy message bodies into saved snapshots.

The hosted analytics adapter exposes fixed daily counts of saved submissions,
questions, reviews and concerns. Saved chart definitions contain typed form/metric
references, not visitor bodies, emails or arbitrary URLs. These are contact-form
counts, not website visitor counts, provider analytics or a complete activity feed.

## Effective workspace customization

Business profiles establish useful defaults first; approved tenant configuration
then supplies explicit label/order/name changes. Default server module ordering
does not displace brand-specific navigation. Protected structural destinations
retain bottom utility placement and permission flags. Cosmetic configuration
cannot grant route, workspace or data access.

Studio font/surface choices use the actual server enums. Approved font families
are included in the app stylesheet request; system fallbacks remain available.
Studio drafts no longer promote unpublished colors into active configuration.
Requests capture tenant/login/generation and ignore stale results after a switch.
If a workspace switch fails, the current route remounts only for the original
tenant and login, after the request boundary reopens. An unforced render preserves
any surviving dirty form.

## Verification and activation limits

Focused client tests cover private receipts, stable retries, sanitized errors and
scope invalidation. Browser fixtures exercise public delivery, ambiguous retry,
paused forms, unconfirmed responses, settings conflicts and 320/390/1440-pixel
layouts. All messages, accounts and form identifiers in fixtures are synthetic;
the fixture browser permits only loopback network requests.

Focused checks passed: intake store/projections 58, actual HTTP/Inbox/Analytics
integration 105, private-source composition 10, browser clients 37 and public/form
settings browser 44, and actual Hub/Channels integration browser 14. Customization passed 48 behavior checks, 16 checks against
the actual server schema, and 43 browser checks. Strict fixture TypeScript and
the source build passed. Existing native YouTube projections (128), analytics
sources (83), and commerce experience (144) passed. Change memory passed 704.

The full gate initially found an older session fixture applying configuration
without a tenant identifier. The product correctly rejected that unscoped input.
The fixture now compares verified platform-owner and customer authority in one
exact workspace, retaining both original access assertions and adding rejected
unscoped/wrong-workspace cases. The unified-app checks and focused customization
checks passed after this correction. No production access fallback was added.

Peer review also found Channels could destroy an unsaved form when its unrelated
records request finished. Channels now owns only its intake settings requests;
an integration browser fixture covers late records responses, drafts, saves and
workspace disposal. Static HTTP checks cover the exact public API gateway,
self-only headers, and a missing intake file returning 404 instead of booting
the authenticated app.

The full critical gate passed **93/93** checks. The final composed browser wrapper
also passed all 44 public/settings and 14 actual Hub integration checks. Canonical
deployment verification is recorded separately before reporting this build live.
Native Meta authorization is a separate internal
foundation under development. Facebook/Instagram comments, reviews and webhook
ingestion are not activated by this release. Real Google configuration/consent and
complete startup writer coverage are still required for actual Google feeds.
