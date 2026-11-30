# Workspace website signals — M17 source and runbook

Status: **validated release source**, app build `phantom-live-20261130-269`.
One full `npm run test:release-critical` runner passed **105/105** groups with
terminal exit0 on unchanged base product source, commit `2699c68`. The later
proxy privacy correction below has separate focused verification; the full
runner was not repeated after that gateway-only runtime change. The prior production baseline was
`51ba11a`, build268. Exact release commit, canonical Sync, SourceDoctor and
live-probe results are recorded separately in the shared process vault after
rollout. This source validation does not establish a real website installation,
production traffic or connected provider account. The continuing multi-workspace
objective remains in progress.

## Product surface

A Website setup panel now sits in the existing **Channels** workspace beside
hosted intake. ChicagoShots, Hot Flash Docs and Gridiron Queens each use their
own saved installations and analytics. This panel is independent of SiteStudio's
website editor, publishing approvals and domain verification. It neither edits
nor publishes a website and does not inject scripts automatically.

The manager can add a label and exact HTTPS origin, edit the label, enable/pause
collection, opt into a hosted contact button, reset installation code or remove
a website. Origins are immutable after creation; replacing an origin creates a
new installation. HTTPS nondefault ports are part of the exact origin. HTTP
loopback and alternate public application origins are explicit fixture options,
never selected from public request data.

New installations are **Paused**. Enabling collection changes the state to
**Waiting for signals** until an actual accepted receipt exists. **Signals
received** displays the last receipt for the current install code. It is not a
claim of verified domain ownership, complete traffic coverage or a continuously
active browser. Resetting the code clears the current-code receipt state while
retaining the separate historical last-receipt date.

Managers copy server-issued code from read-only text areas; the settings page
never executes that code. Members receive an authorized read-only view without
public installation locators, immutable installation IDs, hosted form IDs/URLs
or install snippets. Current owner/admin role and the server's write entitlement
remain necessary for mutations. The client captures workspace, token, login and
identity, aborts/clears on scope change, preserves drafts on interruption and
requires explicit latest-version review after a CAS conflict. Failed workspace
switches remount only the cleared child panels from fresh data. Website actions
preserve the existing intake editor DOM; Channels loads no unrelated records.

Source: `app/js/website-source-client.js`, `website-source-settings.js`,
`business-hub.js`, shared `app/business-workspaces.css`, and route-lazy
`app/website-sources.css` (registered for Channels in `app/js/main.js`).

## What the measurements mean

The only signal types are `page_view` and `contact_open`. These are **accepted
browser-reported signals**, not unique visitors, authenticated people, verified
inquiries, bookings, revenue or conversions. A person or non-browser client may
imitate a public signal; matching an Origin header does not prove site ownership.

The public loader sends no cookie/storage identifier, page path, full URL/query,
referrer, form contents, names, email, user-agent or session identifier in its
signal payload. It uses a fresh random event ID, held in memory for a single
request/retry. Repeated loading of the same public installation code in one
window is suppressed. A network retry reuses that event ID; an HTTP refusal is
not retried. These behaviors limit duplicate receipt noise, not identify people.
The route also applies bounded peer/source rate budgets.

Data is grouped by **server receipt date in UTC**, over the latest 30 UTC dates,
with today partial. Missing dates remain unavailable gaps. A counter of zero on
an existing observed date means no accepted signal of that type in that bucket;
it does not establish that every browser or visit was measured.

Two linked sources per installation appear in the existing Analytics picker:
Page-view signals and Contact-open signals. Saved chart definitions retain the
immutable installation reference and fixed `daily_total` semantics. The adapter
reads current canonical aggregates per request; it makes no provider request or
arbitrary server URL fetch. No website bodies or private contact contents are
copied into the generic analytics source document.

Source: `app/js/website-source-public.js`,
`server/src/business-workspaces/website-source-projections.ts` and
`website-source-store.ts`.

## Identifiers, capacity and retention

| Identifier or bound | Meaning |
| --- | --- |
| Row `id` | Random UUID used with exact version/CAS for private settings actions. |
| `installationId` | Immutable 43-character analytics incarnation. Code reset preserves it; removal/recreation never reuses it. |
| `publicId` | Rotatable 43-character public script/collector locator. It grants no private read, settings or workspace authority. |
| Hosted `formId` | Existing separately managed intake form. Website setup does not create another submission store. |
| Active installations | At most 20 nonremoved installations per workspace. |
| Lifetime installations | At most 100 per workspace, including removed tombstones; capacity is reported explicitly. |
| Aggregation window | Latest 30 UTC dates, sparse and partial. |
| Duplicate receipts | At most 20,000 retained receipt keys, with a 24-hour deduplication window. |
| Storage | Bounded 8 MiB private website document; configuration/aggregates are JSON, with no encryption claim. |

Removal stops collection, hides the installation from current views and makes its
old linked charts unavailable. Removed rows remain as tombstones; ordinary
retention applies to their aggregate history. Creating another website, including
the same origin, receives a new row/installation/public identity and cannot
silently retarget an old chart. Rotation invalidates the old public code while
preserving this installation's charts and retained history. Replace the code on
the actual website after a reset.

