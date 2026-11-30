import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { legacySocialFixture } from "./legacy-social-fixture.js";
import { appendSocialAnalyticsObservation, getSocialAudienceInsights, listSocialAnalyticsObservations, prepareSocialAnalyticsHistoryReadFence } from "../src/content/social-analytics-history.js";
import { getStoredSocialConnection } from "../src/connectors/social-connection-store.js";
import { createLegacySocialStorage } from "../src/connectors/legacy-social-storage.js";
import { withLegacySocialGate } from "../src/connectors/legacy-social-gate.js";
import { LEGACY_SOCIAL_STORE_ID } from "../src/connectors/legacy-social-paths.js";
import type { SocialAnalyticsSnapshot } from "../src/connectors/social-analytics-connector.js";
const root = await mkdtemp(join(tmpdir(), "pf-history-fences-")), tenant = "hot-flash-docs", now = Date.now(), fixture = await legacySocialFixture({ root, now: () => now }), historyRoot = join(root, "history"), options = { root: historyRoot, admit: async () => {} };
let checks = 0;
function check(value: unknown, label: string) { assert.ok(value, label); checks++; }
async function denied(work: Promise<unknown>, expected: RegExp) { await assert.rejects(work, expected); checks++; }
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const connect = () => fixture.connect("tiktok", { provider: "fixture", accountId: "same-public-account", accessToken: "fixture-private-token" }, tenant);
function snapshot(index = 0): SocialAnalyticsSnapshot { const connection = getStoredSocialConnection("tiktok", tenant)!; return { schemaVersion: 2, platform: "tiktok", accountId: connection.accountId, connectionUpdatedAt: connection.updatedAt, connectionIncarnation: connection.incarnation, connectionRevision: connection.revision, syncedAt: new Date(now - 60000 + index).toISOString(), reach: null, impressions: null, followers: 0, views: index, engagement: 0, posts: 0, series: [], seriesKind: "daily", source: "Fixture measured snapshot", provider: "Synthetic provider", period: "Current total", metricDefinitions: { views: { label: "Views", sourceMetric: "views", comparisonKey: "views:current", period: "Current total" } } }; }
try {
  await connect(); const original = getStoredSocialConnection("tiktok", tenant)!, firstInput = snapshot();
  const first = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: firstInput, ...options });
  check(first.created && first.dropped === 0, "A source-bound measured snapshot commits with an explicit retention receipt");
  const file = join(historyRoot, (await readdir(historyRoot)).find(name => name.endsWith(".json"))!), bytes = await readFile(file), originalHash = hash(bytes);
  const view = await getSocialAudienceInsights(tenant, options), fence = prepareSocialAnalyticsHistoryReadFence(view); fence.assertCurrent(); checks++;
  assert.throws(() => prepareSocialAnalyticsHistoryReadFence(structuredClone(view)), /unissued_view/); checks++;
  await writeFile(file, bytes.toString().replace('"Fixture measured snapshot"', '"External changed evidence"'));
  assert.throws(() => fence.assertCurrent(), /history_changed/); checks++;
  await writeFile(file, bytes);

  let admissions = 0;
  await denied(getSocialAudienceInsights(tenant, { ...options, admit: async () => { if (++admissions === 3) await writeFile(file, bytes.toString().replace('"Fixture measured snapshot"', '"Late external evidence"')); } }), /history_changed/);
  check((await readFile(file, "utf8")).includes("Late external evidence"), "Read guard preserves externally changed history instead of returning stale private evidence"); await writeFile(file, bytes);

  admissions = 0;
  await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(1), ...options, admit: async () => { if (++admissions === 3) throw new Error("fresh_manager_revoked"); } }), /fresh_manager_revoked/);
  check(hash(await readFile(file)) === originalHash && (await readdir(historyRoot)).length === 1, "A final authority failure leaves original history and removes only its own known pending/lock");
  admissions = 0;
  await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(2), ...options, admit: async () => { if (++admissions === 3) await writeFile(file, bytes.toString().replace('"Fixture measured snapshot"', '"Concurrent writer preserved"')); } }), /history_changed/);
  check((await readFile(file, "utf8")).includes("Concurrent writer preserved") && (await readdir(historyRoot)).length === 1, "A competing main head cannot be overwritten after final admission"); await writeFile(file, bytes);

  for (const suffix of [".lock", ".reap", ".unowned.tmp", ".pending"]) { const artifact = file + suffix, value = Buffer.from("unverified bytes " + suffix); await writeFile(artifact, value); await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(3), ...options }), /history_busy/); check((await readFile(artifact)).equals(value) && hash(await readFile(file)) === originalHash, "An unknown " + suffix + " is preserved without PID/filename-based recovery"); await unlink(artifact); }

  const alias = join(historyRoot, "fixture-hardlink"); await link(file, alias);
  await denied(getSocialAudienceInsights(tenant, options), /history_storage/); check((await readFile(file)).equals(bytes), "A multiply linked history file is never read as an authorized regular leaf"); await unlink(alias);
  const directoryFence = prepareSocialAnalyticsHistoryReadFence(await getSocialAudienceInsights(tenant, options)), moved = join(root, "moved-history"); await rename(historyRoot, moved); await mkdir(historyRoot); await writeFile(file, bytes); assert.throws(() => directoryFence.assertCurrent(), /history_root_changed/); checks++; check((await readFile(join(moved, file.split(/[\\/]/u).at(-1)!))).equals(bytes), "Replacing the same directory pathname cannot reuse an issued history fence"); await rm(historyRoot, { recursive: true }); await rename(moved, historyRoot);
  const malformed = Buffer.from("{corrupt"); await writeFile(file, malformed); await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(4), ...options }), /invalid_social_analytics_history_document/); check((await readFile(file)).equals(malformed), "Corrupt history bytes remain exact"); await writeFile(file, bytes);
  const foreign = JSON.parse(bytes.toString()); foreign.tenantId = "gridiron-queens"; await writeFile(file, JSON.stringify(foreign)); const foreignBytes = await readFile(file); await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(4), ...options }), /invalid_social_analytics_history_document/); check((await readFile(file)).equals(foreignBytes), "Foreign tenant history is never overwritten"); await writeFile(file, bytes);

  const oldFence = prepareSocialAnalyticsHistoryReadFence(await getSocialAudienceInsights(tenant, options)); await fixture.disconnect("tiktok", tenant); await connect(); const recreated = getStoredSocialConnection("tiktok", tenant)!;
  check(recreated.updatedAt === original.updatedAt && recreated.incarnation !== original.incarnation, "Actual store disconnect/recreate can share the same millisecond and public account ID while changing incarnation");
  assert.throws(() => oldFence.assertCurrent(), /saved social connection changed/); checks++;
  check((await getSocialAudienceInsights(tenant, options)).accounts.length === 0, "A recreated account never inherits old incarnation charts"); await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: firstInput, ...options }), /stale_social_analytics/);
  check((await listSocialAnalyticsObservations(tenant, options)).length === 1, "Fail-closed visibility retains old historical bytes");

  // Captured, authenticated pre-M16 installed-grant fixture only. No production
  // bypass: real storage schema/AAD/gate seed models an already imported legacy grant.
  const storage = createLegacySocialStorage({ path: fixture.roots.store, secret: fixture.env.PHANTOMFORCE_LEGACY_SOCIAL_VAULT_SECRET!, keyId: "social-v1" });
  await withLegacySocialGate({ root: fixture.roots.base, storeId: LEGACY_SOCIAL_STORE_ID }, async gate => { const current = storage.read()!, next = structuredClone(current), connection = next.connections.find(row => row.tenantId === tenant)!.connection; connection.issuerState = "legacy_unverified"; connection.appDigest = null; connection.protocol = null; connection.authorizationAttemptId = null; next.attempts = []; await storage.save(gate, current, next, async () => {}); });
  const legacy = JSON.parse(bytes.toString()); delete legacy.observations[0].connectionIncarnation; delete legacy.observations[0].connectionRevision; legacy.observations[0].customLegacyEvidence = { retained: true }; await writeFile(file, JSON.stringify(legacy));
  check((await getSocialAudienceInsights(tenant, options)).accounts.length === 1, "Unbound pre-M16 evidence is visible only under an explicitly legacy-unverified installed grant");
  await connect(); check((await getSocialAudienceInsights(tenant, options)).accounts.length === 0, "Fresh authorization cannot retarget legacy unbound observations even when the public ID and incarnation are retained");
  await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(5), ...options });
  check(JSON.parse(await readFile(file, "utf8")).observations[0].customLegacyEvidence.retained, "Appending preserves unknown existing observation properties instead of dropping legacy evidence");

  const current = JSON.parse(await readFile(file, "utf8")), bound = current.observations.at(-1); current.observations = Array.from({ length: 1000 }, (_, index) => ({ ...bound, id: index.toString(16).padStart(64, "0"), observedAt: new Date(now - 2000 + index).toISOString() })); await writeFile(file, JSON.stringify(current)); const full = await readFile(file);
  const latest = { ...snapshot(5000), syncedAt: new Date(now).toISOString() };
  await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: latest, ...options }), /history_capacity/); check((await readFile(file)).equals(full), "The default capacity policy never silently drops observations");
  const retained = await appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: latest, ...options, overflowPolicy: "drop_oldest" }); check(retained.dropped === 1 && (await listSocialAnalyticsObservations(tenant, options)).length === 1000, "Explicit existing 1000-observation retention reports the exact dropped count");
  const retainedBytes = await readFile(file); await denied(appendSocialAnalyticsObservation({ tenantId: tenant, snapshot: snapshot(5001), ...options, overflowPolicy: "drop_oldest" }), /history_capacity/); check((await readFile(file)).equals(retainedBytes), "Retention cannot claim an incoming older-than-window snapshot was saved when it would immediately be discarded");
  check((await getSocialAudienceInsights(tenant, options)).limitations.some(text => text.includes("1,000")), "Audience view discloses the retained-history ceiling");
  await denied(getSocialAudienceInsights(tenant, { ...options, root: fileURLToPath(new URL("../../app/private-history-fixture-" + randomBytes(8).toString("hex"), import.meta.url)) }), /history_private_root/);
  console.log(`PASS social analytics history fences: ${checks} actual encrypted-source/CAS/authority/incarnation/retention checks; no provider calls.`);
} finally { fixture.close(); await rm(root, { recursive: true, force: true }); }
