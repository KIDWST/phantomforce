# ChicagoShots private feedback and static containment

Local candidate build: `phantom-live-20261129-259`. Publish the backend before the ChicagoShots form. This is part of the ongoing command-hub goal, not proof that social accounts or mailboxes are connected.

## Resulting behavior

The website review form submits private feedback to `/api/public/chicagoshots/feedback`. The server binds every record to ChicagoShots, returns a stable receipt for a repeated identical submission, and rejects a changed payload reusing a key. Negative feedback follows the same storage path as positive feedback. Quote permission is optional and recorded with the exact server-owned policy/version/time. Identity remains visitor-submitted and unverified. Nothing is automatically quoted, published, emailed, or imported into CRM.

ChicagoShots Inbox projects these records into Reviews, showing the submitted text, consent evidence and private publication state. Other brand workspaces never load this source. The website retains email draft and clipboard fallbacks and only reports success after the complete receipt contract is confirmed.

## Intake boundary

- Exact ChicagoShots origins, strict schema and fixed tenant; no caller-supplied tenant, verification, consent-policy or publication fields.
- Body limit 16 KiB; bounded field lengths, honeypot, 1.5-second minimum and 24-hour maximum form age.
- Bounded observed-peer budgets default to 30 new records/hour and 120 attempts/10 minutes; exact retries do not spend another new-record allowance. `Retry-After` is supplied. The current gateway can aggregate visitors behind one peer, so these are shared gateway/observed-peer budgets, not independently verified visitor-IP limits. Public forwarding headers remain untrusted.
- Atomic locked storage, content-bound idempotency, explicit capacity errors and corrupt-document refusal. No silent record replacement or truncation.
- Only the exact feedback path is public/proxied; suffixes and private inbox routes retain their existing protection.

## Static privacy correction

Code review found the prior static handler checked only repository containment. This could let private server/repository paths reach its file stream. No private production path or secret was retrieved to establish the finding.

The corrected handler permits only intended public directories (`app`, `assets`, `downloads`, `phantomstore`, `support`) and named public root files. It rejects hidden/internal paths, traversal, malformed/double encodings, encoded separators, Windows backslashes/ADS/devices and trailing dot/space aliases. Exact public sync-manifest and mod-enable metadata exceptions preserve working diagnostics and games. After directory/index/SPA resolution, the actual real path is checked again; public-looking junctions cannot stream private or outside-root targets.

## Verification

- Actual static-server HTTP fixtures use disposable synthetic files and a fake API. They preserve app assets, downloads/installers, storefront/support pages and intended metadata; reject private roots, traversal, Windows aliases and private/outside junctions; and verify continued service after malformed requests. No real private files or account data are read.
- Feedback fixtures cover origin/body/timing/honeypot/rate protection, exact gateway/paywall paths, retries/concurrency, changed payload conflicts, false quote consent, negative feedback, immutable private status, corrupt/capacity preservation and ChicagoShots-only Inbox projection.
- Website unit fixtures passed 60 checks; its browser fixture passed 12 layouts at 320/390/1440 with intercepted API calls, receipt validation, retry identity, duplicate-submit controls, consent and fallbacks. No real feedback was submitted.
- Existing auth-boundary, website measurement/intake, operations-inbox, TypeScript build and change-memory checks passed. The first command-hub milestone passed all 79 then-current release checks; the two new static/feedback checks are added to the future full gate.
- Independent reviews found no remaining P0/P1 issue in the final static guard or feedback boundary. Exact deployed hashes/health belong in the shared process verification record after publication.
