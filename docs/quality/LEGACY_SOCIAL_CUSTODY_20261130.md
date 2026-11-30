# Legacy social custody and authenticated handoff — M16 source release

Source release: **phantom-live-20261130-268**. The prior live baseline was
c4552f9f4f52a21148f13da271f96f02e6697468 / build267. All **103 critical check groups**
passed across the preserved release prefix, corrected Social Accounts group and
remaining continuation on unchanged application source. This is combined coverage,
not a claim that one uninterrupted runner exited successfully. See the verification
record below. Canonical rollout, exact commit, startup readiness and public/private
live probes are recorded separately in the shared process vault's main Command Hub
note after rollout; source validation alone does not establish deployment or real
provider acceptance. The multi-workspace goal remains active.

The source-only intake is in the shared process vault:
`02 Projects/PhantomForce - Legacy Social Custody Intake - 2026-11-30.md`.
Its statements about production credential presence remain unknown; this work did
not inspect or copy real tokens, codes, account content or environment values into
this document or the vault.

## Scope and authority

New generic authorizations support **TikTok Login Kit / Display, X, LinkedIn and
Pinterest**. Facebook Pages, Instagram professional accounts and YouTube keep
their native connection flows, keys, records and consent. The shared generic
custody migration preserves supported installed legacy grants for all seven
platforms, without relabeling them as native grants or granting a new purpose.
Imported grants remain `legacy_unverified`; missing original app attribution is
not inferred from today's app configuration. Direct TikTok Accounts, TikTok Shop
and the external publishing executor remain separate boundaries.

`legacy-social-authority.ts` freshly loads the database login, exact user/session,
expiry/revocation and exact tenant membership. Workspace owner/admin authority is
required for connect, completion, cancellation, disconnect and sync. Current
members can read workspace status; they cannot perform those actions. Platform
app administration is separate from workspace access. A platform flag, browser
role, public handle or raw environment access token cannot supply brand authority.
Tenant keys preserve exact case and characters instead of normalizing aliases.

## Static relay and one-use authorization

`/app/social-callback.html` and the registered canonical
`/phantom-ai/ops/social-oauth/callback` alias serve the same minimal static relay.
The unauthenticated GET does not exchange a code. The relay removes query/hash
from its address before posting, loads no third-party assets, stores nothing and
uses `phantomforce.generic-social-oauth.v1`. Gateway/API logging and callback
responses use private no-store/no-referrer treatment, restrictive CSP and frame
protection; a missing relay does not fall through to the application shell.

The authenticated opener validates the exact popup object, callback origin,
protocol and state. It captures the original tenant, login/session and identity;
workspace/session changes abort requests, close the controlled popup and clear
private account state. A blocked popup has a **Continue sign-in** button that
opens that same attempt with a retained popup reference. There is no detached
`noopener` handoff link and no OAuth data in browser storage.

The service contracts are:

- `POST /phantom-ai/ops/social-oauth/start` with `{platform}` creates the encrypted
  20-minute attempt and returns its random 43-character ID/state, version 1,
  canonical registered redirect and expiry. Unsupported/external callback setup
  fails closed. The browser does not silently change a registered redirect.
- `POST /complete` carries `{attemptId,attemptVersion,state,code}` under the same
  authenticated actor/session/workspace. The attempt binds the immutable app
  snapshot/digest, redirect, protocol, expected connection incarnation/revision
  and X PKCE verifier. Codes are never persisted.
- `GET /attempts/:id?attemptVersion=1` returns sanitized saved status. An inflight
  or already completed duplicate completion returns status without exchanging
  again. After an interrupted completion response the opener checks status only;
  it never resends the code. Custody also rejects replay caused by transport-level
  retries independently of the browser guard.
- `POST /attempts/:id/cancel` carries `{attemptVersion:1}`. Cancellation cannot
  rewind an accepted exchange. Uncertain/busy cancellation retains the attempt
  and checks its saved status. Interrupted/orphan consumed execution requires
  fresh authorization rather than code replay.

Migration invalidates old actorless pending states and selections while retaining
installed grants. Old pending metadata cannot establish the missing original
login/app authority. Native provider attempts and generic legacy asset selection
are not accepted by the new four-provider entry path.

