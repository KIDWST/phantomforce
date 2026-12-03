# ChicagoShots Metricool analytics link

Metricool supplies social analytics to PhantomForce. Content drafting, publishing,
competitor changes and website redesign are outside this change. The current
Metricool budget is $0.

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
