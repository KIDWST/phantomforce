import assert from "node:assert/strict";
import { createNativeGmailRuntime } from "../src/connectors/native-gmail-runtime.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; }, equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
const fixture = await nativeYouTubeRuntimeFixture(), day = 86400_000;
let maintenance: ReturnType<typeof createNativeGmailRuntime> | undefined;
try {
  const { runtime, ctx, client } = fixture, ids: string[] = [];
  for (const channelId of ["UC" + "a".repeat(22), "UC" + "b".repeat(22)]) {
    const start = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
    await runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start, { channelId }) });
    await runtime.sync(ctx, start.recordId, { expectedConnectionVersion: 1 }); ids.push(start.recordId);
  }
  const a = await runtime.comments(ctx, ids[0]), expiresAt = a.items[0].expiresAt;
  await runtime.triage(ctx, ids[0], a.items[0].id, { expectedConnectionVersion: 1, expectedCacheRevision: a.cacheRevision, expectedItemVersion: a.items[0].version, patch: { notes: "Eligible private note through verification grace" } });
  fixture.setLogin(false); fixture.advance(7 * day + 1000);
  const before = fixture.calls.length, batches = [await runtime.runVerificationBatch({ limit: 1, budgetMs: 5000 }), await runtime.runVerificationBatch({ limit: 1, budgetMs: 5000 })];
  equal(batches.reduce((sum, value) => sum + value.verified, 0), 2, "Two installed channels renew using stable approval with no logged-in human");
  check(fixture.calls.length > before && fixture.calls.slice(before).every(row => row.url.includes("oauth2.googleapis.com/token") || row.url.includes("/v1/userinfo") || row.url.includes("/youtube/v3/channels")), "Periodic job performs only refresh/userinfo/mine, no comments or analytics sync");
  check(!JSON.stringify(batches).includes("channelId") && !JSON.stringify(batches).includes("accessToken") && !JSON.stringify(batches).includes("recordId"), "Worker returns counts only");
  fixture.setLogin(true); equal((await runtime.comments(ctx, ids[0])).items[0].expiresAt, expiresAt, "Verifying channel identity does not renew unobserved comment/triage retention");
  fixture.setLogin(false); fixture.setRole("member"); fixture.setStableRole("member"); fixture.advance(7 * day + 1000);
  const beforeDemotion = fixture.calls.length; await runtime.runVerificationBatch({ limit: 1, budgetMs: 5000 }); await runtime.runVerificationBatch({ limit: 1, budgetMs: 5000 });
  equal(fixture.calls.length, beforeDemotion, "Fresh stable workspace-role demotion prevents every provider request");
  fixture.setLogin(true); fixture.setRole("owner"); fixture.setStableRole("owner");
  const paused = (await runtime.list(ctx)).records; check(paused.every(row => row.readReady && "verificationPaused" in row && row.verificationPaused), "Approver change pauses automation without extending or erasing eligible historical cache");
  await runtime.sync(ctx, ids[0], { expectedConnectionVersion: 1 });
  const eligibleExpiresAt = (await runtime.comments(ctx, ids[0])).items[0].expiresAt;
  check((await runtime.list(ctx)).records.find(row => row.recordId === ids[0])?.status === "connected", "Fresh current manager manual refresh renews explicit stable approval");
  fixture.setLogin(false); fixture.advance(7 * day + 1000); fixture.setInvalidRefreshChannel("UC" + "a".repeat(22), true);
  const lost = await runtime.runVerificationBatch({ limit: 1, budgetMs: 5000 }); check(lost.paused > 0, "Actual invalid_grant marks exact installed connection lost");
  fixture.setLogin(true);
  const rows = (await runtime.list(ctx)).records, hidden = rows.find(row => row.recordId === ids[0])!, peer = rows.find(row => row.recordId === ids[1])!;
  equal([hidden.status, hidden.readReady, hidden.channelId, hidden.title, hidden.cache.lastSyncedAt], ["needs_reauthorization", false, null, null, null], "Permanent verification loss immediately hides identifiers/title/data dates");
  check(peer.readReady && Boolean(peer.channelId), "Independent channel remains readable during other-channel grace");
  await assert.rejects(runtime.comments(ctx, ids[0])); checks++;
  fixture.advance(20 * 3600_000); fixture.setInvalidRefreshChannel("UC" + "a".repeat(22), false);
  const reconnect = await runtime.start(ctx, { recordId: ids[0], clientKey: client.key, intent: "reconnect", expectedConnectionVersion: 1 });
  const installed = await runtime.complete(ctx, { recordId: ids[0], attemptId: reconnect.attemptId, attemptVersion: reconnect.attemptVersion, expectedConnectionVersion: 1, ...fixture.authorize(reconnect) });
  check("received" in installed && installed.received && installed.recordId === ids[0] && installed.connectionVersion === 2, "Within-grace fresh same-channel reconsent preserves stable record ID");
  const recovered = await runtime.comments(ctx, ids[0]); equal([recovered.items[0].triage.notes, recovered.items[0].expiresAt], ["Eligible private note through verification grace", eligibleExpiresAt], "Typed replacement transfer restores eligible notes without extending comment retention");
  // B was last verified on day7, so day36 is its hard29-day deadline.
  fixture.advance(15 * day + 1000);
  const expired = (await runtime.list(ctx)).records.find(row => row.recordId === ids[1])!;
  check(!expired.readReady && expired.channelId === null && expired.title === null, "Hard verification deadline denies reads before scheduled physical cleanup");
  fixture.setLogin(false); const cleanupCalls = fixture.calls.length;
  maintenance = createNativeGmailRuntime({ ...fixture.options, enabled: false });
  for (let tick = 0; tick < 30; tick++) await maintenance.runMaintenanceBatch({ limit: 1, budgetMs: 5000 });
  equal(fixture.calls.length, cleanupCalls, "Existing maintenance retires expired scope with no human login or provider request");
  const slots = await fixture.store.read(ctx.tenantId), retired = slots.records.find(row => row.recordId === ids[1]), active = slots.records.find(row => row.recordId === ids[0]);
  check(!retired?.active && !retired?.attempt && active?.active, "Expired channel native locators/attempt are removed while active peer persists");
  fixture.setLogin(true); check((await runtime.list(ctx)).records.find(row => row.recordId === ids[0])?.readReady, "Freshly reconsented peer remains readable after expired-record cleanup");
  fixture.advance(7 * day + 1000);
  equal((await runtime.comments(ctx, ids[0])).items.length, 0, "Expired original comments and notes do not survive unobserved beyond their original TTL");
  console.log(JSON.stringify({ ok: true, checks, actualStores: true, noHumanWorkerSession: true, syntheticTransportOnly: true }));
} finally { await maintenance?.close(); await fixture.close(); }
