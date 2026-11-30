import assert from "node:assert/strict";
import { createNativeGmailService } from "../src/connectors/native-gmail-service.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";
const fixture = await nativeYouTubeRuntimeFixture(), day = 86400_000;
let checks = 0; const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const originalNow = Date.now, originalFetch = globalThis.fetch, originalInterval = globalThis.setInterval, originalClear = globalThis.clearInterval;
let service: Awaited<ReturnType<typeof createNativeGmailService>> | undefined, tick: (() => void) | undefined, network = 0, localRuns = 0, verificationRuns = 0;
const timer = { unref() {} };
try {
  const ids: string[] = [];
  for (const channelId of ["UC" + "a".repeat(22), "UC" + "b".repeat(22)]) {
    const start = await fixture.runtime.start(fixture.ctx, { clientKey: fixture.client.key, intent: "connect", expectedConnectionVersion: 0 });
    await fixture.runtime.complete(fixture.ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start, { channelId }) });
    await fixture.runtime.sync(fixture.ctx, start.recordId, { expectedConnectionVersion: 1 }); ids.push(start.recordId);
  }
  fixture.advance(15 * day); await fixture.runtime.sync(fixture.ctx, ids[1], { expectedConnectionVersion: 1 });
  fixture.advance(15 * day); fixture.setLogin(false);
  Date.now = fixture.options.now;
  globalThis.fetch = (async () => { network++; throw new Error("Fixture blocked unexpected provider network"); }) as typeof fetch;
  globalThis.setInterval = ((callback: () => void, delay: number) => { assert.equal(delay, 15_000); tick = callback; return timer; }) as unknown as typeof setInterval;
  globalThis.clearInterval = ((value: unknown) => { if (value !== timer) originalClear(value as NodeJS.Timeout); }) as typeof clearInterval;
  service = await createNativeGmailService({ env: { ...fixture.env, PHANTOMFORCE_NATIVE_GOOGLE_MAINTENANCE_READY: "false" }, log: { warn() {} }, loadCurrentApprover: fixture.options.loadCurrentApprover });
  check(!service.maintenanceReady() && !service.youtubeRuntime().readiness().canConnect && !service.runtime().readiness().canConnect, "Provider readiness is actually paused in both real runtimes");
  const local = service.runtime().runMaintenanceBatch.bind(service.runtime()), verification = service.youtubeRuntime().runVerificationBatch.bind(service.youtubeRuntime());
  service.runtime().runMaintenanceBatch = async input => { try { return await local(input); } finally { localRuns++; } };
  service.youtubeRuntime().runVerificationBatch = async input => { try { return await verification(input); } finally { verificationRuns++; } };
  service.start();
  for (let turn = 0; turn < 30; turn++) {
    if (turn) tick!();
    for (let wait = 0; wait < 500 && (localRuns <= turn || verificationRuns <= turn); wait++) await pause(10);
    check(localRuns > turn && verificationRuns > turn, "Paused service still executes one serialized local privacy/verification-defer batch");
  }
  const slot = await fixture.store.read(fixture.ctx.tenantId), retired = slot.records.find(row => row.recordId === ids[0]), peer = slot.records.find(row => row.recordId === ids[1]);
  check(!retired?.active && !retired?.attempt, "Paused maintenance physically clears expired channel native locators and callback generation");
  check(Boolean(peer?.active), "Current peer connection remains indexed while other scope expires");
  check(network === 0, "Paused service performs zero provider refresh/content requests while cleaning private data");
  console.log(JSON.stringify({ ok: true, checks, maintenanceReady: false, providerCalls: network, realPrivateStores: true, noHumanSession: true }));
} finally { await service?.close(); Date.now = originalNow; globalThis.fetch = originalFetch; globalThis.setInterval = originalInterval; globalThis.clearInterval = originalClear; await fixture.close(); }
