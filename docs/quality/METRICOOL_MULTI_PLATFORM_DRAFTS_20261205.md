# Multi-platform drafts and reviewed Metricool scheduling

Build: `phantom-live-20261205-285`. Base: `a9b9e1dd5a79e6e4b6147382d3be25de931972f0` (build284).

The owner asked to put Metricool's multi-platform workflow in PhantomForce's draft content area. The existing Drafts tab displayed ideas rather than saved post drafts, and its actions did not open an editable saved record. The native Metricool connection was deliberately read-only. This candidate adds a real draft composer and a separate, explicit publishing authorization.

## Draft workflow

- Drafts lists actual saved posts with New/Resume, shared content and preserved per-network versions. Captions, formats, ordered media, times and YouTube title/audience choices are explicit. Disabling a network does not delete its edits; inheritance can be restored deliberately.
- Save and schedule are separate actions. Ordinary native draft saves preserve the typed complete composition without requiring Metricool OAuth. Per-user local working backups retain unsaved work. Unsupported business/member contexts keep local/native draft editing without attempting the ChicagoShots owner-only publisher API.
- Saved media uses exact canonical server asset identities after verified private backup. Every shared/variant/thumbnail reference is remapped atomically; titles, array positions and a first-file fallback are never identity evidence. The working draft is preserved locally if backup fails, without claiming server availability.
- The free-plan preview counts one eventual publication per selected destination against one shared 20-post monthly allowance. Drafts do not consume it. Actual used/remaining counts are unavailable unless read from an authoritative source; they are not inferred from local schedules.

## Publishing boundary

Existing analytics OAuth, encrypted custody, read-only transport and report formats remain unchanged. New publisher files use separate purpose-bound encrypted custody and explicit `mcp:read mcp:write` consent. Failed/cancelled consent does not disconnect analytics. Only current ChicagoShots database owners/admins with current write entitlement may review or schedule.

The backend verifies advertised structured scheduling schemas and exact brand/account identities. It does not invent opaque `info` payloads or infer required YouTube choices. Unsupported contracts/formats remain unavailable with an honest Metricool handoff. Actual production tool compatibility can only be verified after the owner authorizes this new connection.

Review freezes the exact resolved captions, destinations, formats, source versions/SHA, timezone, future time and tool schema digest. Confirmation durably claims the exact request before any non-idempotent call. Each destination has a separate recorded outcome. Same-request replay returns its record; changed payloads and fresh reviews cannot silently create duplicates. Ambiguous responses become Attention and never automatically retry. Provider receipts mean scheduled, not published. Metricool schedules are not also queued to PhantomForce's native dispatcher.

## Private media delivery

Only verified saved originals are eligible. After explicit confirmation, an immutable delivery copy is stored purpose-encrypted with a hash-only, bounded capability. Raw delivery URLs exist only in the server/provider request and never in frontend receipts, logs, process notes or a public catalog. Original editing/deletion cannot alter the approved frozen copy.

The existing saved-original limit is 12 MiB. Private-media schedules are limited to seven days ahead; delivery expires 24 hours after the target time, with an eight-day maximum. Capability storage is bounded at 128 files and 256 MiB of encrypted bytes. Current standing organization/publisher authority is checked for each fetch and again at the final synchronous response fence. Normal browser logout does not cancel an already approved delivery. Disconnect, changed standing authority or expiry prevents access. Attention retains an already approved copy through its bounded lifetime because a timed-out provider may still have created the post.

The anonymous GET/HEAD route supports bounded single ranges, denies malformed/wrong-token requests before loading encryption keys, and does not follow arbitrary paths or URLs. Publisher namespace logging is suppressed and malformed or encoded private paths return generic responses; unrelated route behavior is retained. The separate callback is uncacheable, referrer-free, frame-denied and served with a same-origin script CSP; a missing callback cannot fall back to the authenticated SPA.

## Verification and operational limits

Development uses owned synthetic HTTP/browser/MCP fixtures, disposable originals and private temporary keys. No real Metricool authorization, provider post, user media read or social publishing action is performed. Focused backend tests cover custody/transport, claims, HTTP/final fences, serializer privacy and actual service-to-media delivery. The media suite verifies frozen bytes, restart, ranges, standing revocation, final publisher snapshot changes and actual encrypted capacity accounting. Existing analytics regressions remain required.

Final build285 source checks: root build and server TypeScript passed; draft model113, actual Content Hub integration64 and publisher browser-client65 passed; publisher core88, transport27, HTTP63, actual production Fastify/Pino boundary399, encrypted media477 and actual service/media integration18 passed. Actual static-server callback/privacy checks and change-memory958 passed. Existing analytics transport151/custody135 and retained native publishing/integrity checks passed unchanged. Browser layouts and final release proofs are recorded in the sanitized process vault after deployment.

The final actual-composer browser matrix passed188 checks at320,390 and1440 pixels with six inspected screenshots and no horizontal overflow. It exercises local/native modes, current and stale private denials, exact original-request recovery, planner links, explicit deletion/capacity, file-size refusal, format placeholders, escaped verified titles and retained read-only controls. Fixtures use a hidden owned browser profile and loopback-only service; every fixture process exited before deployment.

Source backout must preserve the new publisher/media backend while any remote schedules may still need its delivery URLs. Reverting to build284 removes that reader and can break queued media. Before a backend backout, retain a compatible delivery reader or verify remote jobs/capabilities are retired; a source-only package does not establish that private operational condition. Backout does not cancel remote Metricool schedules. Preserve current grants, encrypted artifacts and original keys; never restore old private state. No schema, dependency or legacy custody-format migration is required.

Manual canonical preflight, change-memory, focused checks, an independent source-only checkpoint, normal fast-forward Sync and read-only served-source/authority verification are required before claiming this candidate live.

References: [Metricool multiposting](https://help.metricool.com/multiposting-edit-per-social-network-85out), [Free-plan limits](https://help.metricool.com/main-differences-between-free-and-paid-plans-bl0v9), [MCP access](https://help.metricool.com/mcp-limits-and-plan-requirements-h72jg).

## Gateway follow-up: build286

Build285 reached canonical production at commit ddc6e2986384471c5e7ec211a883e818f72cff76. The read-only served-source verifier passed all40 public assets and protected publisher401 checks, but11 private-media/encoded-path checks exposed the gateway replacing the correct native API no-referrer policy with its default. Direct API status, body, no-store and no-referrer were correct; the error was isolated to outer response-header precedence.

Build286 adds a bounded publisher-namespace privacy policy before gateway body reads, retained across upstream responses, denials, body-limit and transport errors. Classification never changes the upstream path, proxy allowlist, authority or retry behavior. Publisher/backend code and saved drafts are unchanged; app cache references advance together. The actual HTTP static-server fixture passed101 new publisher cases, including canonical/encoded/case paths, GET/HEAD, upstream200/401/404/503, transport502 and body-limit413; neighboring defaults and existing privacy tests pass. The unchanged draft logic passed242 checks and the actual build286 browser repeated188. Existing source-only M35 records remain immutable.

Unlike the pre-feature build284, build285 and build286 both include the same compatible publisher/media delivery reader. Exact source backout to285 preserves that reader and current private artifacts, while restoring the weaker outer referrer policy. A source proof still does not inspect, cancel, restore or prove the state of real provider jobs. Final live verification and source-doctor limitations are recorded in the process vault.
