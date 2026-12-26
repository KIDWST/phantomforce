# AGENTS.md — coordination for anything editing this repo

> **MARK — Claude was here (2026-07-05).** Codex/other agents: read this before you
> touch files. Multiple agents work this repo in parallel; this note keeps us from
> clobbering each other. Update the "Recent, merged & live" list when you land work.

## Seven-day evolution mission (2026-07-19 through 2026-07-25)
- Read `docs/quality/EVOLUTION_MISSION.md` and
  `docs/quality/EVOLUTION_STATE.json` before UI or experience work.
- Continue from `docs/quality/NEXT_CYCLE.md`; use the existing scorecard, site
  inventory, decisions, audit log, and change-memory guard as source records.
- Record each scheduled checkpoint in `docs/quality/EVOLUTION_CYCLES.md`.
- Run `ops/evolution/Invoke-SevenDayEvolutionPreflight.ps1` before integrating,
  pushing, deploying, or claiming a cycle complete.
- This is a finite task, not an active Codex goal. The task schedule is limited
  to 21 cycles and must not be converted into hidden or indefinite persistence.

## Source of truth
- The canonical repo is **`github.com/KIDWST/phantomforce`**, branch **`main`**.
- The canonical Windows editing checkout is
  `G:\Codex\Documents\Codex\worktrees\phantomforce-current` (migrated at the owner's request).
  The machine serving **`admin.phantomforce.online`**, **`app.phantomforce.online`**,
  and **`127.0.0.1:5177`** uses the clean deployment checkout at
  `G:\Codex\Documents\Codex\deployments\phantomforce-live`. The scheduled
  sync fast-forwards that checkout to `origin/main`; do not serve an arbitrary
  feature worktree. Before declaring a change live, verify `/health` reports the
  deployment root and its commit matches `origin/main`.
- The C: deployment is an incomplete migration remnant, not an alternate live
  source. Do not restore/reset it or point launchers back to it. The native app
  must discover the complete G: deployment without test-only path overrides.
- The deployment checkout is **serve/sync only**. Never run Unreal Editor,
  cook/package jobs, asset generators, recovery pipelines, or feature editing
  from `...\Codex\deployments\phantomforce-live`. Use a dedicated development
  worktree, commit and push the verified result, then let the clean deployment
  checkout fast-forward. If the deployment is dirty, stop the writer, preserve
  the work in a named recovery stash, restore cleanliness, and run the source
  doctor before claiming that sync is healthy.
- The Windows remote-stack watchdog also starts the admin services. Its host files
  live outside this repo at:
  `C:\Users\jorda\Documents\PhantomForce-Infrastructure\windows-host-pangolin-ai`.
  If `127.0.0.1:5177/health` ever reports `phantomforce-main-trunk-20260706`,
  update `Start-PhantomForce-RemoteStack.ps1` and `ecosystem.config.js` there before
  doing more UI work; that stale watchdog can otherwise resurrect the old admin app.
- If the owner says changes are not appearing, assume another agent edited a stale
  sibling worktree first. Run `/health`, compare the `root`, land the intended diff
  on `origin/main`, and sync the dedicated deployment before doing more design work.
- Before telling the owner "this is live" or before debugging a stale-looking admin
  UI, run the source doctor from the dedicated deployment checkout:
  ```powershell
  cd G:\Codex\Documents\Codex\deployments\phantomforce-live
  powershell -NoProfile -ExecutionPolicy Bypass -File ops\admin-live\Test-LiveAdminSource.ps1
  ```
  It checks branch, `origin/main`, sync manifest, live build id, local service
  health, Hermes commit, sidebar utility pinning, and stale sibling worktrees.
- Do **not** make owner-facing admin UI edits in another local worktree and assume
  they are live. If you must work elsewhere, commit, push to `main`, then run
  `ops/admin-live/Sync-AdminMain.ps1` from the served worktree or point the admin
  server at the intended repo root.
- If your checkout has no `origin`, it's an isolated clone — wire it up before trusting local state:
  ```bash
  git remote add origin https://github.com/KIDWST/phantomforce.git
  git fetch origin && git log --oneline origin/main -1
  ```
- **Direct pushes to `main` are in use** (the owner asked for it; several agents now
  push straight to `main`). Deploy is automatic (GitHub Pages) on any push to `main`.
  Before you push: `git fetch origin main && git rebase origin/main` — main moves under
  you often, so expect to rebase (conflicts land mostly in `app/js/main.js`). A PR is
  still fine if you prefer review, but it is no longer required.
- **Change memory is mandatory.** Before pushing, syncing live admin, or claiming a
  user-facing admin change is live, run `npm run test:change-memory`. When Jordan
  accepts a change that has been lost before, add required patterns to
  `docs/quality/CHANGE_MEMORY.json`. When Jordan rejects or removes old behavior, add
  forbidden patterns there so another stale worktree cannot resurrect it.

## Organization workspace release — deployment authorized October 2, 2026
- The owner explicitly requested this candidate be made live. Preserve the existing
  `phantomforce-internal` organization; bootstrap only `client-chicagoshots` and
  `occasionally-odd` memberships for the verified production owner. The live
  gateway forwards the business catalog, records and commerce API. Verify the
  source doctor and public build before reporting deployment complete.

## Prior local review candidate
- **Commerce and media organization workspaces (2026-09-27)** — extends the
  existing business-workspaces candidate in this checkout, build
  `phantom-live-20260927-235`. Occasionally Odd now has durable orders, SKU/BOM
  inventory, printer-hour planning, production/QC/packing/shipping, customer
  identity, economics and blocked channel synchronization intents. ChicagoShots
  adds dedicated calendar, media projects and gear records. See
  `server/BUSINESS_COMMERCE.md` and `docs/quality/COMMERCE_CHANNEL_ARCHITECTURE_20260927.md`.
  Channel authorization/adapters and live printer telemetry remain pending.
  This is a local candidate; no production migration, external connection,
  push or deployment was performed.
- **Business workspaces (2026-09-25)** — branch
  `feature/business-workspaces-20260924`, build `phantom-live-20260925-234`,
  based on verified production commit `ac9e419a43e946a62b8dbe844c8665b7c41389dd`.
  Implements PhantomForce, ChicagoShots and Occasionally Odd experiences with
  explicit business request boundaries, scoped records/credentials and conservative
  legacy preservation. See `server/BUSINESS_WORKSPACES.md` for architecture,
  bootstrap and integration requirements. No push, deployment, production
  migration or channel connection was performed. Deployment requires the owner's
  explicit approval; do not interpret this candidate as live.

## Social operations repair candidate � 2026-11-24
- Isolated candidate build `phantom-live-20261124-254` adds a native Facebook Page text/image publisher, approved durable scheduled dispatch, destination-bound approvals, account-scoped performance observations, evidence-linked content comparisons, and removal/quarantine of generated Creator Hub seeds. Other networks still require operational adapters; provider account setup and live publishing acceptance remain separate. See `docs/quality/SOCIAL_OPERATIONS_20261124.md`. Do not describe fixture checks as actual social posting.

## Recent, merged & live (newest first)
- **December 26, 2026 — Surface ChicagoShots website activity without a saved campaign match (build 449, commit `1fd79f5e`).** Studio now shows bounded aggregate activity for tracking tags that are unlinked or match multiple saved campaigns, with a clear unavailable state when the campaign registry cannot be read. Unmatched activity remains outside campaign-attributed totals, and no visitor/session identifiers are returned. Focused ChicagoShots checks, build, change-memory guard (1,203 checks), and the release gate (145/145 critical checks) passed. Pushed to `main`, synced to the canonical G: deployment, and verified by the source doctor at commit `1fd79f5e`, build `phantom-live-20261226-449`; local and public HTTPS app-shell readbacks returned 200 with build 449. Source doctor warns that many stale sibling worktrees exist. Commercial evidence remains 0 qualified conversations, paid pilots, repeat clients, matched cash, and MRR at the last exact check; the four first-touch emails remain unchanged.
- **December 26, 2026 — Save buyer contacts with ChicagoShots outreach campaigns (build 448, code commit `556b4736`; release-note commit `c7c77fff`).** Athletics buyer outreach and business buyer discovery now require selecting saved ChicagoShots CRM contacts in the campaign builder. The campaign tag and CRM links save together, with the initial contact-link history, before any send; the API validates that each contact belongs to ChicagoShots. PhantomForce does not send email, and the four already-sent messages were not linked or changed. Focused ChicagoShots checks, build/typecheck, change-memory guard, and the full release gate (145/145) passed. The canonical G: deployment synced; source doctor verified clean `main`, matching Hermes commit, and build `phantom-live-20261226-448`. Local and public HTTPS readbacks returned 200 for the app shell and Studio module and confirmed the buyer picker. The doctor warns about stale sibling worktrees. Commercial evidence remains the four first touches, with 0 verified replies, qualified conversations, paid pilots, repeat clients, matched cash, or MRR at the last exact CRM/Gmail readback; keep the Dec. 28 CT checkpoints.
- **December 26, 2026 — Reuse sent ChicagoShots campaign links in Studio (build 447, commit `0b749419`).** The campaign builder accepts a raw tracking tag or an existing HTTPS `chicagoshots.com` tracked link and extracts its exact matching campaign parameter. It rejects other hosts, duplicate or conflicting parameters, malformed tags, and oversized input. This removes a manual step between buyer outreach and a measurable plan; it does not link Gmail evidence automatically, send outreach, or establish buyer interest. Focused Studio checks and the full release gate (145/145) passed, along with build/typecheck and the change-memory guard. Pushed to `main` and synced to the canonical G: deployment; source doctor verified clean `main`, matching Hermes commit, healthy local app, and build `phantom-live-20261226-447`. A direct local HTTP readback returned 200 for the new app shell and campaign-link module. The doctor warns about numerous stale sibling worktrees; public HTTPS delivery was not checked. Buyer evidence remains four first-touch emails, no replies, and no qualified conversations, paid pilots, repeat clients, matched cash, or MRR.
- **December 26, 2026 — Make ChicagoShots campaign tracking obvious (build 446).** The campaign builder now calls the field “Campaign tracking tag,” explains that leaving it blank creates a unique tag, and tells the owner to copy the saved tracked link before sending outreach. The existing server behavior already creates the unique tag; this change makes that behavior and the attribution workflow clear at the point of use. The focused ChicagoShots Studio UI checks and change-memory guard passed.
- **December 25, 2026 — Link verified Gmail sends to ChicagoShots buyers (build 445, commit `3ff2ffe3`).** ChicagoShots managers can link a current saved Gmail `SENT` item to an exact CRM contact already linked to a saved buyer campaign. It requires an exact sole `To` match; any CC/BCC or unknown BCC state is excluded, stale connection/cache/item revisions are rejected, and a Gmail message can link only once. It records sent evidence only, never sends mail, and never infers replies or paid work or downgrades stronger outcomes. Focused 16-check evidence suite, Studio suite, native Gmail suite, build/typecheck, and full release gate (145/145) passed; the change-memory guard passed. Commit `3ff2ffe301cf7eb2c6dd21f95eeb4cefc9a92569` is on `main`; canonical G: deployment synced, Hermes reports the exact commit, and local app returned HTTP 200 with build 445. Source doctor verified branch/manifest/services/build/change memory but warns about stale sibling worktrees; public HTTPS delivery was not independently verified. Last exact CRM/Gmail readbacks (Dec. 25, 9:58–10:10 PM CT) show four first-touch emails sent, no replies, zero qualified conversations, paid pilots/repeats, recurring clients, matched cash, or MRR. Their 72-hour observation point is Dec. 28 at 12:53 PM CT; no follow-up was sent.
- **December 24, 2026 - Put ChicagoShots campaign creation on the Studio dashboard (build 444, commit `b334892`).** Authorized managers now get a direct `New campaign` button in the Studio header. It opens the existing builder and tools panel; role gating and the existing save flow remain intact, and it does not send outreach. The static cache graph was moved to build 444, including shared `store.js` imports. `npm run test:release-critical` passed all 145 checks; `npm run test:change-memory` passed 1,203 checks. The clean-main preflight passed, the commit was pushed to `main`, and the canonical G: deployment synced to `b334892`; local admin and Hermes health returned HTTP 200 and the source manifest/commit matched. The live source doctor warns that public HTTPS fetches timed out and many stale sibling worktrees remain, so public CDN delivery is not claimed. This improves campaign attribution workflow access; it adds no buyer evidence, payment, repeat client, or MRR.
- **December 24, 2026 - Reconnect late ChicagoShots inquiry attribution (server commit `5b76f3c`; static app build remains 443).** Studio campaign totals, recent inquiry attribution and project campaign evidence now resolve older inquiries to a saved plan only when their exact campaign/UTM tag uniquely matches. Direct IDs remain valid; conflicts, duplicate tags and starter templates are not inferred, and stored inquiries are unchanged. Verified the focused 15-check linkage suite, full Studio integration with disposable PostgreSQL, server/contracts typecheck, 1,203-check change-memory guard and `git diff --check`. Commit `5b76f3c65a5e743ac7352d6d3d230d311f7aa6ab` is on `main`; the canonical deployment synced and Hermes health reports the exact commit, with sync status `ok`. The source doctor's default public app fetch timed out; a DNS-over-HTTPS-resolved, DNS-pinned HTTPS GET returned HTTP 200 for `/app/index.html` with build 443 and `/health` reported the canonical G: root. The source doctor warns about stale sibling worktrees. This improves attribution reliability; no live customer inquiry, buyer conversation or revenue result was added.
- **December 24, 2026 - Measure the ChicagoShots brand-business inquiry funnel (PhantomForce build 443).** Added a separate allowlisted `brand_business` intent for `/brands/`, its exact inquiry CTA, and the tagged `/request/?project=brand` path. Studio now reports tracked page views, CTA clicks, form starts, and browser submissions separately from sports-business activity; browser submissions are not treated as saved requests, and no form contents enter analytics. PhantomForce feature commit `3751368e824e2ea013b028484923b9a5d716e68e` is on `main`; follow-up coordination commit `d10dc2ce12c7de769ef3322e6da02099d4251b96` is the current main tip and was synced to the canonical deployment. Hermes and the deployment manifest report `d10dc2ce`, which contains the tested feature commit; local health reports the G: deployment root, and a DNS-pinned public HTTPS GET returned HTTP 200 with build 443. ChicagoShots commit `4b05c8b` is on `main`; Pages workflow `51557425671` completed successfully, and DNS-pinned GETs returned HTTP 200 for `/brands/`, `/sports/`, and the versioned tracker containing `brand_business`. The site tracker suite, PhantomForce website metrics/gateway/analytics suite, full ChicagoShots Studio suite (including PostgreSQL and browser checks), server/contracts build, `git diff --check`, and 1,203-check change-memory guard passed. The source doctor reports local deployment integrity and Hermes health; its normal public fetch timed out and it warns about stale sibling worktrees, so the DNS-pinned public check is the delivery evidence. No synthetic event or real form was submitted. This improves measurement; it does not validate demand or create buyer, payment, recurring-client, or MRR evidence.
- **December 24, 2026 - Measure the ChicagoShots sports-business inquiry funnel (PhantomForce build 442).** Added an allowlisted `sports_business` intent signal for the `/sports` business CTA and tagged request route, preserving existing source/campaign attribution and collecting no form answers. Studio reports route views, CTA clicks, form starts, and browser submissions; browser submissions are explicitly not treated as confirmed saved requests, and the view waits for real tagged activity instead of showing a misleading zero. PhantomForce code commit `9462942f6242bddab33483d49133a112fe81f2bc` and coordination-log commit `0082be4aa213390ef087bddf495f34b66f795c30` are on `main`; the canonical deployment's API health reports the docs commit and local app shell serves build 442. ChicagoShots commit `6744c53be952a8518adc12b208e712e4608c8735` is on `main`; GitHub Pages workflow `51541643381` completed successfully, and the live sports page, tagged request route, and versioned analytics asset returned HTTP 200. Website route-tag checks, booking flow, Studio UI, full build, change-memory guard, and diff checks passed. The source doctor's default public fetch timed out and stale sibling worktrees remain; a follow-up DNS-over-HTTPS-resolved, DNS-pinned HTTPS GET returned HTTP 200 with build 442, confirming public delivery. No synthetic event or real form was submitted; no buyer, payment, recurring client, or MRR evidence was produced. This is funnel instrumentation, not segment validation.
- **December 24, 2026 - Add ChicagoShots business buyer discovery (build 441).** Studio now has a distinct business-buyer campaign lane with same-tenant CRM contact linking, owner-recorded buyer progress, and signed email-event synchronization; status edits do not send email. Athletics outreach remains separate. Verified clean-worktree contracts build, server build, full ChicagoShots Studio suite (including disposable PostgreSQL/API integration and 28 browser checks), 1,203-check change-memory guard, and diff check. Commit 1a9e8ebe is on main; the canonical admin checkout fast-forwarded, Hermes restarted at the exact commit, local app shell returned HTTP 200 with build 441, and the Pages build/deployment workflow completed successfully (run 51529170580). The source doctor confirms main, manifest, local API and contracts, with warnings for stale sibling worktrees; its default-resolver public fetch timed out, but a DNS-over-HTTPS-resolved, DNS-pinned GET returned HTTP 200 for the app shell with the exact build 441 and module reference, confirming public CDN delivery. Current CRM and Gmail readback still shows BUILT as an unqualified prospect with an unsent draft and no reply; no qualified buyer conversation, paid pilot, repeat, recurring client, or MRR was added.
- **December 23, 2026 - Show owner-time contribution in ChicagoShots job finance (build 440).** Studio's Job finances report now includes the saved internal owner-time estimate and cash contribution after owner time, grouped by currency. Missing invoice/ledger evidence stays unavailable; missing owner time is labeled separately, and the contribution is explicitly an estimate rather than profit. No database migration or live financial record was changed. The focused report test, Studio UI validation, full ChicagoShots Studio suite, server typecheck/build, change-memory guard, and `git diff --check` passed. Commit `b87f72cf` is on `main`; the canonical deployment synced and Hermes restarted at that commit, with local build 440 and contracts verified. DNS-pinned HTTPS fetches returned HTTP 200 for the app shell and versioned job-finance module; the shell contains build 440. The source doctor still warns about stale sibling worktrees and its default public fetch timed out. These checks do not prove customer adoption or revenue.
- **December 23, 2026 - Group ChicagoShots client history by normalized organization (build 439).** The private Clients history groups CRM contacts by trimmed, whitespace-collapsed, case-insensitive organization name within the same tenant, then aggregates only their exact linked projects, invoices, and costs. The view shows the organization and linked-contact count. The implementation uses existing CRM fields and requires no database migration. Verified with the focused client-history check, the CRM PostgreSQL suite (20 passed, 0 failed), server build/typecheck, contracts build, the business-workspace suite (152 assertions), and the 1,203-check change-memory guard; the live source doctor passed its integrity checks at commit `edbeb42b`, build `phantom-live-20261223-439`. A DNS-pinned public fetch returned HTTP 200 for both the app shell (build 439) and the versioned client-history module. The doctor still warns about many stale sibling worktrees and its default public fetch timed out. No authenticated production client history was read and no commercial outcome changed.
- **December 23, 2026 - Track school purchase orders on ChicagoShots invoices (build 438).** Invoice drafts now save an optional purchase-order number through manual entry or document review, show it on client copies and prepared email, and export it as its own accounting column. The server and focused invoice, accounting-export, document-review and draft-edit checks passed, along with the finance-ledger suite, build, 1,202-check change-memory guard, and both invoice workflow completeness audits. Commit `668ec68b` is on `main`; the canonical local admin and Hermes synced and verified build `phantom-live-20261223-438`. The default-resolver public fetch timed out, but a DNS-over-HTTPS-resolved, DNS-pinned HTTPS request returned HTTP 200 and exact build 438, confirming public delivery. The source doctor warns about stale sibling worktrees; the live branch, local services, contracts, and guards passed. No buyer or revenue metric changed.
- **December 23, 2026 - Sync verified athletics buyer outcomes (build 436).** Signed email delivery, bounce, and reply events can update a uniquely linked ChicagoShots athletics buyer plan; ambiguous links are skipped, and verified replies or advanced owner-entered outcomes cannot be downgraded. The full ChicagoShots Studio suite, server build, and 1,195-check change-memory guard passed. Commit `7d08789` is on `main`; the canonical local admin and Hermes were guarded-restarted and verified at this commit/build, with all four startup maintenance checks ready and the sync manifest `ok`. A public-DNS request to `https://app.phantomforce.online/app/index.html` returned HTTP 200 and build `phantom-live-20261223-436`. The machine's default resolver maps that hostname to loopback, which explains the source doctor's external-request timeout; the source doctor otherwise passed service, contracts, and 1,198 change-memory checks. It still warns about stale sibling worktrees. No email was sent.
- **December 23, 2026 - Track athletics buyer progress against paid work (build 435).** A ChicagoShots owner/admin can record the current outreach step for each linked school buyer and see reply/qualification counts on a saved athletics plan. Counts are clearly owner-recorded; sent email is not inferred, and paid work still comes only from linked project/invoice records. Verified with a full server build, the full ChicagoShots Studio suite, and the 1,193-check change-memory guard. No email was sent. Code commit `a5c69fc` is on `main`; the canonical local admin/Hermes source doctor matched that commit and build `phantom-live-20261223-435`, with sync and contract checks passing. The public app timed out, so CDN delivery is unconfirmed. The source doctor still warns about stale sibling worktrees.
- **December 22, 2026 - Link ChicagoShots athletics outreach plans to saved CRM buyers (build 434).** Owner/admins can link existing ChicagoShots CRM contacts to saved athletics outreach plans. The link API returns only minimal contact fields, rejects cross-workspace IDs, logs link changes, and detects stale writes. No new CRM contacts were added and no email was sent. Verified with the Studio UI checks, disposable PostgreSQL persistence and isolation checks, the full 145/145 release gate, build, and 1,190 change-memory checks. Commit `5d7b4fbe` is on `main`; the canonical local admin/Hermes source doctor matched the commit and build `phantom-live-20261223-434`. Public app verification timed out and the source doctor warns that many sibling worktrees are stale; public CDN delivery is unconfirmed.
- **December 22, 2026 - Add direct, tracked ChicagoShots athletics outreach (build 433).** Studio now has an email-only school-athletics outreach plan with buyer-validation tasks, sports-portfolio campaign links, and no social-post action on outreach cards. ChicagoShots outreach drafts use one direct coverage check and do not promise deliverables. Verified with Studio UI checks, disposable PostgreSQL campaign persistence, CRM outreach checks, server TypeScript build, 1,186 local change-memory checks, and 1,189 checks including live checks in the source doctor. Commit `03041a5` is on `main`; the canonical admin and Hermes serve build `phantom-live-20261223-433`. Public app verification timed out; public CDN behavior is unconfirmed. The source doctor still reports stale sibling worktrees.
- **December 22, 2026 - Send ChicagoShots sports campaign links to the portfolio first (build 432).** Saved Studio campaigns marked “Sports + athletes” now copy tracked links that open `/sports/` before the inquiry path, preserving campaign and UTM attribution. Other campaigns keep the homepage contact destination. Build-versioned app imports now share the same session store. Verified with ChicagoShots Studio checks, the build, the 145/145 release gate, 1,185 change-memory checks, and the live source doctor. Commit `c3a1793` is on `main`; the canonical local admin and Hermes serve build `phantom-live-20261223-432`. The public app timed out during verification, so public CDN behavior is unconfirmed. The source doctor still reports stale sibling worktrees.
- **December 22, 2026 - Include all five future dates in the Studio schedule (build 431).** The ChicagoShots Studio preview now includes today plus the next five Chicago dates, with Google Calendar and Google Tasks using the same inclusive window. Verified focused range/client checks, the full build, direct local HTTP readback of build phantom-live-20261222-431, and a source-doctor pass for main, sync manifest, Hermes contracts, 1,185 change-memory checks, and sidebar guard. Commit 82c371bf is on main and the canonical local admin serves the updated module. The source doctor warns that the public app timed out and many stale sibling worktrees remain; public CDN behavior is not confirmed.
- **December 22, 2026 - Review and add a ChicagoShots source prospect from Studio (build 430).** An owner or admin can preview one read-only NexProspex source contact against the editable ChicagoShots CRM, then explicitly add it as a prospect. The import preserves source identity and stage, sets CRM value to zero instead of copying an estimate, schedules no follow-up date, and sends no outreach. Verified with the Studio source checks, CRM pipeline/mutation checks, and the full 145/145 release gate; the change-memory guard passed 1,183 checks in the live source doctor. Commit `1c1c991` is on `main`; the canonical admin and Hermes serve the commit, and the public app serves build `phantom-live-20261221-430`. No production CRM import or outreach was performed. The source doctor still reports stale sibling worktrees.
- **December 21, 2026 - Put ChicagoShots operations closer to the top of Studio (build 429).** Client, project, invoice, and receipt shortcuts now appear ahead of the overview panels. Website analytics keeps its expanded state and restores keyboard focus after a metric change. Verified by the ChicagoShots Studio suite, responsive/browser workflows (186 Studio-card checks and 212 ledger checks), the 145/145 release gate, workspace audits (38 overview and 4 delivery captures), and the 1,183-check change-memory guard. Commit `b1b60a14` is on `main`; the canonical local admin and Hermes services both serve build `phantom-live-20261221-429`. The source doctor verified branch, source, build, services, and guards, with warnings for stale sibling worktrees. Public CDN behavior and real provider roundtrips were not checked in this release. Commercial scorecard remains 0 qualified buyer conversations, 0 paid pilots, and 0 repeat bookings.
- **December 21, 2026 - Keep ChicagoShots Studio Metricool cards live (build 427).** Reports now refresh every 15 minutes while Studio is visible, refresh on returning to the tab, and stop their timer while hidden. A measured report shows a pulsing LIVE marker only inside the same 15-minute freshness window; hover text reports the checked time and cadence. Build-versioned app modules were bumped together so browser caches move as one release, and six browser fixtures now read the current build from `app/index.html` instead of pinning an obsolete version. Verified by the ChicagoShots Studio browser suite (186 checks across 320, 390, 560, and 1440 px), change-memory guard (1,180 checks), and full release gate (145/145 critical checks). Commit `549eca3` is on `main`; the canonical admin and Hermes services and public `app.phantomforce.online` serve build `phantom-live-20261221-427`. Source doctor passed branch, source, build, service, and guard checks; it warns about numerous stale sibling worktrees. Metricool fixtures were synthetic; no live account refresh or model response was performed. Commercial scorecard still shows 0 qualified buyer conversations, 0 paid pilots, and 0 repeat bookings; no signup growth or valuation proof is claimed.
- **December 21, 2026 - Let ChicagoShots Studio summarize verified posts when a
  channel report is missing (build 426).** One click can now use current,
  brand-scoped individual Metricool results for supported Views and Facebook
  Reel cards even when no saved channel aggregate exists. Stale versions,
  mismatched brands, unsupported metrics, and empty evidence still fail closed.
  The release gate passed 145/145 critical checks, the content-only Studio
  browser path passed, and the live source doctor verified `bb4df281` on the
  canonical app and Hermes services. Account-level Metricool data and a real
  model response remain unverified. The run also fixed a website-source test
  race and ensured the Bambu browser test cleans up its owned Chrome process.
- **December 21, 2026 - Make owned-calendar selection resilient.** Selecting a
  calendar now saves from the owner-only inventory already verified during Google
  sign-in instead of making a redundant second Google list request. Calendar refresh,
  event reads, and event writes still revalidate ownership with Google. The focused
  project-calendar service, HTTP, event, client, and browser checks passed, along
  with the server build and change-memory guard. Live serving source and Hermes
  commit were verified at `82cbdf9`; the user's authenticated selected-calendar
  readback remains unverified.
- **December 21, 2026 - Add an internal owner-time estimate to ChicagoShots
  project finance (build424).** Project managers can save owner minutes, internal
  hourly rate, and currency on a project. Project finance reports the estimate
  separately from cash evidence and labels the combined measure contribution
  after owner labor, not profit. Clear removes only that estimate. The full gate
  exposed stale fixture expiry dates and shared-store build URLs; each affected
  gate passed after correction, followed by all remaining release gates. Optional
  quote-to-invoice database checks were skipped because their dedicated test URL
  was not configured. No live provider calls were made.
- **December 21, 2026 - Ground Studio AI cards in individual Metricool content.** Views and Facebook Reel summaries now request a bounded, current set of upload results, consider measured post views alongside the saved channel report, and keep titles/captions as quoted context without claiming they caused performance. If optional content details are unavailable, Studio still summarizes the saved channel report. Verified with the Metricool analytics HTTP flow, video report checks, server build, and change-memory guard.
- **December 21, 2026 - Keep ChicagoShots Studio on one screen (build423).** Studio puts the next five days, verified social and website metrics, business workload, and client/project/invoice/receipt shortcuts on a viewport-locked overview. More Studio keeps detailed work, billing priorities, and production tools reachable in an overlay with its own scroll area. Saved sports-request counts remain available when website measurements are missing. Full Studio checks, browser viewport checks at desktop/tablet/phone sizes, build, and change-memory guard passed.
- **December 21, 2026 - Keep ChicagoShots Studio AI responsive across summary cards.** The local report-summary model now stays warm for five minutes after use, avoiding repeated cold-load delays while still allowing it to unload shortly afterward. Verified against the local model and the Metricool summary route fixture.
- **December 21, 2026 - Keep PhantomForce private in its Site Studio starter (build422).** The official owner-facing site starter now presents the red-and-black private business workspace, with ChicagoShots as the primary focus. It no longer creates a free plan, public signup offer, or default storefront. Explicit storefront prompts remain available for ChicagoShots and the owner's other businesses.
- **December 21, 2026 - Keep ChicagoShots paid work visible without a saved campaign plan (build421).** Project outcomes and Studio now show verified fully-paid work, invoice totals, and exact tracked source/post labels for unmatched campaign tags as well as saved campaigns. High-cardinality or ambiguous evidence stays unavailable; tracked attribution is not proof of causation.
- **December 21, 2026 - Trace ChicagoShots paid outcomes to exact campaign post labels (build420).** Project outcomes and Studio break completed, delivered, fully-paid campaign work and invoice totals down by the exact UTM content label and tracked source on its original linked request. Missing and ambiguous evidence stays unavailable; tracked attribution is not proof of causation.
- **December 21, 2026 - Carry social post attribution from ChicagoShots into PhantomForce (build419).** Metricool campaign links can include a safe, per-post `utm_content` label. ChicagoShots carries it from the URL into project requests, and PhantomForce stores and displays it in the request record and search while preserving legacy request hashes.
- **December 21, 2026 - Recover ambiguous Google Calendar sign-in completion (build418).** If the saved connection is present after an OAuth completion response is lost, the Calendar panel replays only the exact original idempotent completion and clears the stale failure only after confirmation. The browser regression covers the save-then-503 path and confirms the owned calendar becomes available.
- **December 21, 2026 - Record completed ChicagoShots work without guessing its date (build417).** Client work history now lets an owner mark the exact completion date unknown. PhantomForce saves `completedOn: null`, renders “Completion date unavailable,” and keeps the same one-time request receipt on retry. No guessed date or revenue is created.
- **December 16, 2026 - Keep new ChicagoShots website requests visible (build395).** The current ChicagoShots owner or admin sees a count badge on Requests and a matching notification for new website requests. Counts come from the existing private, tenant-scoped project-booking summary, contain no request details, refresh only while the app is visible, and clear after a saved stage update. No external notification or backend route was added.
- **December 16, 2026 - ChicagoShots Brands booking attribution (build394).** Website metrics accept first-party Brands events. Verified requests and paid project outcomes can retain the original Brands landing. Existing traffic-source totals include the new supported page.
- **December 14, 2026 - ChicagoShots Bing attribution (build393).** Studio and Website show measured page views and quote activity by traffic source. Bing has its own source label. Saved requests use the original explicit campaign source or verified saved Bing referrer, and private traffic reports stay scoped to ChicagoShots.
- **December 13, 2026 - ChicagoShots CSV import review (build392).** CRM previews new, existing, and repeated CSV rows against current ChicagoShots contacts. A confirmed import adds only the reviewed new contacts in a single transaction. Changed matches require a fresh preview. A repeated save returns the original result.

- **December 13, 2026 - Accept ChicagoShots quote-page measurements (build391).** The focused quote page uses the existing first-party event and booking contracts. A direct visit can be identified as Quote request, and a booking reached from a sports offer keeps its recorded entry page.

- **December 13, 2026 - Attribute paid ChicagoShots jobs to their website entry page (build390).** Studio Project outcomes uses the original saved request linked to each qualifying paid job. Owners and admins see counts by confirmed page, including a separate count for jobs without a linked website request. A source read failure leaves the existing paid totals available.

- **December 13, 2026 - Review a receipt before recording a ChicagoShots payment (build389).** The payment editor requires the actual received date and can open the selected PDF or image locally for review. Preview keeps the exact invoice and draft in place. Saving still records the matched payment and original attachment together.

- **December 13, 2026 - Prepare a first reply from a saved ChicagoShots request (build388).** Requests rechecks the selected original and prepares a reply addressed to its submitted email. The editable message can ask for missing quote details, and the owner can copy it or open it in their email app.

- **December 13, 2026 - Measure ChicagoShots basketball coverage interest and saved requests (build387).** There is a separate Studio row for measured basketball coverage views, quote clicks and verified requests that began on the basketball landing. Requests keep the original verified landing source.

- **December 13, 2026 - Draft a ChicagoShots job from a saved Gmail message (build386).** Owners and admins can recheck the exact saved message and open the Jobs editor with its subject and an optional selected excerpt. The editor retains an editable source note and waits for an explicit save.

- **December 13, 2026 - Recover ChicagoShots request receipts after reload (public booking API).** The public gateway accepts a bounded read-only lookup using the original random request key. It checks recent saved receipts and returns only whether a request was received.

- **December 13, 2026 - Add a ChicagoShots client while recording completed work (build385).** The job editor can save a reviewed client without dropping the current draft. Accounting can reopen an invoice's verified linked job.

- **December 13, 2026 - Draft ChicagoShots payment reminders (build384).** An owner or admin can prepare a reminder for an overdue invoice from open balances. The draft uses the saved recipient, client-facing number and due date. A fresh invoice and matched-payment read must confirm the remaining amount.

- **December 13, 2026 - Track ChicagoShots football coverage interest and saved requests (build383).** The exact football coverage page is recognized by first-party measurement and saved request attribution. Studio displays its measured views and booking clicks separately from durable requests attributed to the landing.

- **December 13, 2026 - Prepare a ChicagoShots invoice email and client copy (build382).** An owner or admin can check the exact saved draft, then open or copy a message addressed to its billed email and print a customer-facing copy. Record issued stays a separate action after delivery.

- **December 13, 2026 - See buyer schedules while quoting ChicagoShots jobs (build381).** The existing private Original request panel shows the exact linked form's optional schedule or reference answer as selectable text. It is usable while drafting the quote and stays out of the saved terms and prepared email.

- **December 13, 2026 - Record a past ChicagoShots delivery from its completed job (build380).** Projects offers Record past delivery on a saved completed ChicagoShots job with no deliverables. The editor pins the existing job, sets Delivered and requires the actual delivery date and an explicit save.

- **December 13, 2026 - Review sent ChicagoShots quotes from Studio (build379).** Studio priorities shows owners and admins the count and three oldest quotes with a send receipt for the exact active version. Open that version in the existing Awaiting reply queue after a fresh read, or review the full queue. Closed, accepted and superseded sends leave the lane.

- **December 13, 2026 - Read the original request while quoting a ChicagoShots job (build378).** The job-based quote editor can display the verified request's booking path, requested dates, venue, deliverables and brief. The quote keeps the owner's explicit terms, and manual or unavailable request sources leave the editor usable.

- **December 13, 2026 - Recover expired ChicagoShots booking forms (public form and API).** The API distinguishes an unseen expired booking attempt from a saved original receipt. The public form refreshes the current questions without clearing answers and lets the visitor send again. An uncertain receipt still checks the exact original request.

- **December 13, 2026 - Preserve the ChicagoShots sports booking path (build377).** Sports requests can keep the One game or League or tournament path used on the website. Requests shows that path beside the saved brief, and Studio counts the League or tournament requests over 30 days even with dates TBD. Earlier submissions and the distinct date-range count remain readable.

- **December 13, 2026 - Compare ChicagoShots views on matching days (build376).** Studio and chart analysis compare the same days in both seven-day periods when five or six matching dates have reported views. The card identifies the matched sample and daily values keep gaps visible. Matches include measured zero. Daily reach and audience use their existing measures.

- **December 13, 2026 - Elgin Steelers film discovery (build375).** Accept first-party views and booking clicks on the dedicated Elgin film page and keep the Sports landing counts separate. Studio shows its counts after the first measured event. Saved request attribution labels the exact Elgin film landing.

- **December 13, 2026 - ChicagoShots sports date-range demand (build374).** Studio counts saved Sports or athlete requests with a distinct first and last date over 30 days across all website entry pages. The Sports landing count and browser activity keep their existing meaning.

- **December 13, 2026 - ChicagoShots quote email drafts (build373).** Prepare email uses the exact saved, open project quote version and the email on its verified ChicagoShots CRM contact. Review the recipient and terms, then open your mail app or copy the message. Sending from your mail app and recording the actual send are separate actions.

- **December 13, 2026 - ChicagoShots homepage Sports link measurement (build372).** Studio shows observed opening-link clicks independently from Sports page visits, booking clicks and saved requests. Older traffic does not set the new count to zero.

- **December 13, 2026 - ChicagoShots quote follow-ups (build371).** Record a real send against the exact quote version. Awaiting reply shows the oldest outstanding sends first. Revisions and closures keep the send history.

- **December 13, 2026 - Quote from a ChicagoShots job (build370).** Projects starts an unsent quote using the verified job and CRM buyer. The accepted version keeps that exact relationship through native invoice drafting.

- **December 13, 2026 - ChicagoShots accepted quotes to invoices (build369).** Review the agreed amount, select a saved client-linked job, and save a native Accounting draft. Retrying or reopening the quote finds the same invoice.

- **December 13, 2026 - Private ChicagoShots quotes (build368).** Accounting Quotes supports custom terms and a recorded external acceptance against the exact version, including the actual Chicago date and reference.

- **December 13, 2026 - Verified paid ChicagoShots work in Studio (build367).** Project outcomes counts delivered and fully paid jobs by actual evidence dates and repeat paying clients by exact client links. The separate project cohort uses the date a project was recorded in PhantomForce.

- **December 13, 2026 - ChicagoShots completed work from an invoice (build366).** From an unlinked saved invoice, log completed work with the actual date, then review the selected job in the original invoice and save its link.

- **December 13, 2026 - ChicagoShots original invoice number (build365).** Review the printed or entered reference during import, find saved records by either number, and take the original reference with Accounting exports. Links to the saved client preserve the invoice recipient.

- **December 13, 2026 - ChicagoShots Sports page activity (build364).** Studio shows recorded Sports page views and booking link clicks with the manager-only count of saved requests that reported Sports as their landing page.
- **December 13, 2026 - ChicagoShots Studio website request count (build363).** Studio counts new entries from the current project booking form and opens Requests. Earlier form records remain accessible in Studio.

- **December 13, 2026 - ChicagoShots website request source (build362).** Requests shows the saved campaign and website source when reported. Campaign search works on the loaded page.
- **December 13, 2026 - ChicagoShots CRM pitch drafts (build361).** New and Follow-up leads can copy a ChicagoShots project pitch. Copying leaves the recorded lead stage unchanged.
- **December 13, 2026 - ChicagoShots clients from website requests (build360).** Review the submitted contact and save or match a client from the request. The existing project draft selects the exact verified ChicagoShots client.
- **December 13, 2026 - ChicagoShots already-issued invoice import (build359).** An owner or admin can save the original file, reviewed invoice, and actual issue date together. The Accounting import still defaults to a draft.
- **December 13, 2026 - ChicagoShots verified paid invoices (build358).** Accounting, Clients, and Projects show Paid from exact verified matched payments on sent invoices. Accounting uses current ledger evidence for the Paid and Sent filters.

- **December 13, 2026 - ChicagoShots customer invoice import (build357).** Accounting previews supported invoice fields locally, collects missing details, and saves the exact original and draft together on explicit submission. Exact file repeats open the existing invoice.

- **December 13, 2026 - ChicagoShots original invoice files (build356).** ChicagoShots managers can preserve and download an original on the exact saved invoice. Accounting ZIPs include available originals for the invoices they contain. Invoice values, statuses, and payment evidence stay on their existing workflows.

- **December 13, 2026 - ChicagoShots printed PDF invoice review (build355).** PhantomBot reads selectable text in common PDF exports with the same-origin PDF.js worker. The draft carries clearly identified fields into native Accounting for review and requires explicit Save.

- **December 13, 2026 - ChicagoShots document invoice review (build354).** PhantomBot prepares supported invoice text for private Accounting review. Explicitly supported dates, currency, line items and original references carry through, and Accounting saves only on explicit submission.

- **December 13, 2026 - ChicagoShots unbilled project worklist (build353).** Studio links to all completed jobs with client evidence and no linked non-void invoice. Projects rechecks exact job and invoice evidence before opening the native invoice draft and refreshes the queue on return.

- **December 13, 2026 - ChicagoShots project accounting handoff (build352).** Record expenses and receipts with the exact saved job selected. Refresh linked invoices before opening them. Back from Accounting restores the originating project and its current financials.

- **December 13, 2026 - First project entry points for ChicagoShots (build351).** A verified empty Projects worklist offers a new project, completed work, Client requests, and Google Calendar using the existing workflows.

- **December 13, 2026 - ChicagoShots Project outcomes in Studio (build350).** See distinct days with new projects and verified completion, deliveries, billing and collection for projects started in the selected period. Totals use saved private records, with a separate state for unavailable evidence.

- **December 13, 2026 - Draft a ChicagoShots project from a Google Calendar event (build349).** A fresh check of the selected Calendar event opens the native Projects editor with its title and Chicago work date. Owners and admins can review the details, assign a client and save explicitly.

- **December 13, 2026 - Draft a Google Calendar event from a ChicagoShots project (build348).** The saved Projects record opens the existing Calendar editor with its checked title and an eligible target day. Staff choose the actual date and time and explicitly save to the current connected calendar. Browser Back restores the exact project.

- **December 13, 2026 - ChicagoShots dated spending in Studio (build347).** Billing activity shows recorded business spending and matched payments after spending for the same Chicago dates, separated by currency. An expense opens the exact saved Accounting transaction and its receipt controls.

- **December 13, 2026 - ChicagoShots historical invoice issue dates (build346).** Review saved sent or paid invoices with a missing issue date from Billing activity in Studio. Recording the known Chicago date keeps the invoice status and billing evidence intact. The report counts it in the corresponding period.

- **December 13, 2026 - ChicagoShots Billing activity in Studio (build345).** Choose a Chicago business-date period to compare recorded issuance and matched payments by currency. The private report opens exact invoices, including older invoices with payments received during the selected period.

- **December 13, 2026 - ChicagoShots open invoice balances (build344).** Studio and Accounting open the saved sent-invoice worklist after verifying matched payments. The oldest due dates appear first, with aging filters, separate currency totals, and existing payment actions on exact invoices.

- **December 13, 2026 - Metricool connection recovery in ChicagoShots Studio (build343).** Verified permission and sign-in errors keep authorized saved charts and link to the existing connection settings. A reconnect keeps the selected brand and its eligible reports when the new Metricool grant verifies that exact brand.

- **December 13, 2026 - Dated social measurements and Facebook Reels in ChicagoShots Studio (build342).** A sparse social report shows its latest reported value and date when the weekly headline is unavailable. Reel video views has its own chart and one-click report analysis with the exact Facebook series.

- **December 13, 2026 - Recorded deliveries on ChicagoShots client records (build341).** Work & invoices displays the newest deliveries by actual date and the full verified count. Open one to view the exact item after checking that its delivery and project still belong to that client.

- **December 13, 2026 - Delivery deadlines in ChicagoShots Studio (build340).** Studio previews the earliest overdue and upcoming deliverables through the same Chicago date as its project deadlines. Open an exact linked item or view the full due Deliverables worklist. Delivered work leaves the queue and reopened work with a due date can return.

- **December 13, 2026 - Track deliverables on a ChicagoShots job (build339).** Projects shows its own saved deliverables and can add or record delivery with an actual Chicago date. Delivery and target dates stay separate from whole-job completion. The native Deliverables view verifies the exact related job before opening it.

- **December 13, 2026 - Link a saved client while reviewing a ChicagoShots request (build338).** Choose an active ChicagoShots client on a new production draft or save it unassigned. The original brief stays attached to the exact Projects record, and either page can open the other. Client history and later invoices can use the saved CRM ID.

- **December 13, 2026 - ChicagoShots website activity in Studio (build337).** Website performance shows 14 completed UTC days for page views, inquiry clicks, form starts and browser form submissions. Dates without saved events stay unavailable. Weekly change requires both weeks to have records on every date and the saved event log to be below its capacity.

- **December 12, 2026 - Studio analysis follows the selected chart (build336).** One click starts the saved Views, Reach or Audience summary. If the same channel report refreshes during analysis, Studio checks it and retries the same selection once. Missing measurements stay explicit.

- **December 12, 2026 - Audited ChicagoShots invoice voids (build335).** Owners and admins can record a reason and actual Chicago void date for draft and issued invoices. Matched payments block the action. The original invoice and job link stay in history, and a saved void can be confirmed by retrying its original request.

- **December 12, 2026 - Download ChicagoShots job Accounting ZIP (build334).** Project finances exports exact job invoices, matched payments, linked costs and original receipts through today or over a selected date range. Accounting CSVs carry saved invoice, job and client associations.

- **December 12, 2026 - Client finances in ChicagoShots (build333).** Open a saved client to see billed amounts, matched payments, outstanding balances, linked costs and cash after linked costs by currency. Legacy invoices linked to the client's exact job appear in history and can be opened after verifying the link.

- **December 12, 2026 - Full ChicagoShots overdue invoice queue (build332).** Studio opens all overdue invoices in Accounting. Owners and admins can find clients and invoices, see remaining amounts by currency, and record payments. The queue requires verified matched payments and keeps interrupted saves available for retry.

- **December 12, 2026 - Link existing invoices to jobs (build331).** ChicagoShots owners and admins can link a saved invoice to a job, move its link, or remove it. Billing terms, saved client, payments and receipts are preserved. Project finances follow the current link.

- **December 12, 2026 - Compare ChicagoShots job finances (build330).** Studio opens a private Job finances report with issued invoices, matched payments, linked costs, cash after linked costs and outstanding balances grouped by currency. It opens exact saved projects and preserves unavailable source evidence.

- **December 12, 2026 - Resume saved project invoice drafts (build329).** Draft invoice in ChicagoShots Projects first checks the current saved invoices and offers eligible drafts for that exact project. Starting a separate invoice is explicit when drafts already exist. A project-started draft keeps its project link.

- **December 12, 2026 - Invoice drafts in Studio (build328).** ChicagoShots surfaces saved unissued drafts in Studio. The exact Accounting record opens for review, and View all drafts filters the complete invoice list. Drafts exit the queue after recorded issuance.

- **December 12, 2026 - Start a project from a client (build327).** The ChicagoShots client record starts work in Briefing with a title, optional target date and notes. The exact saved client and company are attached, the result links to Projects, and an exact retry reuses its original record.

- **December 12, 2026 - Project corrections (build326).** ChicagoShots asks for the actual completion date when closing a job. A client correction checks saved invoices and expenses before changing the project. Previously completed jobs retain their last completion date on reopening.

- **December 12, 2026 - Assign existing expenses to projects (build325).** Accounting can find unassigned costs and link, move or unlink eligible transactions. The original amounts, currency, source and receipt stay on the expense. Project totals and Accounting exports follow the current link.

- **December 12, 2026 - Project finances (build324).** ChicagoShots Projects shows issued invoices, matched payments, outstanding balances, linked expenses and receipt files for the selected job. Currency and source availability stay separate. Invoice links recheck the selected project.

- **December 12, 2026 - Record expenses with receipts (build323).** From Accounting, save money already spent with an optional original receipt and ChicagoShots project. Project and client evidence stays with the business ledger and Accounting ZIP. Exact retries reuse the saved expense.

- **December 12, 2026 - Studio's next five days (build322).** The ChicagoShots dashboard shows the connected Google calendar and dated Tasks for the next five Chicago dates. Each source has its own coverage and authority state, with access to the full Calendar.

- **December 12, 2026 - Record received payments from invoices (build321).** Record an already received amount and its optional receipt on the saved invoice. One scoped ledger write saves the payment and match after checking the balance. Exact retries acknowledge the same record.

- **December 12, 2026 - Edit saved invoice drafts (build320).** Correct unissued draft billing details, dates and prices in place. Exact retries preserve the invoice identity, stale edits require reloading, and saved payment matches protect currency and minimum total.

- **December 12, 2026 - Log completed work from the client (build319).** ChicagoShots owners and admins can record completed projects and the actual Chicago date from a saved client. Exact retries reuse the original project, and client history links to the verified result.

- **December 12, 2026 - Date-range Accounting ZIP (build318).** Workspace owners and admins can download scoped transactions, issued and linked invoices, and original saved receipt files in one ZIP. The default period runs from the first of the month through today in Chicago.

- **December 12, 2026 - Private receipt files (build317).** Accounting attaches PDF, JPEG, PNG, and WebP files to saved transactions. Workspace owners and administrators can retrieve the current receipt directly from the transaction, its matched invoice, or the linked ChicagoShots client history.

- **December 12, 2026 - Studio pilot trial usage (build310).** The private pilot report counts original intake submissions with approved reviews and handled follow-ups in fully observed trials. It reports coverage, deduplicates retries, and uses a distinct original and later UTC date for repeat use.

- **December 12, 2026 - Studio pilot brief setup (build309).** A newly verified pilot owner opens the existing intake settings after sign-in. The project brief preset starts paused. Form settings offer the share controls after verifying that intake and internal review are both enabled.

- **December 12, 2026 - Studio pilot signup (build308).** The public studio pilot leads to a Basic trial. Organization settings shows pilot signup counts and explicit setup requests to verified platform admins.

- **December 12, 2026 - Stripe webhook delivery.** The canonical app gateway forwards only the dedicated Stripe webhook POST to native signature verification, preserving its raw request body. The app registers raw capture before the webhook. Workspace owners and administrators can open Checkout or billing recovery after trial expiry. Verified payment events remain the authority for paid access.

- **December 12, 2026 - One-click Studio summary (build307).** AI summary flips the card and starts analysis. Reopening the same report reuses its result. If a report is refreshing when the card opens, analysis starts once the current report is ready.

- **December 12, 2026 - Studio summary recovery (build306).** Studio can bring up the existing guarded local AI listener on demand and uses a smaller prompt. It also rechecks the saved report and retries once when a connection revision changes during analysis.

- **December 12, 2026 - Studio social card motion and report analysis (build305).** Channel cards pulse during a verified sync or after a recent report and flip to an on-demand AI summary. Reduced-motion swaps are immediate. If local AI is unavailable, the card labels the result as report analysis.

- **December 12, 2026 - Studio report refresh (build304).** Studio pulls missing or stale reports from linked Metricool accounts on open. Refresh from Metricool requests a fresh report for each connected account and displays refresh failures alongside saved results.

- **December 12, 2026 - Studio becomes ChicagoShots Home (build303).** Studio combines saved Metricool trends, website performance, and workload counts. Campaign, media and publishing tools remain in Studio. The verified platform owner can still open the Command center from the menu.

- **December 12, 2026 - Black and red workspace and Google event editing (build302).** The PhantomForce and ChicagoShots workspaces use charcoal surfaces and red interaction accents. Calendar supports ordinary timed and all-day Google events with verified writes, retry-safe creates, and revision-checked edits.

- **December 12, 2026 - Calendar viewport and compact dock (build301).** The connected Calendar fits between the app bars in narrow and full windows. Long lists stay reachable in the agenda or day panel. The compact dock uses the workspace navy surface on all tabs and retains the active accent.

- **December 12, 2026 - Live Google calendar (build300).** ChicagoShots opens directly to its selected Google calendar and dated Tasks. It refreshes the visible month automatically and keeps Google setup and phone alerts behind a sync indicator.

- **December 12, 2026 - Google sign-in recovery (build299).** Calendar accepts Google's equivalent email scope. An interrupted authorization can open a fresh Google sign-in with the saved client and exact permissions, and successful sign-in updates the to-do list.

- **December 12, 2026 - Google Tasks setup (build298).** Calendar shows an in-place error when Google application credentials cannot be saved, retains the public client ID for retry, and offers Google Tasks approval directly after a confirmed save.

- **December 12, 2026 - ChicagoShots To-do (build297).** Calendar shows incomplete Google Tasks due today through five days out, with source-backed SF/LF counts. The existing account owner explicitly adds read-only Tasks access. A daily Chicago-time refresh and optional per-device count-only phone alerts use the saved workspace authorization.

- **December 11, 2026 - Workspace connection prompts (build296).** ChicagoShots Analytics defaults to Metricool and honors new source choices. Social Accounts loads Metricool first and offers direct provider controls on demand. Connections keeps configured services visible and puts provider discovery behind an explicit choice. Direct analytics distinguishes status checks from provider sign-in. Provider grants remain scoped to their existing workflows.

- **December 9, 2026 - ChicagoShots Studio Metricool (build295).** Studio opens Metricool scheduling and links to the authoritative Social Accounts view. Social Accounts shows which networks the adapter reads alongside the selected brand inventory.

- **December 9, 2026 - ChicagoShots Metricool (build294).** Social Accounts leads with the selected Metricool brand and its verified network inventory. Publish, Planner, and Media Lab asset handoffs open the Metricool composer. Separate direct connections and provider permissions stay visible for the workflows that use them.

- **December 9, 2026 - ChicagoShots visual workspace (build293).** Gear has scoped category counts and a duplicate-safe import preview. Analytics leads with account charts. Media Lab, Deliverables and Source files show saved assets. Website displays ChicagoShots traffic. Channel settings is under Connections. Templates can draft an email locally and queue a reviewed CRM message. See `docs/quality/CHICAGOSHOTS_VISUAL_WORKSPACE_20261209.md` for provider dependencies.

- **December 9, 2026 - ChicagoShots operating workspace (build292).** Week-over-week Metricool reporting, exact website requests in Inbox, read-only NexProspex contacts and Studio production evidence, a staff month calendar with native Google connection, and ledger-backed cash flow, invoices and PhantomBot review. Original Studio records are retained. Google Calendar still requires its workspace authorization.

- **December 9, 2026 - Internal client-request desk (build291).** December 8 owner clarification: PhantomForce is staff analytics and client interaction, not a client booking portal. Client forms remain on ChicagoShots. Mount the dedicated internal request desk instead of the form builder, remove duplicate setup from Calendar, retire generic booking navigation, and retain original briefs, manual AI analysis, exact internal stages/project links and read-only quote/calendar/history evidence. See `docs/quality/INTERNAL_REQUEST_BOUNDARY_20261208.md`. Do not restore the superseded client-form editor or consultation prompts to the primary PF workflow.

- **December 7, 2026 - Whole-workspace followthrough (build290).** Awaited lazy render/recovery and navigation continuity; real Files/media/invoice source visibility and paging; scoped retained editors; bounded Content Hub recovery; business-aware explicit website drafts; exact template acknowledgement and source-linked project production handoff; evidence-based repository/runtime/store states. See `docs/quality/WORKSPACE_COMPLETENESS_20261207.md` and `WORKSPACE_AUDIT_20261207.md`. Hidden loopback/native-store verification uses synthetic records only. Provider/Calendar/merchant/AI credentials remain separate actual setup. Never seed fake business records or claim all integrations active.
- **2026-12-07 - Custom project bookings and verified calendar:** build
  `phantom-live-20261207-289` replaces the rejected call UI with one editable
  project form and immutable original briefs in Bookings, Calendar and Inbox.
  Advisory AI, draft rates/30% deposit and source-bound quotes are composed
  with separate full-project native Google reservations. Booked requires a
  current verified provider receipt through publication; a date request is not
  a reservation. Calendar app/consent, tenant AI credentials and merchant
  activation remain separate. Automatic AI and deposit collection are off.
  Retain all prior journals, editors, current authority and exact retry receipts.
  See `docs/quality/CHICAGOSHOTS_PROJECT_BOOKING_20261207.md`.
- **2026-12-06 - ChicagoShots quick calls:** build
  `phantom-live-20261206-288` adds durable preferred-time requests to Bookings
  and Calendar, plus opt-in native Google availability and verified appointment
  receipts. A requested time is not a reservation. The Google application and
  owner grant remain separate from deployment and from ChatGPT Calendar. Keep
  exact retries, pending unknown outcomes, native authority and existing shoot
  plans. See `docs/quality/CHICAGOSHOTS_QUICK_BOOKING_20261206.md`.
- **2026-12-05 - Acknowledged CRM and daily saved work:** build
  `phantom-live-20261205-287` keeps failed CRM edits retryable, adds current
  ordinary task done/reopen controls, and opens exact AI-created tasks in
  permitted Work planner or Studio assistant Activity. Task creation is not
  completion; current identity, revisions and original retry receipts are
  retained. Exact release-base reader/writer compatibility is tested. See
  `docs/quality/DAILY_OPERATIONS_20261205.md`.
- **2026-12-05 - Publishing gateway privacy:** build
  `phantom-live-20261205-286` preserves publisher no-referrer/no-store headers
  through gateway success, denial and transport errors. All build285 draft,
  publisher and media backend behavior remains intact. See
  `docs/quality/METRICOOL_MULTI_PLATFORM_DRAFTS_20261205.md`.
- **2026-12-05 - Multi-platform content drafts:** build
  `phantom-live-20261205-285` adds real saved shared/per-network compositions,
  exact originals and separate explicit Metricool publishing consent/review.
  Existing analytics remains read-only; native Publish and all editors stay.
  No real authorization/post was performed. Retain the compatible delivery
  backend while approved remote jobs may need it. See
  `docs/quality/METRICOOL_MULTI_PLATFORM_DRAFTS_20261205.md`.
- **2026-12-04 - Employee admission and available analytics:** build
  `phantom-live-20261204-284` exposes scoped one-time invitation links, handles
  signed-in account links, and protects existing roles/last owners atomically.
  Analytics headlines show the latest available dated value while keeping gaps;
  signed YouTube view corrections are retained. No schema/store/ops/dependency
  changes. See `docs/quality/EMPLOYEE_ANALYTICS_READINESS_20261204.md`.
- **2026-12-04 - Operator readiness and retained media usability:** build
  `phantom-live-20261204-283` makes AI status evidence-based and scoped, pins
  organization actions to the selected business, and simplifies Deliverables
  and photo controls while retaining every action. No backend, provider grant,
  private-data format or dependency changes. See
  `docs/quality/OPERATOR_READINESS_20261204.md`.
- **2026-12-04 - Video intelligence and retained editors:** build
  `phantom-live-20261204-282` adds request-local scoped video reports, a searchable
  per-video analytics library, the restored Deliverables media tab and an honest
  actual-file Metricool handoff. Both editors are retained and easier to use.
  Empty provider results are not zero or a complete inventory; transfer packages
  are not uploads. See `docs/quality/VIDEO_INTELLIGENCE_20261204.md`.
- **2026-12-03 - Enterprise operating workspace:** build
  `phantom-live-20261203-281` unifies permitted navigation, production
  worklists and selected record details, the scoped AI execution/review queue,
  and the normal ChicagoShots entry to connected Metricool graphs. Setup stays
  secondary; original owner tools, explicit internal approvals, source dates
  and current private authority remain intact. Local ready agents do not count
  as running actions. No paid service, external send or data migration. See
  `docs/quality/ENTERPRISE_WORKSPACE_20261203.md`.
- **2026-12-03 - Graphed social performance:** build
  `phantom-live-20261203-280` opens Metricool on dated network charts and
  concise values. Source/connection management stays secondary. Missing
  account data hydrates once without polling or new consent; gaps and single
  observations remain truthful. Backend/custody are unchanged. See
  `docs/quality/METRICOOL_ANALYTICS_20261203.md`.
- **2026-12-03 - All connected Metricool accounts:** build
  `phantom-live-20261203-279` shows connected network cards together, retains
  separate reports and offers explicit inventory-first Refresh all. Existing
  native grants and current authority stay intact. Expanded encrypted state
  requires the latest backend; UI backout must keep that compatible custody.
  See `docs/quality/METRICOOL_ANALYTICS_20261203.md`.
- **2026-12-03 - ChicagoShots Metricool analytics client:** build
  `phantom-live-20261203-278` adds a private, owner-operated read-only official
  MCP connection and reports in Analytics. The owner wants analytics to feed
  PhantomForce, not content creation. Current native DB authority, separate
  provider consent, explicit brand selection, encryption and lease fences remain
  required. No paid REST client, polling, posting or copied ChatGPT grant.
  See `docs/quality/METRICOOL_ANALYTICS_20261203.md`; native activation is separate
  from installation and synthetic verification.
- **2026-12-02 - published custom-record Analytics:** build
  `phantom-live-20261202-277` links visible published record types to active/
  archived snapshots and genuine UTC creation counts. Exact object lineage,
  current role/session and private source fences remain required; no record
  contents, automatic private labels or provider grants enter shared metadata.
  A fresh old/new persisted-state rehearsal preserves links and rollback-era
  edits without data restore. See `docs/quality/CUSTOM_RECORD_ANALYTICS_20261202.md`
  and the shared vault for release evidence and actual activation limits.
- **2026-12-02 - portable native updater verification:** fixed public-source
  hashing uses .NET instead of optional host command discovery. Real native
  Git/PS5/PS7 regressions replace the successful hash mock. The checkpoint
  controller permits one fresh-source retry only after a failed launcher has
  actually exited and exact clean main remains. See the M26 follow-up in
  `docs/quality/RELEASE_CHECKPOINTS_20261202.md`; keep the prepared backout ready.
- **2026-12-02 - source-coherent updater follow-up:** a parsed updater must
  match its locked source/HEAD and verified helper API before helper execution
  or service changes. Stale invocations preserve the prior manifest and defer.
  Fresh code-only C/R/C2 checkpoints retain all current private data and the
  unchanged build276 application. See the M25 follow-up in
  `docs/quality/RELEASE_CHECKPOINTS_20261202.md` and the shared vault receipts.
- **2026-12-02 - prepared deployment tooling checkpoint:** an ops-only prepared
  C/R/C2 chain restores the exact compatible M23 baseline and returns to the
  candidate without restoring private data. Sync reports success only after
  bounded actual source/API verification. No application files or build276
  cache tokens change. See `docs/quality/RELEASE_CHECKPOINTS_20261202.md`; exact
  prepared hashes and live phase receipts belong in the shared process vault.
  Genuine account activation and incoming work remain separate evidence.
- **2026-12-02 - close the daily work loop:** build
  `phantom-live-20261202-276` adds revision-bound manager-recorded handled/reopen
  commands, retained receipts, actual pending-work priority and scoped exact-row
  navigation. Internal workflows Analytics uses canonical UTC event dates and
  explicit partial coverage. Review, task status and external delivery remain
  separate. See `docs/quality/DAILY_WORK_LOOP_20261202.md` for current-authority,
  privacy, crash-preservation and incompatible-downgrade limits. Real owner
  activation, accounts and activity are separate from fixture verification.
- **2026-12-02 - internal hosted intake follow-up:** build
  `phantom-live-20261202-274` adds explicit manager Enable, exact new-submission
  boundaries, durable tasks and protected internal review receipts across
  Overview, Channels and Automation. Browser plans remain preparation only;
  review does not complete follow-up or send anything. Current authority,
  original-source fences and authenticated scoped crash recovery are required.
  See `docs/quality/INTERNAL_INTAKE_WORKFLOWS_20261202.md` for verification and
  incompatible-downgrade/uncorrelated-lock limits. Real activation and activity
  remain separate from setup and synthetic verification.
- **2026-12-02 - independent generic social accounts:** build
  `phantom-live-20261202-273` supports sixteen TikTok/X/LinkedIn/Pinterest
  accounts per workspace/provider with exact account controls, explicit LinkedIn
  organization selection, stable Pinterest identity and isolated analytics.
  Controlled v3 custody migration preserves original grants and recovery.
  See `docs/quality/MULTIPLE_SOCIAL_ACCOUNTS_20261202.md`; real consent and
  activity remain separate from setup and synthetic verification.
- **Multiple dedicated Gmail mailboxes (2026-12-02)** - build
  `phantom-live-20261202-272` supports sixteen independent records, exact
  per-account actions, bounded retry identity, private final-response fences and
  partial Inbox coverage. Authenticated quiescent migration preserves legacy
  custody and recovery without token/code replay. See
  `docs/quality/MULTIPLE_GMAIL_MAILBOXES_20261202.md`. Real owner/provider consent
  and installed-account inventory remain separate from fixture validation.
- **Daily workspace setup journey (2026-12-02)** - build
  `phantom-live-20261202-271` adds scoped Overview status and one next action,
  preserving saved work, drafts and private account boundaries. Exact provider
  cards, Gmail settings and the Website region receive explicit, transient
  navigation focus. The view never starts consent or sync. Fixture verification
  does not establish real provider activation; owner sign-in, brand identity
  confirmation and actual consent/installation remain separate. See
  `docs/quality/WORKSPACE_DAILY_SETUP_20261202.md`; exact rollout evidence belongs
  in the shared process vault.
- **Factual per-workspace channel status (2026-11-30)** - build
  `phantom-live-20261130-270` replaces static verification badges with scoped
  saved-metadata status for native Gmail/YouTube/Facebook/Instagram and generic
  TikTok/X/LinkedIn/Pinterest. Visible accounts, setup, readable features,
  attention peers, unfinished/expired/recovery attempts and actual sync dates
  remain distinct. GET-only refresh preserves website/intake editors and
  clears/fences stale scope/source responses without provider sync. Inbox
  readiness never establishes received activity. Full release runner passes
  107/107 groups on unchanged product and verification source. Real account
  authorization and site installation remain separate. See
  `docs/quality/WORKSPACE_CHANNEL_STATUS_20261130.md` and the shared vault
  rollout receipt for exact commit/live verification and limitations.

- **Workspace website signals and installation lineage (2026-11-30)** - build
  `phantom-live-20261130-269` adds independent Channels installation setup,
  sparse browser-reported page-view/contact-open counts, hosted contact links
  and immutable per-workspace Analytics references. New installations start
  paused; code rotation preserves history and resets current-code receipt state.
  Exact Origin/public route boundaries, current DB authority, final response
  fences and bounded physical retention preserve private data. The base release
  passes105/105 groups; its later proxy privacy-header correction passes focused
  actual HTTP/static gateway checks. Real site installation/provider acceptance
  remain separate. See `docs/quality/WORKSPACE_WEBSITE_SIGNALS_20261130.md`;
  exact rollout evidence is maintained in the shared process vault.

- **Workspace social sign-in and legacy credential custody (2026-11-30)** - build
  `phantom-live-20261130-268` adds independent AES/DPAPI custody and controlled
  quiescent import, original-login/workspace/app one-use generic callbacks,
  bounded provider reads and connection-bound analytics history. Native Facebook,
  Instagram and YouTube flows remain separate. Paused legacy publishing does
  not disable the independent executor or permit native-target fallback.
  Combined validation covers all103 critical groups on unchanged product source.
  Real provider acceptance remains separate. See
  `docs/quality/LEGACY_SOCIAL_CUSTODY_20261130.md`; actual rollout receipts are
  maintained in the shared process vault.

- **Native Instagram professional workspace connections (2026-11-30)** - build
  `phantom-live-20261130-267` adds separate professional-account consent,
  original verified USER-token custody, encrypted comments/replies and triage,
  observed media likes and exact-range Insights, request-local Inbox/Analytics
  projections and final authority guards. Bounded scans expose verified partial
  results without deleting unseen notes or restoring invalidated bodies.
  Signed privacy callbacks cover installed records and accepted peer candidates.
  Forward webhook setup remains attention pending a consistent provider contract;
  approved bounded polling is separate. Full release gate passes100/100.
  Real app/account acceptance remains separate. See
  `docs/quality/NATIVE_INSTAGRAM_PROFESSIONAL_20261130.md`.
- **Verified Facebook post reaction snapshots (2026-11-30)** - build
  `phantom-live-20261130-266` adds independent per-post reaction and Like/Care
  snapshots, observation/expiry integrity, encrypted bounded caches, private
  saved-post views and typed Analytics links. Fresh explicit consent establishes
  a distinct capability; broad old grants and generic verification cannot upgrade
  it. Endpoint denial stays blocked until actual proof or fresh consent. Exact
  source resolution works beyond the bounded picker and preserves independent
  sources. Full release gate passes 98/98; real app/account acceptance remains
  separate. See `docs/quality/FACEBOOK_POST_REACTIONS_20261130.md`.
- **Native Facebook Pages and final private response guards (2026-11-29)** - build
  `phantom-live-20261129-265` adds private Meta app setup, real OAuth and Page
  selection, encrypted comments/metrics/triage, opt-in recurring verification,
  explicit member sharing, signed privacy callbacks and controlled startup
  recovery. Final source guards prevent late role changes or disconnects from
  exposing cached Facebook, YouTube or hosted-intake data. Full release gate
  passes 98/98. No actual app registration, account consent or provider feed is
  established by synthetic fixtures. See
  `docs/quality/NATIVE_FACEBOOK_PAGES_20261129.md`.
- **Usable custom workspace records and website analytics (2026-11-29)** - build
  `phantom-live-20261129-264` adds typed private Records, categories, explicit
  conflict review, archive/restore and authorized dashboard counts. Shared
  definition/record CAS, server lineage and final publication fences preserve
  data and permissions; cosmetic edits cannot activate legacy record types.
  Studio distinguishes workspace definition authority from platform cosmetics.
  ChicagoShots browser signals link into shared Analytics with sparse dates
  and partial coverage. No real provider grant or feed is implied. See
  `docs/quality/CUSTOM_WORKSPACE_RECORDS_20261129.md`.
- **Native Meta custody foundation (2026-11-29)** - app build remains
  `phantom-live-20261129-263`. Internal Meta-only consumed-state and verified
  app/principal/asset proofs install encrypted revisioned grants through the
  app gate. Typed pending recovery, final-return authority and tenant-local
  retirement preserve peers. Synthetic checks passed 87+24+11 with strict TS.
  No runtime, route, account, feed, webhook or publication is activated. See
  `docs/quality/NATIVE_META_FOUNDATION_20261129.md`.
- **Private workspace intake and effective customization (2026-11-29)** - build
  `phantom-live-20261129-263` adds hosted private question/review/concern forms
  for authorized workspaces, paused creation, content-bound retry receipts and
  canonical Inbox triage with separate fixed submission analytics. Existing
  published brand names, labels/order, fonts and surfaces apply after profile
  defaults. Failed switches restore only the original tenant/login; Studio
  drafts and protected utility access remain isolated. No external account
  grant, website mapping, message or testimonial publication is implied. See
  `docs/quality/WORKSPACE_INTAKE_CUSTOMIZATION_20261129.md`.
- **Native YouTube workspace connections (2026-11-29)** - build
  `phantom-live-20261129-262` adds independent multi-channel connections, actual
  OAuth/refresh/channel verification, bounded recurring verification and expiry,
  joint Gmail/YouTube registry coverage and typed startup recovery. Native comments
  and analytics stay in indexed encrypted caches; unified views use authorized
  request-local projections. Existing Gmail and other provider cards remain.
  The full release gate passed 90/90; configuration defaults off and no real
  account grant or provider feed was established by fixtures. See
  `docs/quality/NATIVE_YOUTUBE_CONNECTIONS_20261129.md`.
- **Native Google registry lifecycle (2026-11-29)** - server changes retain
  app build `phantom-live-20261129-261`. Connection and attempt metadata is indexed
  before publication. Exact-instance cleanup, verified legacy metadata adoption,
  bounded maintenance and stale-safe coverage invalidation preserve newer account
  data; ambiguous uninstalled grants retain a repair barrier. Deterministic slot
  pending recovery requires startup quiescence. Standalone YouTube refresh proofs
  bind actual refreshed subject/channel, but native YouTube activation remains
  pending. See `docs/quality/NATIVE_GOOGLE_REGISTRY_20261129.md`.
- **Verified Google authorization and indexed retirement (2026-11-29)** -
  server changes retain app build `phantom-live-20261129-261`. Fresh Gmail and
  YouTube authorizations use server nonces and sealed consumed-state exchange
  receipts; active legacy reconnects preserve accepted mail and delegates. Typed
  retirement removes known empty leaves and raw indexed locators, preserves active
  peers and shared-action authority, and keeps unknown revocations behind a
  project repair barrier. Existing bounded maintenance advances cleanup; runtime
  registry cleanup and real provider acceptance remain YouTube activation gates.
  No real grant or feed is established by fixtures. See
  `docs/quality/GOOGLE_AUTHORIZATION_RETIREMENT_20261129.md`.
- **Shared workspace analytics and native Google data (2026-11-29)** - build
  `phantom-live-20261129-261` adds durable custom analytics with reviewed browser
  imports, tenant/member isolation, dated snapshots and typed stored-record links.
  Bounded native Windows writer discovery replaces hanging WMI inventory while
  preserving controlled startup recovery. Native YouTube transports, independent
  channel token contexts, encrypted staging/metrics and shared Gmail/YouTube
  lifecycle are tested components; account/feed activation remains off pending
  runtime/UI, retention-policy review and real provider acceptance. No real social
  account grant or feed was established by fixtures. See
  `docs/quality/SHARED_ANALYTICS_GOOGLE_DATA_20261129.md`.
- **Native workspace Gmail connection (2026-11-29)** - build
  `phantom-live-20261129-260` adds authenticated workspace mailbox APIs,
  a private popup relay, authorized mail in All activity, read-only triage,
  owner-only encrypted Google app setup and opt-in recurring sync. Controlled
  startup recovery preserves unknown data and pauses Gmail when writer coverage
  cannot be established. Missing app configuration or account grants never
  count as connected. No real Google account was granted or imported by the
  fixtures. See `docs/quality/NATIVE_GMAIL_CONNECTION_20261129.md`.
- **Encrypted mailbox sync and Google lifecycle (2026-11-29)** - server-only
  components now compose resumable Gmail batches, encrypted cache/triage/cursors,
  canonical encrypted mailbox ACLs, fresh role checks and live project gates.
  The lifecycle journal indexes real stores, fences pending OAuth callbacks,
  isolates principals and supports bounded complete local purge plus explicit
  remote outcomes. No native routes, provider grants or account feeds are activated.
  App build remains `phantom-live-20261129-259`. See
  `docs/quality/MAILBOX_SYNC_20261129.md` for verification and activation requirements.
- **Native Google connection foundation (2026-11-29)** - server-only internal
  components add encrypted principal/project/client credentials, explicit brand
  bindings, one-time encrypted OAuth state/PKCE, Google identity verification,
  code exchange/refresh transport and a bounded read-only Gmail reader. No
  account is connected by these helpers and no routes or feeds are activated.
  App assets retain build `phantom-live-20261129-259`. Before activation, complete
  encrypted mailbox caching/visibility, resumable staging and project-wide
  revocation concurrency. See `docs/quality/GOOGLE_CONNECTION_FOUNDATION_20261129.md`.
- **Private website feedback and static containment (2026-11-29)** - build
  `phantom-live-20261129-259` connects ChicagoShots feedback to its private Inbox,
  retaining optional quote permission, retry-safe receipts and email/copy fallback.
  Static serving is limited to intended public roots/files and validates actual
  resolved targets after fallback; private server data cannot be streamed through
  public-looking paths or junctions. Preserve the sync-manifest and game mod
  metadata exceptions. See `docs/quality/PRIVATE_FEEDBACK_20261129.md` for focused
  verification and remaining provider work. No production feedback test was sent.
- **Multi-workspace operations inbox (2026-11-29)** - build
  `phantom-live-20261129-258` adds Hot Flash Docs and Gridiron Queens profiles,
  a durable tenant-scoped Inbox with custom categories and triage, and real
  ChicagoShots inquiry/verified reply projections. Source capabilities stay
  explicit; a saved authorization is not proof of a mailbox or comments feed.
  The bounded YouTube reader is tested but production activation defaults off
  pending complete account identity and Google project-grant revocation handling.
  Retention expiry, source cleanup and an hourly sweep cover cached comments.
  See `docs/quality/COMMAND_HUB_20261129.md` for verification and remaining work.
  The owner explicitly started a new ongoing goal; this does not revive the
  expired July evolution schedule or the retired Occasionally Odd workspace.
- **Business metric integrity (2026-11-07)** — build `phantom-live-20261107-253` separates unavailable social values from measured zero, retains views/likes/periods, and removes preset product traffic and price-as-revenue reporting. Current connector status qualifies live labels; cached values remain saved reports when a connection is unavailable. See docs/quality/SOCIAL_METRIC_INTEGRITY_20261107.md for release evidence and deployment checks. No live account connection or collected cash is implied.
- **Website inquiries and revenue evidence (2026-11-06)** — build 252 routes Occasionally Odd storefront requests into its existing workroom as draft requests, never paid orders. Finance distinguishes recorded inflow from verified customer revenue. New social authorizations default to the working app callback while preserving registered overrides. See docs/quality/REVENUE_INTAKE_20261106.md for verification and deployment status.
- **Script-informed gathering and formations (2026-11-06)** — Phantom Empires
  2.1.0, build `phantom-live-20261106-250`. Independently adapts the studied
  resource-assignment and formation behavior to our actual simulation. Mills,
  lumber/mining camps, correct cargo deposits, depletion retargeting and
  direction-aware centered army orders are playable. Private extracted source
  remains local. See `docs/quality/EMPIRES_SCRIPT_APPLICATION_20261106.md`.
- **Phantom Empires 3D (2026-11-06)** — game 2.0.0, app build
  `phantom-live-20261106-249`. Original WebGL medieval battlefield extends the
  existing standalone RTS simulation with batched scenery, animated units,
  mesh picking and compatibility rendering. Do not confuse it with fixed-lane
  Phantom Ages or claim recovered AoE IV engine code. See
  `docs/quality/PHANTOM_EMPIRES_3D_20261106.md` for REA evidence and scope.
- **Business desks and daily priorities (2026-11-05)** — build
  `phantom-live-20261105-248`. The existing owner command center opens the
  selected company’s project desk, studio desk or workroom. Count-backed focus
  controls prioritize overdue work, today, reviews and missing dates; fulfillment
  includes ready shipments. Existing owner tools and business scopes remain.
  See `docs/quality/BUSINESS_DESKS_20261105.md` for checks and rollback.
- **REA-assisted production decisions (2026-10-27)** — build
  `phantom-live-20261027-247`. Print lab extends the existing Occasionally Odd
  feed with automatic slice-change comparisons, output/compatibility warnings,
  material-versus-time tradeoffs and recipe resource ceilings. Title matches
  never establish equivalent products or justify automatic ranking. Local REA
  evidence informed the design; no new provider or service was added. See
  `docs/quality/REA_PRINT_LAB_20261027.md` for evidence, limits and undo.
- **Print-to-quote and measured outcomes (2026-10-27)** — build
  `phantom-live-20261027-246`. Occasionally Odd adds reusable recipes, frozen
  quantity quotes, named printer capacity, finishing timers, measured actuals
  and a ten-job scorecard. The owner confirmed P2S/P1S at24h/day and finishing
  at2h/day. Read-only encrypted LAN pairing requires normal printer credentials;
  never infer completion from a prepared file. See `docs/quality/PRINT_TO_QUOTE_20261027.md`.
- **Bambu Studio print intelligence (2026-10-26)** — build
  `phantom-live-20261026-245`. Occasionally Odd Production/Finance retain sliced
  Bambu send packages automatically, preserve distinct observations and reuse
  shop rates/product mappings for cost and local/custom pricing scenarios.
  Prepared files never imply completed prints or market demand. See
  `docs/quality/BAMBU_PRINT_FEED_20261026.md` for coverage, tests and undo.
- **Focused business picker and feature restoration (2026-10-26)** — build
  `phantom-live-20261026-244`. The owner's everyday picker prioritizes the real
  businesses; other authorized organizations remain searchable in management.
  Production Core diagnostics are reachable in Developer, Prompt Library is in
  the tools menu, and malformed auth responses no longer show boolean errors
  or create partial sessions. Existing business scopes and customer access are
  preserved. See `docs/quality/WORKSPACE_DIRECTORY_FEATURES_20261026.md`.
- **Customer and admin sign-in on the same app (2026-10-26)** — build
  `phantom-live-20261026-243`. The canonical app visibly offers Customer sign-in
  and Admin sign-in. Workspaces and accounts provides the same admin entry from
  a customer session; verified owners can open the admin console directly.
  Existing password, 2FA and server capabilities remain authoritative. See
  `docs/quality/DUAL_ACCOUNT_ACCESS_20261026.md` for verification and undo.
- **Complete owner console on the app domain (2026-10-26)** — build
  `phantom-live-20261026-242`. Restores the original owner command-center home
  and all permitted admin extras across business selections. The Menu includes
  Workforce and all business routes; focused business overviews and automatic
  print analysis remain available. Customer roles and tenant boundaries remain
  authoritative. Existing alternate API launch paths verify contracts. See
  `docs/quality/OWNER_CONSOLE_RESTORE_20261026.md` for evidence and undo.
- **Unified app and automatic print brief (2026-10-26)** — build
  `phantom-live-20261026-241`. Verified owners and customers use
  `app.phantomforce.online`; existing server roles and actual organization rows
  govern access and switching. Print file/folder selection produces a sourced
  brief without cost-form setup. Background updates and duplicate routing no
  longer erase active drafts or selected analysis. See
  `docs/quality/UNIFIED_APP_SMART_PRINT_20261026.md` for evidence and boundaries.
- **Runtime contract verification and lighter workspace entry (2026-10-26)** —
  build `phantom-live-20261026-240`. Hermes now verifies/contracts-builds the
  current checkout before replacing its listener; health and the source doctor
  compare the verified contract fingerprint. Workspace dialog styles load on
  demand and its controller code lives outside the main shell. See
  `docs/quality/WORKFLOW_RELIABILITY_20261026.md` for evidence and remaining work.
- **Workspace access recovery (2026-10-26)** — build `phantom-live-20261026-239`.
  An enabled workspace panel explains single-customer scope, lists authorized
  businesses, refreshes access and offers account/owner entry points. The local
  print tool is accessible without switching. Catalogs are cleared at signout;
  customer profiles never grant operator access. See
  `docs/quality/WORKSPACE_ACCESS_20261026.md` for browser evidence and limitations.
- **Print opportunities (2026-10-26)** — build `phantom-live-20261026-238`.
  Occasionally Odd Production and Finance now include local 3MF plate analysis,
  duplicate detection and editable cost/revenue thresholds. No uploads, printer
  actions or commerce writes. See `docs/quality/PRINT_OPPORTUNITY_20261026.md`
  for verification, the reproduced baseline CRM release-test failure and rollback.
- **Organization social accounts (2026-10-03)** — build
  `phantom-live-20261003-237`. Every business has one Social accounts destination
  in the existing top navigation. Analytics connection actions use that same
  flow. Provider status, explicit Meta Page selection, reconnect revisions and
  server-side disconnect are organization-scoped; handles do not authorize an
  account. Provider credentials stay in the owner-only setup form/server store.
  No live provider apps or social accounts were configured at release intake:
  actual provider setup and user authorization remain required. Social sign-in
  does not connect marketplace shops or enable a publishing executor. See
  `docs/quality/SOCIAL_ACCOUNTS_20261003.md` for verification and limitations.
- **Direct business workspace navigation (2026-10-02)** — build
  `phantom-live-20261002-236`. The owner rejected duplicate navigation,
  organization banners, slogan heroes and competing Clients/CRM destinations.
  Keep one top navigation surface with the business selector and compact saved
  logo (initials when no logo is configured). Business screens start with records
  and actions; overview prioritizes overdue work and production/order deadlines.
  ChicagoShots and PhantomForce have one CRM with lifecycle views, while
  Occasionally Odd has one Customers destination. Legacy CRM links remain valid.
  This correction is protected by the change-memory guard. Browser screenshot
  verification was blocked by the app's saved-permissions check; do not describe
  the earlier screenshots as verification of this revised layout.
- **Organization commerce and media workspaces (2026-10-02)** — application
  commit `59386f09d7`, build `phantom-live-20260927-235`. Both public app hosts
  serve the organization selector and new workspaces; the canonical G: UI/API
  deployment matches main. Production owner memberships were added for
  ChicagoShots and Occasionally Odd without moving existing data or changing
  existing roles. The existing `phantomforce-internal` organization is preserved.
  Release-critical passed 46/46, commerce and isolation checks passed, and public
  business APIs reject unauthenticated requests. Source doctor verified live
  build/commit/root and 495 change-memory checks, but strict mode reports existing
  stale sibling worktrees and a timed-out Windows process inventory. Browser
  verification was unavailable because saved browser permissions could not be
  verified. Marketplace adapters and printer telemetry are not connected.
- **Graphite action-first Overview and inbox setup (2026-09-18)** — removes the
  Earth/orbit decoration, exposes usable media/CRM metrics, keeps Activity
  expandable, and opens PhantomBot/Automations directly. Connections exposes
  inbox, sending, tracking, and reply-sync prerequisites without fake provider
  success. Scope-aware caches discard obsolete account responses. Shipping
  now validates and syncs the dedicated G: deployment and runs the entire
  critical suite. Unfinished engine edits were preserved in a named recovery
  stash and worktree; no database reset or outreach occurred. See
  `docs/quality/OVERVIEW_REDESIGN_20260918.md` for evidence and release limits.
- **Explicit Phantom Engine edit target (2026-09-04)** — the Engine no longer
  silently chooses a catalog item. It opens behind a blocking select/create gate,
  keeps the command composer hidden until a game is chosen, and then pins the
  selected game, runtime, and development folder above every command with visible
  Change Game/Add Game actions. Change Game clears the former edit target before
  returning to selection, preventing accidental commands against the last game.
  Native hidden-WebView proof and catalog coverage
  live under `G:\\Codex\\artifacts\\phantom-engine\\2026-09-04`.
- **AI-first Phantom Engine and G: migration repair (2026-09-04)** — core
  commit `f9f24db5` implements a top-right Play/Engine switch, plain-language
  commands, scoped background Codex execution, existing provider planning,
  cancellation, and durable evidence of real edits/commands. The installed
  0.3.10 app completed an isolated real edit against the G: live backend and
  independently passed its test, with hidden native screenshots inspected.
  0.3.11 adds migrated catalog discovery and a read-only real-catalog smoke.
  Launcher backups and proof are under `G:\Codex\rollbacks\phantomplay` and
  `G:\Codex\artifacts\phantom-engine`. The strict source doctor still reports
  missing login-task coverage: Windows denied modifying the existing task;
  its helper path and the existing five-minute watchdog were repaired. Do not
  claim that startup gate passed or that this is a complete Unreal replacement.
- **PhantomBot Hermes live execution stream (2026-08-26)** — browser build
  `phantom-live-20260822-196`. Ordinary signed-in PhantomBot conversation now
  consumes Hermes' native session event stream instead of waiting on one
  buffered answer. The shared web/desktop UI paints answer deltas, current
  stage, elapsed time, and sanitized reasoning/tool activity; Stop aborts the
  browser request, closes the server proxy, and interrupts the upstream Hermes
  run while preserving a truthful partial answer. The server strips tool
  arguments, hidden reasoning, private runtime fields, and cross-chunk secret
  shapes before events reach the browser, while retaining the authenticated
  buffered Hermes route as a compatibility fallback. Release-critical passed
  40/40, responsive Chrome passed 126/126 across 21 workspaces and six
  viewports, PhantomBot desktop passed 17/17, change-memory passed 432 checks,
  and focused stream tests proved GLM 5.3 locking, eight event states,
  argument/reasoning redaction, split-secret protection, and cancellation.
- **PhantomBot live Hermes brain + GLM 5.3 parity (2026-08-26)** — browser
  build `phantom-live-20260822-195`. Ordinary PhantomBot conversation now runs
  through the real Hermes backend instead of the disconnected legacy browser
  lane, while governed engineering keeps its existing Hermes ACP workflow.
  The shared web/desktop model picker force-refreshes authenticated Hermes
  providers, exposes GLM 5.3, preserves a stable task session, confirms explicit
  provider/model locks, and displays live provider, tool, and skill truth in the
  brain mesh and Connections center. A real Hermes 0.20.4 request completed on
  `z-ai/glm-5.3` with 37 tools and 98 skills visible; secrets remained server-side.
  Release-critical passed 40/40, change-memory passed 432 checks, focused Hermes,
  AI-runtime, intent, chat-quality, and desktop 17/17 gates passed, and the
  filesystem secret scan found zero verified or unverified findings.
- **Verified Next Move command center (2026-08-24)** — commit `4bf102e4`,
  browser build `phantom-live-20260822-194`. The owner heartbeat now ranks the
  single highest-value approval, blocker, or task from the server work graph;
  explains why it matters; shows the supporting receipt; and either completes
  the approved action or opens the exact workspace needed to unblock it. A
  clear queue reports `NO ACTION REQUIRED` from the same authoritative source.
  Release-critical passed 40/40, change-memory passed 425 checks, Vespergate
  passed 196/196, focused work-graph/UI tests passed, and phone/desktop Chrome
  visual QA found no overflow or clipping. Four unrelated Shadowbearer
  generated folders that had blocked the serve-only checkout were preserved in
  recovery stash `recovery/deployment-shadowbearer-v25r17-r20-before-4bf102e4`;
  the deployment, Hermes service, public build, and startup watchdog now agree
  on the canonical release.
- **PhantomPlay connection-status repair (2026-08-22)** — aligns the
  desktop connection-vault and live-model request windows with real OpenRouter
  validation time, refreshes saved connection state whenever Settings opens,
  and replaces stale unreachable-vault messages with the current verified
  provider status. Native tests pass 43/43, including timeout and stale-status
  regressions; packaging and installed-client verification are tracked in the
  release evidence for this change.
- **PhantomPlay 0.3.4 control center candidate (2026-08-21)** — keeps Play,
  Code, and Split available for Unreal and browser projects; adds native launch
  and side-by-side source workflows; and replaces the shallow settings panel
  with an app-wide green-and-black control center for secure OpenRouter vault
  setup, exact model/fallback routing, timeouts, workspace behavior, runtime
  origin, connection checks, and diagnostics. AI Apply now stays actionable,
  reports exact key, credit, permission, provider, timeout, API, project, file,
  and instruction failures, and can recover through an owner-selected fallback.
  Rust passed 41/41 tests and warning-free clippy; server typecheck, AI routing,
  shell contract, change-memory, bundle, and Windows identity gates passed. The
  verified 0.3.4 installer is ready; replacing an open 0.3.2 desktop process is
  intentionally left pending until PhantomPlay is closed.
- **PhantomStrike V19R1 Operation Nightglass candidate (2026-08-20)** —
  additive source and persistent-world upgrade on the verified V18R1 installed
  floor. PhantomStrike now has staged insertion, street advance, command-center
  breach, physical uplink, marina extraction, friendly squad presence, tactical
  enemy repositioning, a mission-aware HUD, upgraded route lighting, and 122
  reproducible V19 world actors. Unreal 5.8.1 Development and Shipping builds,
  the 4,818-package cook, production-world validation, IoStore archive, and a
  hidden packaged startup smoke pass succeeded. Candidate remains unpromoted;
  installed V18R1 was not touched while visual, real-input, and performance gates
  remain open.
- **Giant translucent PhantomBot presence (2026-08-19)** — browser build
  `phantom-live-20260819-172`. Removed the late desktop-parity regression that
  shrank PhantomBot to a 190px mascot. The shared web/desktop surface now renders
  a 430–680px translucent full-body apparition, with the workspace prompt layered
  over the character and responsive phone sizing from the same contract. The
  presence renderer now cycles deterministic painted welcome, present, point,
  laugh, thinking, speaking, success, warning, error, and paused gestures based
  on live state. Change-memory, Phantom presence, PhantomBot, command-surface,
  desktop 17/17, phone/desktop Chrome visual sweeps, and release-critical 32/32
  gates passed.
- **PhantomPlay V18R1 installed promotion (2026-08-19)** — exact user
  authorization `PROMOTE` replaced the installed V11R15 four-game set with the
  reviewed V18R1 Windows Shipping builds through an atomic, fail-closed promotion.
  Every installed launcher matches its reviewed SHA-256; all four installed games
  launched into real gameplay, generated fresh 1920 × 1080 captures, passed the
  4/4 flat/blank/prototype visual gate, and passed human frame review. PhantomPlay
  shell `0.3.2` launched against the V18R1 marker and its native contract passed
  34/34. The prior installed set is recoverable at
  `C:\Users\jorda\Documents\Codex\backups\phantomplay-unreal-v11r15-to-v18r1-20260819-065922\Windows`.
- **Phantom Rumble 3.0: Overdrive (2026-08-19)** — browser build
  `phantom-live-20260819-171`. Rebuilt held SMASH into a real keyboard, touch,
  and gamepad charge/release seam that arms four-impact WALLBREAKER ricochet
  physics across fences, floors, ceilings, and platforms. Added Overdrive,
  adaptive procedural music, layered combat SFX, hit-stop, camera punch,
  shockwaves, feathers, debris, arena scars, upgraded bot heavy attacks,
  responsive mobile controls, and custom chicken-ninja store artwork. The
  release-critical suite passed 32/32, visual gates passed phone and desktop,
  and the installed `PhantomPlay.exe` gate loaded `3.0.0-overdrive` and executed
  the live ricochet/VFX engine through the native security wrapper.
- **PhantomPlay Windows identity repair (2026-08-19)** — native shell `0.3.2`.
  Embedded the Phantom icon and PhantomForce version identity into the executable,
  added a dedicated Windows taskbar icon path, and branded the NSIS installer,
  uninstaller, desktop/Start shortcuts, and Windows Apps registration. The packaged
  and installed identity gates passed, 34 native shell tests passed, and a live
  installed-app capture verified the current 35-project library and Vespergate 3.1.
- **Unrestricted internal admin products (2026-08-19)** — commit `643a4d11`,
  browser build `phantom-live-20260819-170`. The authenticated platform admin
  now opens every available PhantomForce product and all ten AI workspaces on
  `admin.phantomforce.online` without checkout or fabricated purchase records.
  Customer ownership remains purchase-gated on `app.phantomforce.online`.
  Release-critical passed 32/32; live authenticated probes confirmed 15 admin
  library products, 10 runnable admin AI products, zero admin commerce controls,
  and zero unpurchased AI products for the customer account.
- **Vespergate 3.1 canonical recovery (2026-08-19)** — browser build
  `phantom-live-20260819-169`. Reunified the richer Aug 9 Vespergate branch with
  the later 3.0 systems so the illustrated pointed-hood bearer, asymmetric
  mantle, split cloak tails, profession-readable villagers, denser living-world
  art, expanded rooms, checkpoints, encounter objectives, bell sequences,
  mirror relays, and sanctums ship together with mastery, wayfinding, Vesper
  Sense, touch/gamepad controls, autosave migration, and portable saves. Added
  visual-profile and change-memory guards so a smaller legacy source cannot
  silently replace the canonical desktop/web build again. Vespergate world
  verification passed 196/196, the release-critical gate passed 32/32, phone and
  desktop gameplay/map captures passed, and the native PhantomPlay host launched
  3.1.0 with all 14 rooms.
- **PhantomPlay V18 recovery + Vespergate 3.0 (2026-08-19)** — product commits
  `f7a3c441` and `8eee40c5`, browser build `phantom-live-20260819-168`.
  Recovered the missing Unreal V13–V17 content and world passes, CubeTown
  Memorycraft V16 and Diorama Adventure V17, and PhantomPlay AI V18 provider
  routing. Four V18R1 Windows Shipping candidates package and pass 4/4 automated
  visual acceptance plus human screenshot review; the installed four-game set
  truthfully remains V11R15 until literal `PROMOTE` authorization. Vespergate 3.0
  adds touch play, persistent wayfinding, Vesper Sense, mastery, autosave/migration,
  and portable PhantomPlay state. Release-critical passed 32/32, responsive Chrome
  passed 66/66 across eleven surfaces and six viewports, and the strict history
  secret scan found 0 verified/unknown findings.
- **Atomic workspace transitions + recoverable PhantomHunter/AI routing (2026-08-18)** —
  product commit `79e4b371`, browser build `phantom-live-20260817-163`.
  Workspace routes now warm and await their complete style bundles, preserve the
  prior rendered page, and use a branded accessible transition so raw markup is
  never exposed during navigation. PhantomHunter follow-ups stay pinned to the
  server-returned organization, stale scan IDs self-heal, interrupted work
  becomes a durable actionable failure, local paths stay redacted, and Windows
  Git history uses the working TruffleHog URI. Smart PhantomBot reasoning now
  enforces provider budgets through ChatGPT Bridge, records real call truth, and
  treats user corrections as authoritative over assistant embellishment.
  Release-critical passed 31/31, responsive Chrome passed 60/60 plus a post-
  rebase PhantomPlay/PhantomStore 12-case sweep, database auth passed 57/57 and
  the 139-turn two-organization browser journey, CRM persistence passed 18/18,
  strict history scanning found 0 verified/unknown secrets, and the canonical
  source doctor confirmed commit/build/service alignment.
- **Future command shell material pass (2026-08-18)** — product commit
  `24e6f1ed`, browser build `phantom-live-20260817-162`. The desktop command
  rail is now one continuous glass surface instead of painting a rectangular
  block behind Search and Approvals. Active navigation, utility actions,
  account access, Menu, and the bottom system line use a consistent rounded
  instrument language; laptop widths switch utilities to icon-first density,
  while standard desktop keeps every primary division visible. Release-critical
  passed 31/31 and responsive Chrome passed 60/60 across ten surfaces and six
  viewports, including direct regression assertions for utility background,
  vertical inset, overlap, control radius, and primary-navigation visibility.
- **Unified PhantomBot workspace polish (2026-08-18)** — product release commit
  `903a518e`, browser build `phantom-live-20260817-161`. PhantomBot now uses one
  intent-adaptive composer with a real organization-wide model picker for
  automatic, local, Codex, Claude, ChatGPT Bridge, and OpenRouter runtimes;
  exposes truthful availability before selection; restores archived sessions;
  preserves attachments across retry; and adds modal focus containment and
  restoration across the session, context, model, and compact-navigation
  surfaces. The release-critical suite passed 31/31, responsive Chrome passed
  60/60, PhantomBot desktop passed 17/17, change memory passed 275 live checks,
  strict repository-history scanning found 0 verified/unknown secrets, and the
  canonical UI, Hermes, sync manifest, and public build all agree on this
  release.
- **PhantomPlay native studio + truthful AI/connect runtime (2026-08-17)** —
  product commit `423c88e1`, browser build `phantom-live-20260817-152`.
  PhantomPlay now ships the native Dioxus studio, Unreal/Unity/Panda3D project
  surfaces, production registries, discovery, AI-edit contracts, native mods,
  and four V11R15 Unreal Shipping candidates whose candidate and installed
  gameplay captures passed 4/4 visual gates. PhantomForce adds organization-
  scoped provider/model choice across auto, local, Codex, Claude, OpenRouter,
  and ChatGPT lanes, with saved organization choices powering standard member
  chat without granting platform-admin execution; one-click customer connection initiation; truthful runtime
  state; stronger conversational continuity; and a corrected mobile PhantomBot
  composer. Release-critical passed 31/31, responsive Chrome passed 60/60,
  database/auth passed 57 API checks plus the 139-turn two-organization browser
  journey, strict history scanning found 0 verified/unknown secrets, and the
  canonical UI/API health checks reported this commit. Installed PhantomPlay
  `0.3.0` and V11R15 have a recoverable backup at
  `C:\Users\jorda\Documents\Codex\backups\phantomplay-v11r15-20260817-145647`.
- **Confirmation exceptions + corrected membership (2026-07-19)** — server
  commit `e15d6dc5`, browser build `phantom-live-20260719-45` (the build was
  advanced by Jordan's preserved gold admin navigation commit). Phantom now
  resolves `everyone except`, `only`, and `neither/nor` as bounded tri-state
  confirmation sets; returns exact names, counts, and yes/no answers; applies
  person-level corrections and double negation; and clarifies missing rosters,
  unknown people, out-of-roster updates, and contradictions. The canonical
  187-request gate, 116-turn two-organization Chrome journey, strict live
  doctor, and 205 live guards passed with zero fallback or business leakage.
- **Isolated follow-ups + exact comparisons/events (2026-07-19)** — commit
  `5b9c713a`, browser build `phantom-live-20260718-44`. Vague transformations
  now carry only the immediately preceding topic instead of six unrelated
  turns; named quantities support winners, rankings, differences, ties,
  corrections, missing values, and unit checks; explicit timelines support
  before/after callbacks and repeated-event clarification. The canonical
  157-request gate, 90-turn two-organization Chrome journey, scheduled sync,
  and 201 live guards passed with zero fallback or business leakage.
- **Respectively mappings + named-entity undo (2026-07-19)** — server commit
  `315608de`, browser build remains `phantom-live-20260718-43`. Phantom now
  preserves ordered mappings for named, ordinal, and reverse callbacks, asks a
  useful question when list lengths conflict, and rolls back only the named
  person's property while retaining everyone else's accepted changes. The
  canonical 140-request gate, 73-turn two-organization Chrome journey,
  scheduled sync, and 197 live guards passed with zero fallback or business
  leakage.
- **Causal references + scoped rollback (2026-07-19)** — server commits
  `d12ce4ce` and `fcb62c8e`, browser build remains
  `phantom-live-20260718-43`. Phantom extracts explicit causes, follows
  reason-to-outcome callbacks, restores the newest structured base or only the
  requested fields, and keeps exact correction repair in the user's language.
  The canonical 130-request gate, 63-turn two-organization Chrome journey,
  scheduled sync, and 194 live guards passed with zero fallback or business
  leakage.
- **Exact multi-object references + correction chains (2026-07-19)** — server
  commit `5439ffe2`, browser build remains `phantom-live-20260718-43`. Phantom
  resolves explicit former/latter facts, moves and swaps actual numbered
  options, retains plural ownership, and preserves the newest values across
  chained corrections. The canonical 117-request gate, 50-turn
  two-organization Chrome journey, scheduled sync, and 190 live guards passed
  with zero fallback or business leakage.
- **Useful ambiguity + correction repair (2026-07-18)** — server commit
  `f1923f80`, browser build remains `phantom-live-20260718-43`. Phantom asks one
  concise clarification naming genuinely ambiguous people, ignores format words
  and older candidates when the current subject is explicit, and preserves a
  selected idea when borrowing another answer's tone. The canonical 105-request
  gate, 38-turn two-organization Chrome journey, scheduled sync, and 187 live
  guards passed with zero fallback or business leakage.
- **Bounded long-distance chat recall (2026-07-18)** — build
  `phantom-live-20260718-43`. The browser packs six newest temporary turns plus
  up to four turns from a named older thread, still capped at ten and scoped to
  the active organization. Exact corrected colors and codenames use an
  extractive context tool instead of model guessing. Chrome proves a corrected
  fact after nine unrelated subjects; the live-model gate covers 102 requests.
- **Relevant-thread conversational recall (2026-07-18)** — backend-only Cycle
  20 on app build `phantom-live-20260718-37`. Natural implicit follow-ups now
  inherit the current casual topic, and named returns retrieve the matching
  recent thread plus its correction instead of blindly packing the newest
  unrelated subject. Real-model coverage is 90 requests; the authenticated
  browser proof is 28 consecutive turns across two organizations.
- **Business-record organization isolation (2026-07-18)** — build
  `phantom-live-20260718-37`. CRM leads, proposals, approvals, assets,
  accounting transactions, and connector requests are proven separate across
  two legitimate database organizations. Server records ignore forged `ws`
  labels, nonmember tenant requests fail with 403, and reload cannot resurrect
  stale server-backed rows.
- **Authenticated organization context isolation (2026-07-18)** — build
  `phantom-live-20260718-34`. Database/customer sessions scope local memory and
  temporary chat to active `orgId`, switches clear stale visible transcripts,
  and a disposable-Postgres browser fixture proves two-way organization
  isolation, reload persistence, forged-switch rejection, and mobile/desktop
  rendering for a legitimate multi-organization user.
- **Real instant conversational brain (2026-07-18)** — build
  `phantom-live-20260718-29`. Smart-mode casual chat uses the localhost-only
  `qwen2.5:14b` lane with bounded temporary context, concise output, no business
  module leakage, and sub-second warm responses. Standard/deep work retains its
  existing role, approval, and provider controls. A hidden Windows logon task
  keeps Ollama available after restart.
- **Dedicated live checkout + tenant-backed revenue truth (2026-07-18)** — build
  `phantom-live-20260718-25`. CRM discovery refuses to invent contacts when no
  verified public-research adapter is connected; manual CRM records, proposal
  drafts, and workspace approvals persist by organization; Analytics restores the
  source-backed Managed Growth report. The live watchdog and scheduled sync use the
  clean deployment checkout. `npm run test:release-full` covers the 19-check product
  gate plus disposable-Postgres auth/tenant and Easy CRM suites.
- **Customer plan simulator + setup routing guard (2026-07-16)** — build
  `phantom-live-20260716-289`. Customer test accounts can switch public
  Free/Pro/Elite/Enterprise tiers from Settings → Plan & access, local customer
  auth returns real entitlement summaries, restricted nav items open the plan
  panel, and the empty setup CTA routes to Settings instead of Clients.
- **Org-owner social connections (2026-07-14)** — build
  `phantom-live-20260714-267`. Social analytics status, OAuth account start,
  and live sync are now workspace-manager routes, so database-auth org
  owners/admins can connect their own social accounts. Provider app credential
  setup remains platform-owner only.
- **Social OAuth refresh loop (2026-07-14)** — build
  `phantom-live-20260714-259`. Analytics and Media & Social settings now poll and
  refresh after a provider OAuth sign-in, so connected accounts move into live
  sync without relying on a detached browser tab to notify the admin app.
- **Scoped social OAuth + live analytics prep (2026-07-14)** — social analytics is
  now live-feed first, with workspace-scoped stored connections and callback
  support for TikTok, X, and LinkedIn in addition to the existing providers. The
  admin app build is `phantom-live-20260714-256`. Provider app credentials are
  still required before real accounts can authorize.
- **Competitor Intelligence + optional Aggressive Mode (2026-07-12)** —
  tenant-scoped public-signal evidence, labeled weak-signal inferences,
  aggregated audience-gap mining, originality-risk checks, bounded market
  interception packages, search/offer/timing opportunities, authorized
  customer-experience evidence, plan gates, and a durable blocked-action audit.
  No scraping, outreach, publishing, impersonation, or external action is
  performed. See `docs/COMPETITOR_INTELLIGENCE.md`.
- **PhantomPlay product foundation (2026-07-12)** — native entertainment module
  with three real network-free games, secure sandboxed launch, tenant-scoped
  favorites/progress/history/preferences, plan and age controls, developer release
  submission/versioning, and platform-admin moderation. See `docs/PHANTOMPLAY.md`.
- **Content Hub planner + unified post preview (2026-07-11)** — Creator Hub follows
  `Library → Ideas → Drafts → Publish → Planner`; Publish renders one combined
  destination preview instead of duplicate platform cards. Planner combines
  scheduled content with tenant-local meetings, calls, follow-ups, deadlines, and
  honest email/calendar connector setup states. The old Workflow tab is removed.
- **ChicagoShots workspace isolation (2026-07-11)** — the live Business Manager
  now requires both `phantomforce` and `chicagoshots` workspaces. Existing browser
  state is migrated without reset; each workspace has its own brain, memory, and
  asset namespace identifiers.
- **UNIFICATION (2026-07-06)** — main's `app/` is now the merge of BOTH forks:
  Codex's `client-sim/trainer-visible-truth-20260629` admin app (Memory, Workers,
  Developer, compact hero, page-based nav, mobile shell — their 233-commit line)
  PLUS main's post-absorb features (agent-ops ticker/console, hero typewriter,
  pointer-parallax ghost, Brand Memory + Automation true pages, preview entrance
  `?demo=1`, automation approval flow). Build id scheme: `phantom-live-20260706-N`.
  Codex: main is the canonical deployable trunk (Pages serves it; root public site
  lives here). Please build on main's `app/` from now on — your branch is preserved
  as reference but is now BEHIND main.
