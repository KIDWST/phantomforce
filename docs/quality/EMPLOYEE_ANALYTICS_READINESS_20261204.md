# Employee invitations and available analytics evidence

Build: `phantom-live-20261204-284`. Base: `d0227a3dc8f606576eb1798518daa5d4b8ac0eec` (build283).

## Actual data reconciliation

The owner's Facebook screenshot identifies November 4–December 3 and Page overview follower balance. A matching read-only Metricool query returned one acquired follower on November 15. Instagram returned 414 followers and 40 views on December 2. Both complete metadata-derived evolution requests and the actual native day parser worked. This rules out a whole-connection failure and suppression by the complete evolution field list.

Individual video/reel/post queries still returned empty rows upstream. The cause is not established. Publication/activity windows, history availability and provider synchronization remain distinct from authorization. No public watch-page count or invented metric is inserted into a private report. Metricool Free currently documents30-day history; YouTube content refresh on Free can take weeks. These limits are possible coverage factors, not a proven diagnosis for this account.

Native account refresh retains its existing14 complete days. The screenshot's November15 observation is outside that November20–December3 request. Saved complete reports require explicit refresh; ChatGPT connector queries do not update PhantomForce's separate native cache.

## Analytics changes

- A separate `latestAvailable` projection finds the selected metric's most recent numeric observation, including real zero. The headline includes that observation's date. `latest`/`latestReturned`, raw nulls, inspector and chart gaps retain their original meaning. A newer returned date with no selected value is identified separately.
- YouTube may subtract invalid views. The verified `YTVV06` field now accepts bounded signed integer corrections instead of rejecting the whole content report. Other metrics remain nonnegative, fractional counts remain invalid, and missing values remain unavailable.

## Employee changes

- Creating an invitation displays its once-returned acceptance link for explicit copying and private sharing. No email is sent by this action. The receipt stays only in the current scoped view and is cleared on denial, business/session changes, dismissal or expiration.
- New links put the token in the URL fragment. The account gate captures and scrubs it before authentication requests, retains it only in memory across configuration retries, and supports legacy query links. Boot presents the explicit account action even for a restored session; opening or failing an invitation does not automatically log that session out.
- Invite acceptance validates and consumes the token, creates missing records and records the audit in one Serializable transaction with bounded conflict retry. Existing membership roles, passwords, names and active organizations are preserved. A failed transaction does not consume the token or leave a partial admission.
- Create/revoke/role/remove operations recheck the exact current database session and current organization authority inside the transaction. Owner count and owner changes are atomic. Removing a member also revokes that person's pending invitations in the same organization, preventing an older admission link from undoing removal.

## Verification and release boundary

Latest-available projection88, client266 and owned actual browser289 passed, including390/1440 screenshots. The video backend139 checks passed, including signed corrections through the actual frontend parser. The employee implementation passed typecheck, gate25, organization195 and browser29, retained auth boundaries and account response64. The actual full-shell account-access browser15 also passed, including a restored session opening the generated invitation link, early token scrubbing, no automatic acceptance/logout, failure retaining identity and explicit submission.

A new uniquely named PostgreSQL16 container held only synthetic test data on tmpfs and a random loopback port. The unchanged public Prisma schema was applied from a new temporary directory with an explicit synthetic database URL; no application `.env` or user database was used. The actual production functions and actual SQL queries passed76 checks covering concurrent acceptance/revocation, both last-owner races, stale authority, existing-role preservation, rollback and old-invite removal bypass. Container ownership and cleanup are recorded outside tracked source. This is integration evidence, not a real employee invitation or email.

No schema, credential/store format, encryption key, native grant, OAuth/MCP transport, dependency or operations change is required. All protected source except the two reviewed access/video parser files remains identical. New fragment invitation links require the new reader; a source backout to build283 retains the same data schema but does not automatically open those fragment links. Return to the verified reader before using outstanding new links. No rollback/private restore is performed by preparing the source checkpoint.

Before deployment, require merged focused checks, canonical evolution preflight, change-memory, independently verified source checkpoint, normal fast-forward Sync and read-only served-source/authority verification. The broader whole-product objective remains unfinished.

Sources: [Metricool YouTube metrics](https://help.metricool.com/youtube-metrics-k8haa), [MCP limits](https://help.metricool.com/mcp-limits-and-plan-requirements-h72jg).