Social Settings owns this single handoff. ChicagoShots Studio and Media Lab route
Connect/Quick connect to the workspace's existing `business-social` screen.
Content Hub and Media Lab use only a sanitized same-workspace refresh event, then
reload server status; an old postMessage/storage signal cannot mark an account
connected. Generation, assets and the native provider cards remain separate.

## Encrypted credential custody

`social-connection-store.ts` exposes synchronous authenticated snapshots and
asynchronous admitted mutations. `legacy-social-storage.ts` uses AES-256-GCM with
a fresh 12-byte IV, a dedicated domain-derived key and authenticated purpose,
store ID, document revision and key ID. This is an independent legacy-social
master, with no Google/Meta/session/global-token fallback.

The default private root is `%LOCALAPPDATA%\PhantomForce\social-legacy`, or an
explicit private `PHANTOMFORCE_LEGACY_SOCIAL_DATA_DIR`. The main document is
`social-connections.v2.json`; its only deterministic uncommitted copy is
`.json.pending`. Runtime reads never create a key. The supported master is either
a stable configured `PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET` (optional key ID), or
an existing CurrentUser DPAPI-protected `social-master.dpapi.json`. Controlled
startup may bootstrap DPAPI only for an eligible empty namespace. Ciphertext
without its original key is preserved and paused, not reset with a replacement.

A live OS file gate serializes document mutations across processes. Writes bind
expected connection incarnation/revision and exact main bytes, reauthorize before
publication, write owned `wx` pending bytes, fsync, compare current head and owned
file identity/hash, then rename synchronously after the final guards. Reads and
pending recovery enforce regular non-reparse files, one hard link, pinned
identity/metadata, bounded bytes, strict JSON/schema and authenticated scope.
The document ceiling is 8 MiB. Unknown/corrupt main or pending data is never
silently replaced by an empty store. Runtime does not steal locks by PID/age.

Raw `*_ACCESS_TOKEN`, bearer and refresh environment values remain untouched but
are excluded as workspace credential provenance. Existing application ID/secret
configuration and its legacy `.env` setup path remain **outside this encrypted
store**; M16 does not claim that all application secrets or all historical files
have been encrypted. New app setup remains platform-only and fresh app-digest
checks fence an authorization against later configuration changes.

## Controlled cutover and recovery

Use the canonical launcher/Sync path. Do not manually delete a lock, run an online
sweeper, force a readiness flag, or treat `--quiescent` as authorization.

1. Hold the existing deployment mutex from before stopping/waiting for every
   known API/bootstrap/worker writer through replacement API bind. Require a
   complete known process inventory and confirmed exits; uncertain inventory
   pauses maintenance. The final inventory is checked again before bind.
2. Read the sanitized startup plan and preserve unknown source/temp/reap/pending
   artifacts. A read plan is not a lease. Bootstrap/import/finalize require the
   live launcher-issued inherited private pipe capability.
3. If empty and eligible, bootstrap the dedicated key. For a supported strict v1
   source, prepare the encrypted import first, authenticate the written target
   and persist its exact source SHA-256/length receipt. All supported installed
   platform/workspace rows are retained; unknown schema/ambiguous/corrupt input
   stops import and preserves the original bytes.
4. Retire only the exact authenticated old source through the Windows helper's
   exclusively opened handle. It pins regular NTFS directories/leaf, rejects
   reparse points and hard links, verifies SHA/length on that same handle, checks
   the live lease again and applies disposition to that object. It does not
   infer ownership from a filename. Authenticated uncommitted pending is discarded,
   never promoted as a credential installation.
5. Finalize the encrypted migration only after the exact old source is absent.
   Re-read authenticated state and require no remaining recognized maintenance
   artifacts before reporting legacy social ready. A failed/unknown legacy
   namespace remains paused while the core API can start; no guessed reset.

`Start-Hermes.ps1` bounds this maintenance loop to 60 seconds/eight passes. The
recovery manifest permits only three fixed lock kinds and two payload kinds
(legacy source/pending), at most five entries; payloads are 1..8 MiB. The current
SID-only pipe handshake binds raw-plan SHA, root, operation, nonce, exact launched
child PID and parent PID/start ticks, using a one-use live 30-second capability
with UTC/monotonic checks. Private stdin/pipe material is not placed in arguments,
logs or environment files. Bare flags, copied JSON booleans, a correctly signed
impostor process, an expired/closed broker and unknown files cannot authorize
recovery. This is a controlled startup protocol, not an online privacy cleaner.

