# Published workspace records in Analytics

Build `phantom-live-20261202-277` adds linked count charts for authorized
published custom record types. This completes a bounded portion of the retained
custom-record chart backlog. It does not activate real provider accounts, create
sample business records or establish genuine brand activity.

## User behavior

The existing Analytics source picker offers three measures for each visible
published type: active saved records now, archived saved records now, and saved
records created per UTC date. Active and archived values are one current
observation, never a reconstruction of prior state or a sum across dates.
Creation counts include retained archived rows at their genuine creation dates;
missing dates remain gaps. A known empty type has a zero current snapshot and
no invented historical events.

The selected source explains its actual measure and fixed value meaning.
Changing measures preserves the active native selector and unsaved source
name/description, including when chart size changes. Existing shared source
names/descriptions are explicit workspace-visible user input. Restricted type
names in the picker are never automatically copied into shared metadata.

## Boundaries

Reads reuse the actual Records definition gate, schema validation, object view
permissions and current database authority. Each request captures one bounded
dataset, validates visible rows and emits only counts, dates and authorized type
labels. Row IDs, field values, titles and private actors are not chart data.
Saved references are opaque, tenant/lineage bound and pinned to the exact
published definition. A changed definition makes the link unavailable until
explicitly reviewed; it cannot silently retarget an earlier type.

After other adapters and the final database read finish, synchronous checks
revalidate the exact actor/session/role, configuration/data file identity and
private directory location. Owner/admin and member/client are not interchangeable
when their published object permissions differ. Changed, corrupt or unavailable
data produces unavailable coverage with no substituted points. Current write
entitlement remains separate from permitted read access.

The internal picker pool stays bounded to twenty adapters with two hundred
candidates each. Private final fences run before the public response is sampled
to its existing five-hundred-option limit. A crowded sample spreads options
across available families and reports partial coverage. Exact saved-link
resolution remains independent of the sample. Existing order is retained below
the limit.

No arbitrary formulas, numeric-field sums, currency assumptions, URL fetching,
provider requests, record mutations or source-format migrations are added.

## Compatibility and release evidence

The existing Analytics schema remains version1. Linked sources store only the
existing definition fields and an empty points array. The prior `880fd078`
projector preserves an unknown adapter and reports unavailable coverage. It
does not rewrite the link as a manual source or zero. A fresh-process rehearsal
uses the same synthetic configuration, custom-record and Analytics files across
baseline/candidate/rollback/return, including an unrelated legitimate old-writer
update and a current record archive. No private-data restore participates.

The M26 prepared controller remains restricted to its original ops-only policy.
Its exact package is not admission authority for this app feature. A new
compatible source-only backout must be prepared and verified before publication;
private state remains in place. Exact commits, trees, bundle pins and actual
deployment evidence belong in the shared process vault.

Registered focused checks cover shared Records account authority, real private
store/schema/configuration gates, actual Fastify composition, late role/file/root
changes, UI focus/drafts, 320/390/1440 layouts, reduced motion, meaningful zero,
sample capacity and cross-version persisted state. These use synthetic accounts
and isolated data; they do not prove actual owner acceptance or provider feeds.
Final commands and results are recorded with the release evidence.