- **Content Hub + Analytics** (`4742880`) — `app/js/contenthub.js`: aggregates every
  social post/image/video. Self-contained (own localStorage lib, seeded/deterministic)
  and exports an `analyze()` data API. Content Hub tabs split by **platform** and by
  **content/engagement type** (Overview | Social platforms | Content types | Engagement
  {Likes/Comments/Reactions/Shares&saves} | Scheduled), post-detail modal with metrics,
  reactions, hashtags, sentiment-tagged comments. **Analytics** now fetches the exact
  same `analyze()` output (reach chart, content-mix donut, per-platform bars, KPIs, top
  posts). Wired in `main.js` as the `content` + `analytics` custom workspaces.
- **Media Lab** (`060e69f`) — `app/js/medialab.js`: AI image/video generator + canvas
  editor + pluggable providers; backend `POST /generate` in `ai-proxy/` (Higgsfield,
  OpenAI; add your own = one `MEDIA_PROVIDERS` entry + one `DEFAULT_PROVIDERS` entry).
- **Command center** — ⌘K palette, live pulse, proactive briefing, notifications,
  insights, stat sparklines (`app/js/main.js`).
- **Phase-2 AI Operations Console** — sidebar + topbar + hero + rail dashboard
  (`app/index.html`, `app/phantom.css`, `app/js/main.js`).
