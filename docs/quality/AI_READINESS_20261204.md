# Organization AI readiness

This source checkpoint corrects the meaning and scope of the Gateway status.
It does not install, connect, start, authorize, or execute an AI provider.

## What the indicator proves

- **Not checked / checking:** this native sign-in and organization do not yet
  have a completed status read. An unloaded Hermes inventory is not offline.
- **Configured / not verified:** the organization has its own stored API
  credential, or its private runtime reports an authenticated provider. This
  does not prove a model response, quota, or successful business automation.
- **Health verified:** the existing provider manager reports a passed health
  check. Its response receipt, rather than this indicator, proves execution.
- **Sign-in/access required:** current native authorization failed. Prior
  runtime, catalogue, and bridge status is cleared rather than retained.
- **Connection required / unreachable / unverified:** missing organization
  connection, failed reachability, and unverified response remain distinct.

`getOperatorInfrastructureStatus()` adds explicit `state`, `verified`,
`connectionConfigured`, and `chatReady` fields. The legacy `configured` field
was also consumed as a literal chat-ready flag. It now remains false for this
read-only check, as does `chatReady`; existing callers display the truthful
status label instead of claiming that a credential or service health means
the selected model is ready. Both brain-route cards use the explicit state.
The retained opening animation reports interface/local facts, current scoped
AI status and unchecked execution honestly; it no longer stamps every backend
OK or claims all systems are nominal before checking them.

## Read-only hydration and isolation

`hydrateOperatorReadiness()` reads the authenticated organization runtime
configuration and, when enabled, `/phantom-ai/hermes/backend?refresh=false`.
It does not save first-run defaults, force a provider catalogue refresh, send
a prompt, or run provider sweeps. An explicit user check first rereads status,
then preserves live catalogue refresh only for the reachable, enabled private
Hermes connection. This never submits a prompt. The existing explicit
internal-owner provider sweep remains; customer checks never sweep shared
host providers.

All these requests are `no-store`, bounded by an owned timeout/abort signal,
and pinned to the captured tenant, bearer token, native session and identity.
Every continuation checks its original scope after network and body awaits.
Scope events clear data and abort pending reads; an A→B→A cycle cannot revive
an earlier request. Current 401/403 invalidates the complete prior AI status
set, including auxiliary catalogues and bridges. Stale model-choice failures
cannot roll another organization's local preferences back.

Local installed-model and shared bridge status reads retain their owner
boundary. A customer business does not inherit the host owner's model
catalogue or subscription/creative bridge as its own connection. Server-side
`businessHermesEnvironment` is unchanged: a customer requires its separate
runtime URL/key or its own API provider. Healthy owner Hermes on loopback is
not evidence that a customer business is connected.

## Verification

- `node scripts/test-ai-readiness.mjs`: actual runtime/settings code in a
  built-in VM, with synthetic native identity and fetches. Covers status
  categories, current denials, late bodies, queued saves, role/identity/token
  changes, A→B→A, preference rollback and auxiliary cache isolation.
- `node scripts/test-ai-readiness-browser.mjs`: actual complete app, main
  shell, CommandOS and native client in a fresh hidden Chrome profile. The
  fixture owns a random loopback HTTP server; `/health` is synthetic 200 and
  all unrelated APIs are synthetic 503. It never uses admin-static-server or
  its native recovery launcher. Native/external URLs are blocked. Verifies
  first-load Gateway labels, read-only business retry, explicit scope headers,
  mobile Gateway layout and late-session response rejection. Desktop/mobile
  screenshots are saved under `tmp/ai-readiness-browser/`.
- `node scripts/test-ai-runtime-ui.mjs`: retained routing/UI source contracts.

The fixture does not demonstrate real provider consent, a genuine model
response, a current owner's settings, or a running n8n workflow. n8n's retained
tool-lane scaffold is inactive/dry-run; the separate scheduled-task webhook
transport is a capability, not evidence that an n8n workflow is connected.

No backend, credentials, encryption keys, persisted provider state, dependency,
operational startup policy, or account authorization changes in this checkpoint.