GET aggregate projections filter the current date window without writing.
Mutations prune expired day buckets and duplicate receipts. The store also has
bounded `expireWebsiteSourceData` / `maintainWebsiteSourceData` local maintenance
APIs. Actual maintenance fixtures verify physical expiry of old receipt hashes
and day buckets, including removed-installation tombstones. The production server
runs one non-overlapping pass each minute, at most100 files and a three-second
budget before starting another file. An opaque continuation cursor advances the
next pass. Unreadable/foreign data is preserved and reported for review; a true
orphan pending file cannot be silently marked ready. Configuration and tombstones
are not advertised as expiring under the signal window.

The canonical default is `server/.local/website-sources`, configurable through
`PHANTOMFORCE_WEBSITE_SOURCES_DIR` as a private data root. The store uses the exact
tenant definition gate, bounded strict documents, pinned regular single-link
files, owned pending writes/fsync and exact head CAS. Unknown/corrupt or foreign
artifacts are preserved and surface as unavailable; they are not an empty saved
registry or permission to steal a lock. No provider credential or external
configuration input is needed to prepare this feature.

Source: `website-source-schema.ts`, `website-source-storage.ts`,
`website-source-store.ts` under `server/src/business-workspaces/`.

## Public origin, contact form and global paywall boundary

Production snippets use the canonical application origin:
`https://app.phantomforce.online`. The script URL is
`/api/public/workspace-websites/:workspace/:publicId/install.js`; its collector is
sibling `/events`. Private CRUD is under `/api/business-workspaces/websites`.
New sources start paused; the public loader and collector require the exact
current enabled installation and configured origin, including scheme/host/port.

The script tag uses `crossorigin="anonymous"`, `referrerpolicy="no-referrer"`
and `defer`. The loader uses CORS with `credentials:'omit'`, no-store,
no-referrer and denied redirects. Exact-origin public responses do not allow
credentials. Route-specific CORS owns these paths even when the application has
a credential-enabled global CORS plugin. There is no wildcard/private-bearer
installation flow. Static/API gateway proxy paths are exact allowlisted paths.

A contact-open signal is separate from a **saved message receipt**. The optional
contact snippet opens this workspace's existing hosted form. It appears only
when requested contact configuration and the actual enabled form are available.
A paused or missing form cannot be presented as a usable contact button.
Submitting that form still uses `/api/public/workspace-intake/.../submissions`
from its canonical application page. Installing a website script does not add
third-party form POST origins, iframe embedding or quote publication permission.
Questions, reviews and concerns remain private canonical intake records, with
existing Inbox triage/categories and separately measured submission counts.

The global paywall adjustment is narrow: `requiresWrite()` returns false only
for **POST** to exact public website `/events` and hosted intake `/submissions`
paths with valid workspace/43-character locator syntax. This allows anonymous
visitor requests to reach those routes' actual installation/form, Origin,
rate, input and receipt checks. It does not exempt private website CRUD,
source configuration, arbitrary public paths, message sending or publishing.
Root's real HTTP fixture crosses the global paywall/CORS layer and proves an
actual hosted submission returns 201, a nonexistent form 404 and a direct
foreign-website hosted POST 403.

Source: `server/src/business-workspaces/website-source-routes.ts`,
`workspace-intake-routes.ts`, `server/src/access/paywall-guard.ts`,
`server/src/index.ts`, `ops/admin-live/admin-static-server.mjs`.

## Final-response and concurrent read semantics

Fresh database login, user/session and exact workspace membership are checked for
private reads and mutations. Platform flags and public locators do not grant
workspace access. Private manager-shaped DTOs are rejected if final authority
changes before send. The final response fence is based on actual issued store
views; a cloned/serialized object cannot supply that internal capability.

Document revision and configuration revision are separate. A concurrent typed
signal append may preserve an already prepared **as-of** aggregate view. It must
not force unrelated sources to disappear or relabel that old snapshot as later
traffic. Pause, rotation, removal, label/config changes and actual authority loss
invalidate prepared views. Linked hosted-form state changes also invalidate
contact-bearing management/public views. Final synchronous
source/config checks follow the final asynchronous authority step. Invalid
website links become unavailable rather than falling back to another source or
invented zero; other Analytics adapters keep their own results.

## Installing on a real website

1. Open the correct brand's **Channels → Connect your website**. Add a label and
   full HTTPS origin without a path/query. Confirm the saved origin and **Paused**
   status. This saves setup; it does not verify a website or publish an edit.
2. If a contact button is wanted, create/review/enable the existing hosted form
   below, then select **Show the contact button** in website settings. A missing
   form error preserves the website draft; it is distinct from a stale CAS error.
3. Copy the server-issued install code. Add it through the actual website's
   existing editor/deployment process. SiteStudio and externally hosted sites
   keep their normal review/publish steps; this panel does not inject or deploy.
4. Enable **Accept website signals**, reload the installed website and refresh
   Channels. Until a real receipt exists, retain **Waiting for signals**. If the
   site's script/network policy blocks installation, fix that installation rather
   than marking it received manually.
