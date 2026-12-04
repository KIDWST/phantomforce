# ChicagoShots Metricool analytics link

Metricool supplies social analytics to PhantomForce. Content drafting, publishing,
competitor changes and website redesign are outside this change. The current
Metricool budget is $0.

## Charts first - build280

The owner rejected the settings-heavy presentation. The primary view is now a
compact social dashboard with per-network metric values, real daily charts,
metric selection and an exact-day inspector. Raw tables and connection controls
are collapsed secondary details. Parent Analytics source creation/import counts,
disabled generic range controls and Operations no longer occupy this view; those
features remain in their own analytics domains.

Chart projection accepts only verified date columns and finite numeric measures.
It orders exact dates over the report's fourteen-day calendar, keeps missing
dates/nulls as gaps, and draws isolated observations as dots. A null on the latest
reported date is unavailable rather than an older substituted value. It never
sums follower snapshots, combines unlike network measures, or invents growth
percentages. Unknown time schemas retain the raw table without a fabricated chart.

On first open, a writable selected brand hydrates missing account inventory or
reports once using the existing bounded sequential reader. Saved charts remain
visible while loading and on isolated provider failures. There is no interval,
automatic reauthorization or background polling. Subsequent reads use Refresh.
Existing backend, grants, encrypted format and native authority are unchanged.

## All connected accounts - build279

The owner confirmed the native connection and found the original single-report
interface difficult. A Metricool brand can contain several network profiles;
one ChicagoShots brand is not a one-network limit. All accounts now shows each
provider-confirmed connected network alongside its own saved report, dates,
freshness and missing-data coverage. Network buttons open full tables. Connection
and brand management remain available as secondary settings.

Refresh all connected is one explicit gesture: refresh current account inventory,
then read each confirmed network sequentially using the latest native revision.
An isolated provider failure preserves other reports and requires a fresh native
authority/version read before another network is requested. Conflicts and rate
limits stop the batch; access loss clears the private view. Opening Analytics
never starts provider polling. Unknown inventory stays unknown until checked.

Existing encrypted grants and legacy single reports read without replacement,
key changes or repeat OAuth. Explicit mutations may add optional network metadata
and archived sibling reports, with the last-report alias kept for older clients.
The total encrypted capacity stays bounded; each displayed report is capped at
128KiB with explicit partial coverage so the aggregate reply fits the browser's
private response budget. No totals across unlike network metrics are inferred.

The old M28 backend has a strict document reader and cannot safely read expanded
multi-report data. Do not deploy that old writer over current data or restore
old private files. Prepared UI backout retains the current backend/custody and
replaces only the overview UI with its previous presentation; returning to the
overview preserves every saved report and current grant.

Final route responses bind their original version and serialized output through
a post-hook authority fence. After the private gate closes, current native
identity, role and uncached owner/subscription entitlement are reloaded, then a
synchronous original-file/root check runs before release. Late disconnects,
session changes and changed revisions cannot release captured reports or consent
URLs. The platform-owner exception remains intact. Focused checks cover the
actual response hold/release behavior as well as per-network persistence.

## Native connection

ChicagoShots has a **Metricool analytics** source in Analytics. It uses the
official MCP OAuth service, available on Free, as a private owner-operated client.
PhantomForce needs its own consent; ChatGPT installation is not a server grant.
The owner selects an actual returned brand and requests a report. No paid REST
client, automatic polling, arbitrary endpoint or credential upload exists.

Every access requires the current native DB session and ChicagoShots owner or
administrator membership. Existing PhantomForce write entitlements apply;
view-only owners can read saved reports. Mutations require canonical application
Origin and JSON. Provider credentials never substitute for destination access.

Public-client PKCE requests only `mcp:read`. The client admits only reviewed brand,
metric-catalog and analytics tool aliases; advisory hints cannot admit unknown
tools. Credentialed requests recheck current authority and an exact issued lease.
Pending consent is session-bound and durably consumed before token exchange.

Owner-specific credentials and the last report are encrypted outside served
trees using a separate purpose under the existing protected master. Runtime never
bootstraps or replaces keys. Version and disconnect-epoch fences prevent late
refreshes from restoring old access. Inventory retry reuses saved consent.

## Report fidelity

Observed field IDs, labels and aggregation descriptors bind returned cells to
their requested order. Deprecated fields are excluded. Numeric strings are read
only under that binding. Nulls and missing dates stay unavailable. Snapshots,
averages and unique reach are never summed; booking revenue is never inferred.

The request covers fourteen complete days in the verified brand calendar,
including DST offsets. Unknown bucket timezone stays unknown. Tables retain
provider labels, retrieval time and partial coverage. Invalid responses preserve
the prior report. Reselecting the same brand is a no-op; changing brand or
disconnecting clears the saved report.

The fixed callback belongs to the canonical application host. Other hosts offer
the canonical connection link and retain permitted read-only views.

## Verification and activation

Fixtures cover transport, OAuth, PKCE, encrypted custody, cross-process CAS,
revocation, native HTTP composition, actual browser DTO parsing, calendar windows,
provider row formats, callback handoff and responsive UI. Headless checks use
isolated profiles and synthetic data with external requests blocked.

The connected Metricool app returned ChicagoShots, connected network identifiers,
current catalogs and dated Instagram/Facebook rows. This proves app access and
format, not native PhantomForce consent. Actual native activation remains an
owner step after deployment; fixture passes never mean an account is connected.

The application build is `phantom-live-20261203-278`. Dependencies, database
schema, existing shared Analytics format and deployment tooling do not change.
The independent encrypted Metricool file is ignored by the prior application;
compatible source backout must preserve all current private files and keys.
The older ops-only checkpoint controller is not admission for this application
feature. A fresh ordinary forward-revert source package is prepared separately.

The first full release run stopped at build because development dependencies
resolved into a sibling checkout. The guard correctly refused that source
mix. An isolated `npm ci` with the unchanged lockfile replaced the temporary
dependency link. The repeated first25 groups passed, then build exposed the
missing local generated Prisma client. Generating it from the unchanged schema
made build pass. Verification resumed from build through the remaining98 groups;
the first25 were not represented as an uninterrupted123-group run. The original
dependency link was preserved outside the staged source. Exact final results,
commit and live source evidence are recorded in the owner's process vault.

[Official MCP and API plan requirements](https://help.metricool.com/mcp-vs-api-access-what-is-the-difference-5y3ib).

## 2026-12-04: dated latest available observation

Account chart headlines now show the selected metric's latest actual numeric
observation, explicitly labeled **Latest available** with its own date. A
reported zero is available. If a later returned row has a null for that metric,
the later date remains explicitly unavailable; the chart gap and day inspector
are unchanged. All-null/no-observation metrics still show Unavailable.

The pure projection retains `latest` and its explicit `latestReturned` alias
for the most recent returned row, including null. `latestAvailable` is separate
and cannot carry a value into another date, metric or workspace. This changes
neither persisted reports nor provider requests or account authority.

The account window remains fourteen complete calendar days. This checkpoint
does not introduce a thirty-day request or widen existing report validators.