- **Living Phantom character** — `app/js/character.js`: 11 painted poses, emotional
  inertia (`governMood`), hologram depth. Shared by admin + public site.
- Current cache-bust build id: **`phantom-live-20261226-447`**.

## Repo map
- `app/` — the **admin console** (`admin.phantomforce.online`). `index.html`,
  `phantom.css`, and `js/{main,character,medialab,workspaces,store,command,flowmap}.js`.
- root `index.html` + `void.js` + `void.css` — the **public site** (`phantomforce.online`).
- `ai-proxy/` — server-side key proxy (`server.mjs` Node, `worker.js` Cloudflare).
  Routes text to Claude/OpenAI/OpenRouter (`/chat`) and media to Higgsfield/OpenAI
  (`/generate`). Keys live in env, never in the browser. See `ai-proxy/README.md`.
- `ops/admin-live/sync-admin-app.sh` — pushes `app/` to the live admin server
  (owner runs `PF_ADMIN_APP_DIR=… ops/admin-live/sync-admin-app.sh`).

## Cache-bust convention (IMPORTANT — do not skip)
Any change under `app/index.html`, `app/js/*.js`, or `app/phantom.css` must bump the
build id **everywhere** or browsers serve stale assets. Bump `phantom-live-YYYYMMDD-N`
(increment `N`) in all of:
- `app/index.html`: `window.PHANTOM_BUILD`, `<meta name="phantom-build">`, and every
  `?v=` (favicon, `phantom.css`, `js/main.js`).
- `app/js/main.js`: the `import … from "./character.js?v=…"` and `"./medialab.js?v=…"`.
- (public site changes: same idea in root `index.html` + `void.js`.)

## Pending / not-yet-landed work
- **`client-sim/trainer-visible-truth-20260629`** — local commit
  `66bcc31 "Add Phantom 3D character stage"` (adds `phantom-3d.js`, touches `main.js`).
  It was made in a checkout with no remote. To land it:
  ```bash
  git remote add origin https://github.com/KIDWST/phantomforce.git
  git fetch origin
  git rebase origin/main       # main.js changed heavily — EXPECT conflicts here
  git push -u origin client-sim/trainer-visible-truth-20260629
  ```
  Then open a PR. If that environment can't authenticate to push, export it and hand
  it to an agent/env that can:
  ```bash
  git bundle create /tmp/phantom-3d.bundle origin/main..HEAD   # or: git format-patch origin/main..HEAD
  ```

## ChicagoShots measurements — 2026-11-06
Public inquiry and website event paths must be explicitly proxied by the live gateway. Metrics stay behind ChicagoShots workspace access. Keep event data anonymous and aggregate; unavailable metrics are not zero revenue. Regression: node --import tsx server/scripts/test-chicagoshots-website-metrics.ts.
