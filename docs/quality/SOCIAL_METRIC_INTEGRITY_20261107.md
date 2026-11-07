# Business measurement integrity — November 7, 2026

The owner requested actual website clicks and social likes for the three business workspaces, with real collected cash as the sales goal. This batch corrects reporting that could imply results without supporting evidence.

Social snapshots preserve unavailable values separately from measured zero. Views, unique reach, impressions, likes and interactions retain separate definitions and reporting periods. Recent-content lifetime totals are not daily activity. Only comparable metrics aggregate; visible source coverage and periods qualify those sums. Older native snapshots with ambiguous fields require a fresh sync. Existing saved reports remain qualified as unverified rather than becoming provider evidence.

The existing Instagram account endpoint now uses documented total-value metrics, including likes and views; its range totals do not become fabricated daily points. Facebook uses current content-view/post-engagement metrics, with daily boundaries handled as boundaries. No new scopes, providers or account grants are added. Provider app setup and real account authorization remain separate prerequisites; mocked provider tests do not prove a live account connection.

Product analytics no longer supplies preset traffic. Saved product counters preserve explicit zero, unknown values remain unavailable, all saved products participate, and click rates use only records reporting both counters. Product prices/freeform revenue labels are not customer-payment evidence. Accounting labels recorded inflow/outflow/net and marked-won proposal value explicitly. Signed net stays in a signed KPI rather than a positive bar comparison. Funnels preserve zero observations and avoid invented zero-denominator rates.

## Source evidence

- [Meta Login for Business](https://developers.facebook.com/docs/facebook-login/facebook-login-for-business/): configurations are recommended, but `config_id` remains optional for the existing manual user-token flow. No speculative OAuth migration is included.
- [Instagram changelog](https://developers.facebook.com/docs/instagram-platform/changelog/) and [account insights reference](https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights): retired impression metrics are replaced by accurately labeled views; total-value results represent the requested range.
- [Facebook Insights reference](https://developers.facebook.com/docs/graph-api/reference/insights/) and [deprecated metrics](https://developers.facebook.com/docs/platforminsights/page/deprecated-metrics): content views differ from retired impressions and unique reach.
- [Graph versions](https://developers.facebook.com/docs/graph-api/changelog/versions/): v21 remains available until January 21, 2027. No version change is inferred from newer examples.

## Verification and rollout

Focused mocked provider/parser/UI, OAuth lifecycle, finance ledger, revenue-reporting edge cases, typecheck and syntax checks pass. The final full release run passed 75/75, including the additional cache-liveness regression, on build `phantom-live-20261107-253`. Change-memory passes 609 checks. Final isolated Chrome fixtures passed 18/18 cases at 320, 390 and 1440 pixels: measured zero, partial scopes, saved reports, native caches with unavailable/loading status and mixed product counters. No overflow or JavaScript exceptions; 54 screenshots and the final report are under `tmp/analytics-integrity-browser/2026-11-07T15-13-50-431Z`. All external/API requests were intercepted locally. No fake production events/inquiries, outreach, payments or social grants are verification fixtures.

The additional legacy `test:analytics-hub` script fails on its existing main-shell home-brief assertion before reaching changed analytics logic. That assertion conflicts with the current owner-console architecture and is unchanged here; it was not weakened to pass. The required release gate includes the current owner-console/business navigation checks and the new reporting regressions.

Before claiming live: final release result, clean-main preflight, canonical sync and source doctor must be recorded below.

The canonical clean-main preflight passed at 09:13 America/Chicago on November 7. Local UI/API and public app health returned 200; the legacy admin hostname still fails DNS. Final deployed commit/build and post-sync doctor results are recorded in the owner's sanitized Revenue execution process note and the `Business-Revenue-Progress-2026-11-06.md` output. Release logs are `st/work/release-social-metrics-final-20261107.log`; isolated browser evidence is under this checkout's ignored `tmp/analytics-integrity-browser` directory.

Rollback: revert this coherent release and sync clean canonical main. Saved business/finance records remain intact. Native snapshot qualification affects display, not deletion of stored account data.

Meta app existence is separately verified in the owner browser; it is unpublished. Redirect/security configuration is a manual handoff under the Windows computer-use skill. Never store app secrets or tokens in these process notes. Cash collection and live social metrics remain unproven until independent provider evidence exists.
