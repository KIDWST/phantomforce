# Native Meta custody foundation — M11

This internal foundation follows deployed M10 commit
`a232a54374b8549b4cb6eefed11d30e5e927675f`. App assets remain build
`phantom-live-20261129-263`. No routes, provider connections, activity feeds or
background jobs instantiate this foundation. Every status reports
`activationReady: false`; scoped retirement reports
`runtimeRegistryCleanupRequired: true` and `providerRevoked: false`.

## Authorization and private custody

The Meta-specific app gate, transport and foundation use separate capability,
proof, filename, encryption and AAD domains. The shared filesystem guard supplies
private-directory validation only; Google identity or receipt objects cannot
authorize Meta installation. No legacy plaintext social token is imported.

The configured authorization model is explicit: `facebook_page_linked` or
`instagram_unified`. Instagram Login is not implemented. The Page-linked subject
is an app-scoped Meta login subject, not proof of a natural person's identity.
Unified verifies the business integration system user and its client business
separately from selected Instagram accounts. See the official
[Instagram overview](https://developers.facebook.com/documentation/instagram-platform/overview/)
and [Unified authentication](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication).

A fresh authorized workspace manager starts a durable encrypted, tokenless
attempt. The exact session/workspace/state/configuration/app fence is consumed
once. Actual code exchange, token inspection, principal verification and owned
asset enumeration issue opaque short-lived process-local proofs. Selected Page
tokens are independently inspected and verified; linked Instagram mapping uses
the actual sealed parent User token, not a borrowed token or an unsupported Page
token field. Page tasks are matched to the requested feature, including
analytics-only `ANALYZE`. See the [Page reference](https://developers.facebook.com/docs/graph-api/reference/page/)
and [Insights guide](https://developers.facebook.com/docs/insights/get-started).

Provider calls occur outside the app gate. Fixed-origin/versioned requests bound
time, response bytes, requests, pagination and cancellation; paging URLs cannot
select an arbitrary host. Tokens and provider error bodies do not enter public
errors or logs. Proofs bind exact actor, app, tenant, configuration, asset selection
and token evidence; cloning or serializing a proof grants no authority.

One encrypted app document owns configuration, pending attempt indexes, installed
grants and asset bindings. The consumed attempt exists before a provider-bearing
pending write. Atomic CAS, owned exclusive pending files, authenticated pending
inspection and crash-preserving cleanup retain peers. Pending copies are never
promoted as authorization. Unknown, corrupt, changed or unowned files remain
preserved. A disappearance after a successful file observation fails closed.

Local detach and expired-grant cleanup cancel only affected tenants' pending
attempts; another workspace can finish its actual authorization. Same-tenant
pending cancellation is intentionally conservative until record-specific
reconnect exists. App configuration/disable/secret changes retain the app fence.
Installed peers survive local retirement. Fresh role and expiry checks also run
after asynchronous gate release and immediately before returning private data.

The foundation enforces a local 29-day maximum verification deadline plus actual
token/data-access expiries. This local bound is not a claim of Meta policy approval
or a complete recurring verification/retention workflow.

## Verification and remaining integration

Passed: **87** composed foundation checks, **24** transport checks and **11**
independent return-authority checks, with strict typechecking of all fixtures.
The fixtures use actual encrypted stores, real consumed-state/proof flows and a
real subprocess crash around pending publication, with synthetic Meta responses.
They cover app/principal/asset/scope/task mismatch, mutable inputs, UTC/proof
expiry, final role loss, missing/changed files, unowned pending preservation,
cross-workspace pending completion, scoped retirement and preserved peers.
No production configuration, grant or account content was accessed.

Before activation, integrate the runtime registry and controlled startup recovery,
actual app configuration and consent, account lifecycle, read-only comments/review
adapters and encrypted activity caches/projections. Native signed webhooks,
deauthorization/deletion callbacks, status acknowledgements and applicable policy
acceptance remain required. Grant custody alone does not establish comments,
analytics, webhook, publishing or reply readiness. Other social platforms and
custom record instances remain ongoing goal work.
