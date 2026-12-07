# Media asset visibility and editor scope

This checkpoint repairs existing saved-media browsing; it creates no sample media,
provider activity, posts, or analytics.

## Observed defects

- Assets read one native page and discarded `next_cursor`, making later saved
  records unreachable.
- Failed native lists became empty arrays, so an unavailable source looked empty.
- Module-wide editor/catalog/timeline state survived native workspace and identity
  changes without a scope boundary. PhantomCut also retained its first project key.

## Changes

Assets now exposes explicit Load more and Retry. Native continuations are checked,
merged by ID, and bounded to 120 rows/page, 20 pages and 2,000 retained cloud rows.
Reaching a bound is labeled; search can narrow the source. Local files, Asset Cloud
and Media Pool retain their existing entry points.

Native asset requests capture the selected organization, login, token and role;
denied bodies are never parsed. Current 401/403 clears private listing/detail
output immediately. A stale response from a previous identity cannot purge or
replace a new view. Native upload and asset mutations retain acknowledgment.

Working photo/layer/generation selections, selected-folder handles, and PhantomCut
hosts stay in separate in-memory scope capsules. Leaving pauses/detaches the
timeline; returning to the exact original scope restores its working draft.
Asynchronous file/editor results cannot publish into another active scope.
`disposeMediaStudio(root)` supports route cleanup without deleting draft capsules.
Video saved-project keys also include native user identity; old keys are preserved.

## Verification

- `node scripts/test-medialab-assets-scope.mjs`: 21 production-function checks.
- `node scripts/test-medialab-assets-browser.mjs`: 13 actual-module checks in a
  fresh hidden profile against synthetic loopback APIs, including baseline failure,
  paging, retry, upload/thumbnail, two business scopes and same-business replacement
  login. 390/1440 viewport captures are written under `tmp/media-assets-browser`.
- Existing catalogue, scrolling and provider-routing guards pass.
- Existing hidden PhantomCut usability fixture passes 28 assertions.

No user browser/profile, real native API, provider account, or production storage
was accessed. Fixture screenshots contain synthetic records only.