No production migration or restart was performed by the fixture work described
here. Existing backups/unknown copies require reviewed handling; a format import
is not evidence that every historical plaintext copy has been retired.

## Analytics history and token lifetime

Analytics transport uses reviewed fixed provider origins, denied redirects,
no-store/no-referrer requests, bounded JSON bytes and timeout through body reads.
Fresh operation authority and actual source incarnation/revision are rechecked
around provider work and before durable or final private results. TikTok accepts
actual exchanged token purpose/open ID and actual returned positive TTL fields;
access and refresh deadlines are anchored before the exchange request and checked
at final storage admission. It does not assume fixed old/new documentation
lifetimes. A slow held profile cannot extend an exchanged token's lifetime.
There is no refresh execution, remote revoke activation or new posting transport
in this slice; local disconnect reports `providerRevoked:false`.

TikTok profile reads require the actual successful envelope and matching nonempty
open ID. Video statistics require a successful envelope and actual array; provider
errors or missing arrays cannot become a zero observation. Rejected/late response
bodies are canceled, including authority/config/source changes after headers and
transports that ignore abort. Studio displays unavailable custody as unavailable.
Publishing readiness also reports paused legacy custody as unavailable with no
account name. The independent executor remains usable; an approved native Page
destination cannot fall back to that executor while its source is paused.

`social-analytics-history.ts` deliberately retains its existing **unencrypted
JSON** format. Its observation schema records account/content references and
measured aggregate snapshots; new appends exclude credential tokens and inbound
bodies while preserving unknown existing evidence fields. New observations bind exact
connection incarnation/revision as well as account ID and observation time.
Legacy unbound observations can remain historical only while the installed grant
is explicitly `legacy_unverified`; fresh authorization or same-ID recreation
cannot retarget them as current evidence.

Append requires fresh caller admission and holds the actual credential read gate
across history I/O. Private root/directory/leaf identity, exact main bytes,
exclusive owned pending, fsync and final source/authority checks protect commit.
The final rename has no intervening await. Issued history read fences combine
current source and exact file evidence; a serialized/cloned view cannot mint one.
Outer HTTP final authority runs before synchronous final fences. Old/unknown
`.lock`, `.reap`, `.tmp` and `.pending` bytes, corrupt data and unknown existing
observation properties are preserved rather than discarded or PID-reaped.

The existing retention policy is explicit: at most **1,000 observations per
workspace**, up to 20 sampled content rows per observation. Default overflow
rejects; the service explicitly requests `drop_oldest` and returns the dropped
count. A snapshot too old to survive that window is not falsely reported saved.
Observation dates, missing values and actual zero remain distinct. Lifetime
sample totals are not daily growth, and changing the sampled videos can change
those totals. The view discloses its bounded history. M16 adds no age-based
history erasure and makes no claim to satisfy every provider's later retention
or direct-Accounts lifecycle requirements.

## Observed development verification

All provider/credential values below are synthetic and isolated. This is focused
evidence, not the final combined release or a real-account acceptance claim.

