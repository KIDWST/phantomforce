# Workspace channel status — M18

Status: validated release source for build `phantom-live-20261130-270`. The base
production commit was `3b1cfc7`, build269. One uninterrupted full critical runner
passed107/107 groups with terminal exit0 on unchanged product and verification
source. Exact landed commit, canonical Sync, SourceDoctor and public probes are
recorded separately in the shared process vault after rollout. The original
multi-workspace objective remains in progress.

Channels now has an independent connection-status panel. ChicagoShots, Hot Flash
Docs, Gridiron Queens and other authorized workspaces see the same supported
source types with their own current account access. Brand-specific shortcuts
remain under Workspace shortcuts; their labels never establish authorization.

## Metadata and meaning

One explicit status refresh uses five existing authenticated metadata GETs:

- `/api/business-workspaces/mailboxes`
- `/api/business-workspaces/youtube`
- `/api/business-workspaces/facebook-pages`
- `/api/business-workspaces/instagram`
- `/phantom-ai/ops/social-analytics/status`

These are local stored-metadata/current-authority reads. They do not sync a
provider, read message bodies, start consent, recover an attempt, send, publish
or fetch account/profile URLs. The generic result supplies only TikTok, X,
LinkedIn and Pinterest. Its older Google/Meta entries cannot replace native
Gmail, YouTube, Facebook or Instagram status.

The pure summary contains fixed provider labels, returned/visible counts,
setup/access states, fixed feature coverage and actual saved timestamps. It
copies no account IDs, names, email addresses, handles, app/client keys, arbitrary
messages, bodies or URLs. A metadata response is not a complete-inventory
receipt: all workspace-total flags remain false. A configured manager's returned
empty list can be reported as empty without asserting that no other account or
legacy/uninstalled custody exists. Unconfigured/error/role-hidden results remain
unknown rather than global disconnection.

Accepted connections, readable sources, attention peers and unfinished consent
are independent. Expired attempts and interrupted recovery do not appear as
ordinary active sign-ins. An already accepted YouTube retirement is local cleanup;
its original OAuth deadline does not require fresh consent. Requested Meta
features and sync permission do not prove effective sync/feature readiness.
Generic app credentials do not prove callback/custody admission. Facebook post
reactions and Instagram individual like counts are not inferred from list
metadata. Saved connection updates never become successful-sync timestamps.

Readiness alone does not establish received activity. Inbox now says Inbox
source available or Inbox readiness unknown where appropriate; actual saved
items and their dates remain separate.

## Lifecycle and user flow

The controller captures tenant, token, session and identity, bounds its GET-only
transport, and keeps only fixed summaries in memory. Scope changes abort/clear
the panel. Errors remove that source's former readiness while preserving peers.
Known scoped generic-connection events clear only the matching provider and
fence older responses, without an automatic fetch or provider request.

Refresh status repaints only its own mount. Website setup and hosted intake
retain the same editor nodes, drafts, selection and focus. The Hub disposes all
children before replacement and restores only cleared panels after a failed
workspace switch. Existing Inbox, Analytics and connection pages retain their
own authority checks and mutations. Channel status uses the existing lazy
Channels stylesheet, preserving the initial shell CSS budget.

## Source and observed candidate evidence

Source: `app/js/channel-readiness-state.js`, `channel-readiness.js`,
`business-hub.js`, `operations-inbox.js`, and `app/website-sources.css`.

- Metadata fixture: ten current-client-validated synthetic scenarios,40 native
  client loads,10 generic normalizations and54 method/scope/header/route refusals;
  zero external network/provider requests or production reads.
- Pure state:117 checks, including visible/global inventory distinction,
  independent features, real sync timestamps, pending expiry/recovery and
  exclusion of private identity/content.
- Actual scoped/native client:93 checks; actual Hub/browser:66 checks at320/390/1440, three brands plus an unknown workspace, precise editor DOM/draft/focus preservation, role/shared/empty/error states, known-source event fencing, held switch and failed-switch restoration.
- Existing website browser71, intake-Hub14, business experience293 and startup CSS budget1,118,308 bytes passed. Root inspected the actual ChicagoShots1440 capture; the browser owner inspected320/1440 without overflow.
- One full `npm run test:release-critical` runner passed107/107 groups: `tmp/m18-release.log`. All 1163 product/verification files remained unchanged throughout; fingerprint `7858286b1f9734a34360cc18425322954bf775a0c5bbab0d2606293fc9f7fa43`. Prepush memory839 passed.

No real account authorization or website installation is established by these
fixtures. Exact release commit, source doctor, canonical/public probes and any
remaining hostname issue belong in the sanitized rollout receipt in the shared
process vault.

Final candidate captures: `tmp/channel-readiness-browser/2026-11-30T20-12-20-255Z/`.
All names/accounts/statuses in these fixtures were synthetic. Earlier staged
fixture failures were corrected to test held in-flight cancellation rather than
requiring already completed request signals to remain registered or aborted.
No product cancellation guarantee was weakened.
