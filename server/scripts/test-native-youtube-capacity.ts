import assert from "node:assert/strict";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";
// More sequential retirements than the live20-record capacity. Every install
// uses actual private state/OIDC/refresh/cache/registry with synthetic Google.
const fixture = await nativeYouTubeRuntimeFixture(), seen = new Set<string>(); let checks = 0;
try {
  for (let index = 0; index < 21; index++) {
    const start = await fixture.runtime.start(fixture.ctx, { clientKey: fixture.client.key, intent: "connect", expectedConnectionVersion: 0 });
    assert.ok(!seen.has(start.recordId), "Retired record ID must never be reused for another channel connection"); checks++; seen.add(start.recordId);
    const installed = await fixture.runtime.complete(fixture.ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start) });
    assert.ok("received" in installed && installed.received); checks++;
    await fixture.runtime.disconnect(fixture.ctx, start.recordId, { expectedConnectionVersion: 1 });
    assert.equal((await fixture.store.read(fixture.ctx.tenantId)).records.length, 0, "Durably retired empty slots do not consume live record capacity"); checks++;
  }
  assert.equal(seen.size, 21); checks++;
  console.log(JSON.stringify({ ok: true, checks, sequentialVerifiedRetirements: 21, realStores: true, syntheticTransportOnly: true }));
} finally { await fixture.close(); }
