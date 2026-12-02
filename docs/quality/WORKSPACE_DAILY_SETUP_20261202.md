# Daily workspace setup — M19

Candidate build: `phantom-live-20261202-271`. The owner resumed the existing
multi-workspace goal on December 2. This checkpoint improves the actual setup
journey; it does not complete real provider activation.

Overview now brings channel health, current website-install receipts and one
recommended next action ahead of saved work. Existing production workflows,
custom records and priority filters remain available. The next action considers
the workspace's intended sources without requiring every optional provider.
Provider setup, unfinished consent, attention, partial failures, readable access
and actual saved activity remain separate. Website receipts describe enabled
installations and the current code; paused history and waiting siblings remain
visible. Old receipts do not assert retained analytics measurements.

The daily view reuses five current channel metadata GETs and the current website
list GET. It does not retrieve message bodies, start consent, sync, send, publish,
or change website collection. No account identities, origins or installation
codes enter its summary. Source errors remain unknown, with no synthetic zeros.
Real source/account inventory still requires authenticated owner access.

Explicit provider navigation now opens the matching Social account card or the
Gmail region in Settings. Website navigation opens its region in Channels.
The transient target captures tenant and sign-in identity, is consumed once and
expires on navigation, workspace switch or sign-out. It grants no permissions
and never opens a consent dialog automatically.

The daily controller survives work-filter repaints without fetching again.
Its own Refresh status preserves record editor nodes, drafts, selection and
focus. Disposal and scope changes abort requests and clear its mount; a failed
workspace switch remounts only the cleared child controller. CSS loads lazily
with Overview; the initial shell CSS budget is unchanged.

Evidence before rollout:

- Pure navigation/setup state: 116 synthetic checks; scoped provider/website navigation: 152 checks. No external network or storage.
- Actual Hub/browser: 60 checks across 320, 390 and 1440 pixels; all three brands,
  role-limited and partial failure states, draft/caret preservation, canceled
  requests, failed-switch restoration, keyboard refresh, reduced motion and
  scoped website-region focus. No external provider requests.
- Existing business experience 293, channel pure 117 and browser 66 passed.
- Initial CSS remains 1,118,308 bytes under the existing 1,120,000-byte budget.
- All 109 critical groups passed in combined validation: the unchanged product
  passed the first 76 groups; an extracted-main Instagram test needed the new
  navigation dependency added to its VM context, and all 33 remaining groups
  then passed with terminal exit 0. The original failed runner is preserved in
  `tmp/m19-release.log`; the corrected continuation is
  `tmp/m19-release-continuation.log`. This is not a claim that one uninterrupted
  109-group runner exited 0.
- The secrets scan reported zero verified findings. Change memory: 845 checks.
- Exact deployed commit, canonical source doctor and public source receipts are
  recorded separately in the shared process vault after rollout.

Remaining real onboarding dependencies: verified owner sign-in; actual Google
and Meta app/account consent; official Hot Flash Docs identities; owner
confirmation of the candidate Gridiron Queens domain; real website installation
and receipt checks. Neither fixtures nor a healthy server establish these.

Independent remaining implementation scope includes multiple Gmail mailboxes
and multiple generic social accounts per provider. The first Gmail slice's
single installed mailbox does not meet that original requirement. The shared
process vault holds the M20 record-aware migration and acceptance plan.
