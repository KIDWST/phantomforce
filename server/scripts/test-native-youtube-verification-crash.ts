import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createGoogleGrantLifecycle, type GoogleLifecycleOptions } from "../src/connectors/google-grant-lifecycle.js";
import { googleGrantDocumentPath } from "../src/connectors/google-grant-vault.js";
import { verifyNativeYouTubeVerificationWork, runNativeYouTubeVerificationBatch } from "../src/connectors/native-youtube-verification-worker.js";
import { nativeYouTubeRuntimeFixture } from "./native-youtube-runtime-fixture.js";

// Actual deterministic WAL/credential renames on isolated encrypted fixture
// stores. Faults occur at exact known fixture targets only. No live provider.
let checks = 0;
const check = (value: unknown, message: string) => { assert.ok(value, message); checks++; },
  equal = (actual: unknown, expected: unknown, message: string) => { assert.deepEqual(actual, expected, message); checks++; };
for (const mode of ["before_vault", "after_vault"] as const) {
  const fixture = await nativeYouTubeRuntimeFixture();
  const originalRename = fs.rename;
  try {
    const { runtime, ctx, client, env, options } = fixture;
    const start = await runtime.start(ctx, { clientKey: client.key, intent: "connect", expectedConnectionVersion: 0 });
    await runtime.complete(ctx, { recordId: start.recordId, attemptId: start.attemptId, attemptVersion: start.attemptVersion, expectedConnectionVersion: 0, ...fixture.authorize(start) });
    const active = (await fixture.store.read(ctx.tenantId)).records[0].active!, paths = runtime.roots.projects[0], actor = { kind: "human" as const, actorId: ctx.userId, sessionId: ctx.authSessionId };
    const config: GoogleLifecycleOptions = { root: paths.lifecycle, vault: { root: paths.vault, env, now: options.now }, env, now: options.now,
      registry: { projectId: client.projectId, revision: 1, clientIds: [client.clientId], legacyCoverage: "complete-managed" }, nativeRegistry: { gmailRoot: runtime.roots.attempts },
      youtube: { root: paths.youtube, verifyApprover: async () => true }, authorize: () => true };
    let coordinator = createGoogleGrantLifecycle(config);
    const baseline = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: start.recordId });
    fixture.advance(7 * 86400_000 + 1000);
    const claimed = await coordinator.claimYouTubeVerification({ leaseMs: 30_000 }); check(Boolean(claimed.claim), "Actual published connection issues crash-fixture job");
    const source = await coordinator.loadYouTubeVerificationWork(claimed.claim!), verified = await verifyNativeYouTubeVerificationWork(claimed.claim!, source, client, { ...options.transport, now: options.now });
    const verifiedAt = Date.parse(verified.channelProof.verifiedAt), vaultPath = googleGrantDocumentPath(active.binding.identity, { root: paths.vault }), vaultBefore = await fs.readFile(vaultPath), callsAtProof = fixture.calls.length;
    let vaultCommitted = false, faultInjected = false;
    fs.rename = (async (...args: Parameters<typeof fs.rename>) => {
      const target = String(args[1]);
      if (!faultInjected && (mode === "before_vault" && target === vaultPath || mode === "after_vault" && vaultCommitted && target === coordinator.journalPath)) {
        faultInjected = true; throw Object.assign(new Error("Synthetic exact verification rename interruption"), { code: "EACCES" });
      }
      const result = await originalRename(...args); if (target === vaultPath) vaultCommitted = true; return result;
    }) as typeof fs.rename; syncBuiltinESMExports();
    try { await assert.rejects(coordinator.acceptYouTubeVerification(claimed.claim!, verified)); checks++; }
    finally { fs.rename = originalRename; syncBuiltinESMExports(); }
    check(faultInjected && vaultCommitted === (mode === "after_vault"), "Fault reaches the intended actual credential/ACK boundary");
    equal((await fs.readFile(vaultPath)).equals(vaultBefore), mode === "before_vault", "Only the post-CAS case advances actual encrypted credential bytes");
    // Reconstructed coordinator has no live original proof/capability. It may
    // reconcile only the exact persisted worker-job WAL and actual vault head.
    fixture.advance(3600_000 + 1000); coordinator = createGoogleGrantLifecycle(config);
    const reconciled = await coordinator.claimYouTubeVerification({ leaseMs: 30_000 });
    equal(fixture.calls.length, callsAtProof, "Restart metadata recovery never replays any provider operation");
    const current = await coordinator.youtubeAuthorizationStatus(actor, active.binding, { recordId: start.recordId });
    if (mode === "after_vault") {
      check(!reconciled.claim && current.lastVerifiedAt === verifiedAt, "Exact C+1 WAL reconciliation records the original actual proof time");
      equal(current.verificationDeadlineAt, verifiedAt + 29 * 86400_000, "Late ACK recovery does not extend the deadline from recovery wall time");
      check(current.lastVerifiedAt! > baseline.lastVerifiedAt!, "The accepted durable refresh advances verified identity once");
      equal((await coordinator.youtubeMetadata(actor, active.binding)).profile?.verifiedAt, new Date(baseline.lastVerifiedAt!).toISOString(), "Recovery does not invent a fresh profile observation");
    } else {
      equal(current.lastVerifiedAt, baseline.lastVerifiedAt, "A pre-CAS failure cannot renew identity verification");
      equal(current.verificationDeadlineAt, baseline.verificationDeadlineAt, "Pre-CAS rollback keeps the original hard deadline");
      // Recovery deliberately defers a cleared pre-CAS intent before retry.
      if (reconciled.claim) await coordinator.failYouTubeVerification(reconciled.claim, { reason: "transient" });
      fixture.advance(3600_000 + 1000);
      const report = await runNativeYouTubeVerificationBatch({ coordinator, clientFor: () => client, loadApprover: options.loadCurrentApprover, providerOptions: options.transport, now: options.now });
      equal(report.verified, 1, "An ordinary pre-CAS failure clears its intent and a fresh bounded job progresses");
      equal(fixture.calls.length, callsAtProof + 3, "A failed pre-CAS job requires its own new actual verification transport");
    }
  } finally { fs.rename = originalRename; syncBuiltinESMExports(); await fixture.close(); }
}
console.log(`Native YouTube verification crash recovery: ${checks} actual encrypted WAL/CAS checks passed; synthetic provider only.`);