5. Optionally install the provided contact-button snippet. Opening the form may
   produce a contact-open signal; verify a separate successful form submission in
   Inbox before claiming a saved inquiry. Add the available website metrics in
   Analytics when useful.
6. Pause to stop collection. Before resetting code or removing the website,
   review the exact scoped confirmation. Reset requires replacing the old code;
   remove makes the old analytics reference unavailable and preserves its
   tombstone identity. Use a new installation for another origin.

The fixture work did not modify a real website. An actual installation requires
the correct site's editor and this workspace's issued code.

## Isolated fixture evidence

All website labels, origins, actors, event IDs and form submissions in these
fixtures are synthetic, under isolated temporary stores/fresh owned browsers.

| Command / fixture | Observed result |
| --- | --- |
| `node scripts/test-website-source-client.mjs` | 51 checks: exact scope/envelopes, safe member DTO, canonical URLs, bounded bodies, copyable escaped contact code, CAS and cancellation on scope changes. |
| `node scripts/test-website-source-browser.mjs` | 71 checks: actual Hub + website + intake controllers, three brands, widths 320/390/1440, draft preservation/review, pause/receipt/rotation/removal, member view and stale-response cleanup. |
| `node --import tsx server/scripts/test-website-source-client-http.ts` | 38 checks: actual JS client → Fastify routes → canonical website/intake stores, accepted event receipt/dedup, manager/member/entitlement, immutable analytics incarnation and no retarget after removal. |
| `node --import tsx server/scripts/test-website-source-authority.ts` | Root-observed 31 current database login/workspace/role/lease checks. |
| `node --import tsx server/scripts/test-website-source-http.ts` | Root-observed 52 actual global CORS/paywall/route/store/intake checks, including late onSend demotion/pause and anonymous submission validation. |
| `node --import tsx server/scripts/test-website-source-projections.ts` | 85 actual linked Analytics/source isolation/as-of/final-fence checks; trusted fixture loopback option defaults off. |
| `node --import tsx server/scripts/test-website-source-store.ts` | 59 actual private-store/gate/DB-authority/origin/lineage/contact/report checks, including separate gate/data roots. |
| `node --import tsx server/scripts/test-website-source-boundaries.ts` | 42 actual fsync/authority/foreign-file/intake-pause/expiry/final-view checks, including UTC rollback preservation. |
| `node --import tsx server/scripts/test-website-source-maintenance.ts` | 44 physical retention/discovery/cursor/capacity/tombstone/preservation checks. |
| `node scripts/test-website-source-public-browser.mjs` | 45 actual Chrome/cross-origin/global-CORS/paywall/loader/receipt/hosted-popup/submission/Inbox/Analytics checks, with external network blocked. |
| Existing Hub/intake/dashboard checks | Business experience 293, intake client 37, actual intake Hub 14 and custom-records dashboard 22 passed. |

The client HTTP fixture passes direct strict NodeNext/ES2022 TypeScript checking.
Latest owned Channels captures are under
`tmp/website-source-settings/2026-11-30T19-26-10-012Z/`; 320/1440 visual inspection
found readable controls and no horizontal overflow. Actual external-origin public
loader/CORS/contact/intake/Analytics browser composition passed separately from
the Channels response fixtures. Public browser captures and its sanitized summary
are under `tmp/website-source-public-browser/2026-11-30T19-12-35-970Z/`.

## Release-owner completion

- Backend storage/adverse/physical maintenance: **145 checks passed**.
- Actual external-origin public-browser composition: **45 checks passed**.
- Base release gate at `2699c68`: **105/105 groups, one uninterrupted runner, exit0**, `tmp/m17-release-final.log`. Its 667-file source fingerprint remained unchanged throughout that validation: `64e97c559d5fda3c4fd392db0c147067522d190cd414e0209ea96461c6d66f9f`. The final gateway follow-up is separately covered below.
- Release build: **phantom-live-20261130-269**. Exact landed commit is in the rollout receipt.
- Canonical Sync, startup/proxy verification, SourceDoctor and public/private live results: recorded in the shared process vault after rollout; they are not inferred from fixtures.
- Real website code installation, received production signals and connected account inventory: **not established by isolated fixtures**.

The first full runner stopped at the existing startup CSS budget. Moving unchanged
website-only styles to the existing Channels lazy loader brought initial CSS to
1,118,308 bytes under the unchanged 1,120,000-byte limit. Focused layout and
actual lazy-style checks passed before the final uninterrupted full run. Earlier
failed logs are retained; no test budget was increased.

## Gateway privacy follow-up

Actual local and public probes found the static proxy was replacing the public
website API's `no-referrer` header with its default policy. The response statuses,
Origin/CORS refusals and private access checks passed. The proxy now presets
`no-referrer` for the exact existing website install/event paths before body reads
or upstream work, preserving it on successful responses and errors without
changing route admission.

The actual HTTP static-privacy fixture reproduced the original failure, then
passed after the fix: 16 combinations of install/event suffix, GET/OPTIONS and
upstream403/404/503 or transport502, plus five denied neighboring paths. Existing
private-path, relay, missing-file and traversal checks remain covered. This is
focused follow-up evidence, not a claim of another final-source full105 runner.