| Fixture | Observed result |
| --- | --- |
| `server/scripts/test-legacy-social-authority.ts` | 30 current database actor/session/workspace/role/lease checks |
| `server/scripts/test-legacy-social-transport.ts` | 48 origin/redirect/body-bound/timeout/cancellation/typed-error checks |
| `server/scripts/test-legacy-social-store.ts` | 65 actual encrypted custody, actor, CAS and retention checks |
| `server/scripts/test-legacy-social-migration.ts` | 44 strict import, authenticated inventory and retirement-provenance checks |
| `server/scripts/test-legacy-social-crash.ts` | 26 actual process/crash/concurrency and credential/history gate checks |
| `server/scripts/test-legacy-social-encryption.ts` | 23 original key, independent custody and Windows DPAPI checks |
| `server/scripts/test-legacy-social-http-boundaries.ts` | 284 actual HTTP/current authority/app/source/one-use/expiry/envelope and final-response checks |
| `scripts/test-social-oauth-client.mjs` | 52 checks; strict scope/envelopes, duplicate guard, status-only lost response/cancel recovery, no storage/logging |
| `scripts/test-social-oauth-callback.mjs` | 22 checks; actual relay scrubs query before post and carries no storage/exchange |
| `scripts/test-social-oauth-browser.mjs` | 43 checks; fresh owned Chrome at 320/390/1440, actual popup/relay, synthetic intercepted provider documents only |
| `server/scripts/test-social-oauth-client-http.ts` | 28 checks; actual client → Fastify → service → encrypted custody, four providers, inflight duplicate/lost response, wrong login/tenant and late unlink/demotion |
| `server/scripts/test-social-analytics-history.ts` | 35 checks; retained measured semantics and existing provider enrichment under actual custody/admission |
| `server/scripts/test-social-analytics-history-fences.ts` | 41 checks; final authority/file CAS, same-millisecond recreation, legacy lineage, unknown/corrupt/hardlinked bytes, bounded explicit retention |
| `scripts/test-medialab-social-routing.mjs` | 15 checks; actual module routing, stale workspace isolation, no independent popup |
| Existing native parent fixtures | Facebook 11, Instagram 19, shared provider hooks 33, YouTube 12; unrelated native mounts/lifecycle remain covered |
| Recovery helper fixture | Agent-observed 44 checks each under Windows PowerShell 5 and PowerShell 7 |
| Legacy launcher fixture | Agent-observed 25 checks each under PowerShell 5/7; isolated actual parent → TS → DPAPI/import/source retirement/finalize/cold restart |
| Existing Google launcher fixture | Agent-observed 74 checks each under PowerShell 5/7 |
| `server/scripts/test-legacy-social-load-env.ts` | 35 actual isolated loader cases; forged durable environment files cannot grant launcher readiness |
| Static privacy and native Meta proxy | Actual generic relay404/200 and old API proxy200/503/transport502 preserve privacy; native Meta proxy8 |

The three owned history/client-HTTP TypeScript fixtures pass a direct strict
NodeNext/ES2022 check. Existing Social Accounts parent flow, connect/analytics UI,
Studio and media generation/asset/bridge checks passed in the development slice.
Old metric/provider OAuth, Social Inbox, YouTube revocation, approved publishing,
Operations Inbox and Audience HTTP assertions were adapted to actual custody and
current authority. Audience HTTP retains measured zero/null, no extra insight
provider reads, secret redaction, cross-workspace denial and retained history on
disconnect; members cannot sync and a stale owner cannot reuse old authority.

Three new critical groups register credential/HTTP/history checks, browser handoff
and both Windows launcher/recovery shells. The complete gate now has 103 groups.

Final browser captures are under
`tmp/generic-social-oauth/2026-11-30T08-44-58-797Z/`; 320/1440 visual inspection
found readable controls and no horizontal overflow. They show synthetic fixture
identities, not installed real accounts.

## Release verification and deployment record

- All 103 critical groups passed: 68 in the preserved release prefix,
  `npm run test:social-accounts` as the corrected complete group (exit0), and
  the remaining 34 in sequence (exit0). Application/launcher source was unchanged
  after the prefix began; a machine-checked 655-file fingerprint records that
  boundary. Preserved local evidence: `tmp/m16-combined-validation.json`,
  `tmp/m16-release-complete.log`, `tmp/m16-social-accounts-final.log` and
  `tmp/m16-tail-precheck.log`.
- Earlier failed invocations remain preserved: the publishing readiness boundary
  was fixed and tested; Windows Chrome port-file EBUSY now gets a bounded retry;
  obsolete inline-route/browser-storage assertions now check actual modular
  ownership and forbid callback storage. No product source changed after the
  final preserved prefix began.
- Build: phantom-live-20261130-268. Exact release commit and canonical
  Sync/SourceDoctor/startup/probe results belong in the sanitized process vault
  receipt after actual rollout, including any hostname availability failures.
- Real provider acceptance, credentials and grant inventory are not established
  by synthetic fixtures or anonymous deployment probes.
