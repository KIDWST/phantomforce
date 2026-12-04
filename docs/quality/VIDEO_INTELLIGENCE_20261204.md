# Video intelligence, deliverables and retained editors

Build: `phantom-live-20261204-282`. Base: `8eb0acd09ca07fda3114842ab6d097bc01643b35`.

The owner requested individual published-video analytics across connected sites, a usable media library and bulk Metricool handoff. The owner explicitly corrected an earlier request: keep both photo and video editors and improve their usability.

## Result

- ChicagoShots Metricool opens Videos, with the original account charts retained in Account overview.
- Search, network filters, 14/30/90/365-day requests, sorting, bounded local pagination and selected-video details retain real provider metrics and unavailable values. Source definitions and coverage remain visible; technical field metadata is in a disclosure.
- A separate scoped POST `/api/business-workspaces/metricool/videos` uses the existing owner/session/membership/entitlement and provider-lease gates, plus the final response fence. Content reports are request-local and do not change encrypted custody or evolution-report schemas.
- YouTube all-video, Instagram Reels and Facebook Reels/video-post profiles remain separate from the account/day parser. Duplicate publication dates are valid; exact uploads retain their identities. Unknown time units remain raw. Instagram publication filtering and accumulated performance through yesterday are explicitly distinguished.
- The previously unreachable actual-media library is restored as Deliverables beside Ideas, Drafts, Publish and Planner.
- Selected deliverables can be prepared as a ZIP of verified originals with correct extensions, SHA-256 manifest, individual progress/errors and an explicit partial-package choice. Limits: 50 files, 64 MB per file, 200 MB per package. Private saved files use their scoped source endpoint; local files remain local. No public sharing, upload, scheduling or publishing is implied.
- Photo editing keeps every tool, makes Save as copy primary, labels Update original clearly, provides a short workflow hint and accessible undo/redo, and blocks blank-image export.
- Video editing adds a file chooser/drop target, useful aspect names, full-source framing for new imports, keyboard seeking, scoped shortcuts and media readiness. Failed/loading clips block export. WebM remains the actual export format; temporary PC video references are labeled honestly.
- Recording waits for decoded frames at the source in-points, draws the first frame before starting the recorder clock, and keeps editing controls keyboard-inert through preparation/recording. Cancellation stays available. A real 1.5-second synthetic red-to-blue MP4 with audio was edited and downloaded as WebM; ffprobe verified video/audio/duration, and decoded output frames verified the correct first red frame and subsequent blue playback.
- Crossing the compact navigation breakpoint now closes and resets the drawer. Desktop navigation no longer retains a compact drawer's `aria-hidden`/modal state, and the workspace is not left inert after resizing.

## Observed provider limitation

Read-only calls to the connected ChicagoShots Metricool brand returned empty content rows across multiple periods/profiles. The public Hawks 2025 Mix watch page independently matched the linked YouTube channel and showed a nonzero view count. Empty Metricool rows therefore do not establish an empty account. No example values or public watch-page observations are inserted into private provider reports. A genuinely populated live Metricool content response is still needed to validate its nonempty wire layout; synthetic endpoint/parser/browser fixtures are labeled as such.

The available Metricool connector has no file-upload tool. The supported milestone is an actual-file transfer package and an explicit manual Metricool upload. A downloaded ZIP is not a completed provider upload. Official CSV import requires public direct media links; private media is not made public implicitly. No paid plan or third-party scheduler was purchased or installed.

## Checks and release

Run the focused `test:video-intelligence`, `test:deliverables-handoff`, `test:editor-usability`, existing `test:metricool-analytics`, server typecheck/build, `test:change-memory`, source/privacy checks and `git diff --check`. Browser checks use owned hidden profiles, synthetic loopback services and source assets. They do not operate the owner's active browser or read private credential stores.

Observed focused results before integration: video backend134, video parser/client49, video browser135, deliverables file46, deliverables/photo browser64, existing Metricool client264/chart78/Overview browser273, and real video export18 checks passed. Existing Metricool encrypted custody/HTTP/final-response suites, enterprise shell/worklist/workforce suites, static privacy and server typecheck also passed. These are fixture and source checks, not actual social publishing or populated live Metricool analytics.

The responsive harness first exposed stale legacy-dashboard/closed-details assumptions, then a genuine compact-to-desktop accessibility defect. The test now audits the actual queue-unavailable state and native element visibility. After the narrow product fix, the sequential dashboard matrix passed 320, 375, 768, 1024, 1440 and 1920 pixels, including explicit sidebar/background accessibility checks and `nativeRecoveryResult=never`. This is six dashboard cases, not a claimed pass of the entire 120-case suite.

Follow canonical fast-forward release, evolution preflight and live-source doctor. Live receipts belong outside the tracked source under the operator checkpoint/process records. Do not treat fixture screenshots as live connected-account evidence.

## Continued product direction

After analytics, prioritize usable organization, follow-ups, CRM, AI work under oversight and employee onboarding across the workspace, using real scoped records. Retain the editors. n8n is currently a manual/dry-run readiness integration, and its local health check did not produce a verified response during this audit. No Orca business-runtime integration was found. Existing repositories are not proof of active runtime use. The older unfinished goal must not be falsely marked complete to replace its objective.

Official bulk-import reference: https://help.metricool.com/how-to-schedule-posts-in-batch-with-a-csv-file-in-metricool-3zwxj

Instagram metric basis: https://help.metricool.com/instagram-metrics-ght51
